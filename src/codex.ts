import { exec, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { promisify } from "node:util";
import * as vscode from "vscode";
import type { Cli } from "./cli";
import { canonical } from "./git";
import { HookEvent, removeStatus, statusPath } from "./hooks";
import { Agent, cliOf, Initiative } from "./model";
import { startupPrompt } from "./sessions";
import { claudeSkillDirs, codexSkillDirs, findSkill, listSkills } from "./skills";
import { message, shellQuote as quote } from "./util";

const run = promisify(exec);

const TIMEOUT_MS = 15_000;
/** What macOS takes as one line of terminal input; the rest is cut off, silently. */
const TTY_LIMIT = 1024;
const PROFILE = "agentrus";
const MCP_TOKEN_ENV = "AGENTRUS_MCP_TOKEN";

export function codexCli(context: vscode.ExtensionContext): Cli {
  const command = (): string =>
    vscode.workspace.getConfiguration("agentrus").get<string>("codexCommand", "codex");

  return {
    async prepare({ initiative, agent, session, docsDir, instanceId, briefPath, mcp }) {
      const codex = command();
      const model = await resolveModel(codex, agent.model);
      await ensureProfile();
      await ensureRules();
      const prompt = codexPrompt({
        agent,
        docsDir,
        briefPath,
        skillFile: await hiddenSkill(initiative.worktreePath, agent.skill),
        initiativeName: initiative.name,
        peers: initiative.base ? [] : codexPeers(initiative, agent),
      });
      const commandFor = (sessionId: string): string =>
        codexCommandLine(codex, sessionId, model, docsDir, prompt, mcp?.url);
      // Every id is as long as this one, so an impossible launch is refused before it leaves a session behind.
      const length = Buffer.byteLength(commandFor(randomUUID()));
      if (length >= TTY_LIMIT) {
        throw new Error(
          `The Codex launch command is too long for the terminal (${length} bytes, limit ${TTY_LIMIT - 1}). Use a shorter initiative name or worktree path.`,
        );
      }
      const { sessionId, resumed } = await openSession(
        codex,
        initiative.worktreePath,
        session,
        instanceId !== undefined,
      );
      // Codex dies with its terminal without firing SessionEnd, so the last
      // run's status is still there and would show until the first new event.
      const status = statusPath(context, initiative, agent, instanceId);
      await removeStatus(status);
      return {
        command: commandFor(sessionId),
        env: { AGENTRUS_STATUS: status, ...(mcp ? { [MCP_TOKEN_ENV]: mcp.token } : {}) },
        resumed,
      };
    },

    deleteSessions: (worktreePath, name) => deleteCodexSessions(command(), worktreePath, name),

    skills: (worktreePath) =>
      listSkills([...codexSkillDirs(worktreePath), ...claudeSkillDirs(worktreePath)]),
  };
}

/** An alias like "sol" becomes the newest model of that name; anything else is already a full name. */
export async function resolveModel(codex: string, model: string): Promise<string> {
  if (model.startsWith("gpt-")) {
    return model;
  }
  let catalog: { models: { slug: string; visibility: string; priority: number }[] };
  try {
    const { stdout } = await run(`${codex} debug models`, {
      timeout: TIMEOUT_MS,
      maxBuffer: 64 * 1024 * 1024,
    });
    catalog = JSON.parse(stdout) as typeof catalog;
  } catch (error) {
    throw new Error(`Codex could not list its models: ${message(error)}`);
  }
  const [newest] = catalog.models
    .filter(({ slug, visibility }) => visibility === "list" && slug.endsWith(`-${model}`))
    .sort((a, b) => a.priority - b.priority);
  if (!newest) {
    throw new Error(`Codex offers no "${model}" model. Update Codex, or change the agent's model.`);
  }
  return newest.slug;
}

type Call = <T>(method: string, params: unknown) => Promise<T>;

interface Thread {
  id: string;
  name: string | null;
}

/** Runs `use` against a short-lived `codex app-server`, one JSON object per line each way. */
async function withAppServer<T>(codex: string, use: (call: Call) => Promise<T>): Promise<T> {
  const child = spawn(`${codex} app-server`, { shell: true });
  const waiting = new Map<number, { resolve(value: unknown): void; reject(error: Error): void }>();
  let failure: Error | undefined;
  const fail = (error: Error): void => {
    failure ??= error;
    for (const { reject } of waiting.values()) {
      reject(failure);
    }
    waiting.clear();
  };

  let stderr = "";
  child.stderr.on("data", (chunk) => (stderr = `${stderr}${chunk}`.slice(-1000)));
  // A write after it died; "close" reports why it did.
  child.stdin.on("error", () => {});
  child.on("error", fail);
  const closed = new Promise<void>((resolve) => {
    child.on("close", () => {
      fail(new Error(stderr.trim() || "it exited without answering"));
      resolve();
    });
  });
  createInterface({ input: child.stdout }).on("line", (line) => {
    let reply: { id?: number; method?: string; result?: unknown; error?: { message: string } };
    try {
      reply = JSON.parse(line) as typeof reply;
    } catch {
      return;
    }
    const waiter = reply.method === undefined && waiting.get(reply.id ?? -1);
    if (!waiter) {
      return;
    }
    waiting.delete(reply.id!);
    if (reply.error) {
      waiter.reject(new Error(reply.error.message));
    } else {
      waiter.resolve(reply.result);
    }
  });
  const timer = setTimeout(
    () => fail(new Error(`no answer within ${TIMEOUT_MS / 1000} seconds`)),
    TIMEOUT_MS,
  );

  let id = 0;
  const call: Call = <R>(method: string, params: unknown) =>
    new Promise<R>((resolve, reject) => {
      if (failure) {
        reject(failure);
        return;
      }
      id += 1;
      waiting.set(id, { resolve: resolve as (value: unknown) => void, reject });
      child.stdin.write(`${JSON.stringify({ id, method, params })}\n`);
    });

  try {
    await call("initialize", { clientInfo: { name: "agentrus", title: 'Agent"R"Us', version: "1" } });
    child.stdin.write(`${JSON.stringify({ method: "initialized" })}\n`);
    return await use(call);
  } catch (error) {
    throw new Error(`Codex app server failed: ${message(error)}`);
  } finally {
    clearTimeout(timer);
    // Closing stdin is how it is told to finish, so what it was asked is saved by the time it exits.
    child.stdin.end();
    const killer = setTimeout(() => child.kill(), 2000);
    await Promise.race([closed, new Promise((resolve) => setTimeout(resolve, 2500))]);
    clearTimeout(killer);
  }
}

/** Newest first. A session that never got a message is not listed. */
async function namedThreads(call: Call, cwd: string, name: string): Promise<Thread[]> {
  const matches: Thread[] = [];
  let cursor: string | null = null;
  do {
    const page: { data: Thread[]; nextCursor?: string | null } = await call("thread/list", { cwd, cursor });
    matches.push(...page.data.filter((thread) => thread.name === name));
    cursor = page.nextCursor ?? null;
  } while (cursor);
  return matches;
}

/**
 * The session to hand to `codex resume`. Codex has no flag to name a new one,
 * so it is created and named here, before the terminal opens.
 *
 * Handed over by id: a name is looked up across every folder, and Codex refuses
 * one that also exists in another repo.
 */
export async function openSession(
  codex: string,
  worktreePath: string,
  name: string,
  fresh: boolean,
): Promise<{ sessionId: string; resumed: boolean }> {
  const cwd = await canonical(worktreePath);
  return withAppServer(codex, async (call) => {
    const [newest] = fresh ? [] : await namedThreads(call, cwd, name);
    if (newest) {
      return { sessionId: newest.id, resumed: true };
    }
    const { thread } = await call<{ thread: Thread }>("thread/start", { cwd });
    await call("thread/name/set", { threadId: thread.id, name });
    return { sessionId: thread.id, resumed: false };
  });
}

export async function deleteCodexSessions(codex: string, worktreePath: string, name: string): Promise<void> {
  const cwd = await canonical(worktreePath);
  const threads = await withAppServer(codex, (call) => namedThreads(call, cwd, name));
  for (const { id } of threads) {
    await run(`${codex} delete --force ${quote(id)}`, { timeout: TIMEOUT_MS });
  }
}

/**
 * Always with our profile: a session last opened without it stays with Codex's
 * background server, and the next launch stops at "open in another app".
 *
 * The docs folder is made writable through `-c` because `codex resume` refuses
 * `--add-dir` ("Cannot confirm --add-dir in the current workspace", 0.179.0).
 */
export function codexCommandLine(
  codex: string,
  sessionId: string,
  model: string,
  docsDir: string,
  prompt: string | undefined,
  mcpUrl?: string,
): string {
  const mcp = mcpUrl
    ? ` -c ${quote(`mcp_servers.agentrus.url=${mcpUrl}`)} -c mcp_servers.agentrus.bearer_token_env_var=${MCP_TOKEN_ENV}`
    : "";
  const docs = quote(`sandbox_workspace_write.writable_roots=[${JSON.stringify(docsDir)}]`);
  const lastArg = prompt ? ` ${quote(prompt)}` : "";
  return `${codex} resume -p ${PROFILE} -m ${model} -c ${docs}${mcp} ${sessionId}${lastArg}`;
}

export function codexPrompt({
  agent,
  docsDir,
  briefPath,
  skillFile,
  initiativeName,
  peers,
}: {
  agent: Agent;
  docsDir: string;
  briefPath?: string;
  /** Set when Codex cannot find the agent's skill by name. */
  skillFile?: string;
  initiativeName: string;
  peers: string[];
}): string | undefined {
  const skill = skillFile ? `Read and follow ${skillFile}` : agent.skill && `$${agent.skill}`;
  const prompt = startupPrompt(skill, docsDir, briefPath);
  if (!prompt || peers.length === 0) {
    return prompt;
  }
  // Codex does not match an escaped apostrophe against our rule, and would ask
  // for approval. The command is `codex` whatever codexCommand says: that is
  // what the rule names.
  const session = `${initiativeName}-<role>`;
  const thread = session.includes("'") ? `"${session}"` : `'${session}'`;
  return `${prompt} (Codex peers: ${peers.join(", ")}. Where your skill says SendMessage, run: codex queue --thread ${thread} --message '<text>', with no apostrophes in the text.)`;
}

/** The part of each peer's session name after the initiative's. */
function codexPeers(initiative: Initiative, agent: Agent): string[] {
  return initiative.agents
    .filter((peer) => peer.role !== agent.role && cliOf(peer.model) === "codex")
    .map((peer) => ((peer.generation ?? 1) > 1 ? `${peer.role}-${peer.generation}` : peer.role));
}

/** The file of a skill that only Claude's folders have. */
async function hiddenSkill(worktreePath: string, skill: string | undefined): Promise<string | undefined> {
  if (!skill || (await findSkill(codexSkillDirs(worktreePath), skill))) {
    return undefined;
  }
  return findSkill(claudeSkillDirs(worktreePath), skill);
}

function codexHome(): string {
  return process.env.CODEX_HOME || join(homedir(), ".codex");
}

const RECORDED: HookEvent[] = [
  "UserPromptSubmit",
  "PreToolUse",
  "PostToolUse",
  "PermissionRequest",
  "Interrupt",
  "Stop",
];

/** The same for every agent, so one trusted profile serves them all: which file to write is in the environment. */
function profileHooks(): string {
  const file = '"$AGENTRUS_STATUS"';
  // One per hook process: tools running in parallel fire their hooks at the same time.
  const temp = '"$AGENTRUS_STATUS.$$.tmp"';
  const record = (event: HookEvent): string =>
    `[ -z ${file} ] || { { printf '${event}\\n'; cat; } > ${temp} && mv ${temp} ${file}; }`;
  const hook = (event: HookEvent, command: string): string =>
    `[[hooks.${event}]]\n[[hooks.${event}.hooks]]\ntype = "command"\ncommand = ${JSON.stringify(command)}\n`;
  return [
    ...RECORDED.map((event) => hook(event, record(event))),
    hook("SessionEnd", `[ -z ${file} ] || rm -f ${file}`),
  ].join("\n");
}

/**
 * Codex saves the user's trust in these hooks inside this same file, so
 * rewriting it when nothing changed would make Codex ask again.
 */
export async function ensureProfile(): Promise<void> {
  const path = join(codexHome(), `${PROFILE}.config.toml`);
  const hooks = profileHooks();
  if (!(await read(path))?.includes(hooks)) {
    await replace(path, `# Written by Agent"R"Us: reports what its agents are doing.\n\n${hooks}`);
  }
}

/** `codex queue` writes to the Codex home, which the sandbox blocks unless a rule allows it. */
export async function ensureRules(): Promise<void> {
  const path = join(codexHome(), "rules", "agentrus.rules");
  const rule = 'prefix_rule(pattern=["codex", "queue", "--thread"], decision="allow")\n';
  if ((await read(path)) !== rule) {
    await replace(path, rule);
  }
}

async function read(path: string): Promise<string | undefined> {
  try {
    return await readFile(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return undefined;
    }
    throw error;
  }
}

async function replace(path: string, content: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(`${path}.tmp`, content);
  await rename(`${path}.tmp`, path);
}
