import { exec, execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  codexCli,
  codexCommandLine,
  codexPrompt,
  deleteCodexSessions,
  ensureProfile,
  ensureRules,
  openSession,
  resolveModel,
} from "../src/codex";
import { statusPath } from "../src/hooks";
import { Agent, Initiative } from "../src/model";
import { fakeContext, tempDir } from "./helpers";
import { setConfiguration } from "./vscode";

const CODEX = `'${process.execPath}' '${resolve(__dirname, "fake-codex.mjs")}'`;

const MODELS = [
  { slug: "gpt-6-astra", visibility: "list", priority: 7 },
  { slug: "gpt-6.3-astra", visibility: "list", priority: 1 },
  { slug: "gpt-7-astra", visibility: "hide", priority: 0 },
  { slug: "gpt-6.2-sol", visibility: "list", priority: 3 },
];

let state: string;

function fakeCodex(overrides: object = {}): void {
  writeFileSync(state, JSON.stringify({ models: MODELS, pages: [[]], ...overrides }));
}

/** What the fake was asked, minus the handshake. */
function asked(): unknown[] {
  if (!existsSync(`${state}.log`)) {
    return [];
  }
  return readFileSync(`${state}.log`, "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as [string, unknown])
    .filter(([method]) => method !== "initialize");
}

beforeEach(() => {
  state = join(tempDir(), "state.json");
  vi.stubEnv("FAKE_CODEX_STATE", state);
  vi.stubEnv("CODEX_HOME", tempDir());
  setConfiguration({ "agentrus.codexCommand": CODEX });
  fakeCodex();
});

afterEach(() => vi.unstubAllEnvs());

describe("resolveModel", () => {
  it("takes the listed model with the lowest priority for an alias", async () => {
    expect(await resolveModel(CODEX, "astra")).toBe("gpt-6.3-astra");
    expect(await resolveModel(CODEX, "sol")).toBe("gpt-6.2-sol");
  });

  it("passes a full model name through", async () => {
    expect(await resolveModel(CODEX, "gpt-6-luna")).toBe("gpt-6-luna");
  });

  it("throws when nothing matches the alias", async () => {
    fakeCodex({ models: [] });
    await expect(resolveModel(CODEX, "sol")).rejects.toThrow('Codex offers no "sol" model');
  });

  it("names Codex when the command is missing", async () => {
    await expect(resolveModel("no-such-codex", "sol")).rejects.toThrow(/^Codex .*not found/s);
  });
});

describe("openSession", () => {
  it("creates and names a session when none has the name", async () => {
    fakeCodex({ pages: [[{ id: "u1", name: "Auth-qa" }, { id: "u2", name: null }]] });
    const dir = tempDir();
    expect(await openSession(CODEX, dir, "Auth-dev", false)).toEqual({ sessionId: "new-uuid", resumed: false });
    expect(asked()).toEqual([
      ["thread/list", { cwd: dir, cursor: null }],
      ["thread/start", { cwd: dir }],
      ["thread/name/set", { threadId: "new-uuid", name: "Auth-dev" }],
    ]);
  });

  it("finds a session on a later page, looking in the canonical worktree", async () => {
    fakeCodex({ pages: [[{ id: "u1", name: "Auth-qa" }], [{ id: "u2", name: "Auth-dev" }]] });
    const dir = tempDir();
    const link = join(tempDir(), "link");
    symlinkSync(dir, link);
    expect(await openSession(CODEX, link, "Auth-dev", false)).toEqual({ sessionId: "u2", resumed: true });
    expect(asked()).toEqual([
      ["thread/list", { cwd: dir, cursor: null }],
      ["thread/list", { cwd: dir, cursor: "1" }],
    ]);
  });

  it("takes the newest one's id when several share the name", async () => {
    fakeCodex({ pages: [[{ id: "newer", name: "Auth-dev" }, { id: "older", name: "Auth-dev" }]] });
    expect(await openSession(CODEX, tempDir(), "Auth-dev", false)).toEqual({ sessionId: "newer", resumed: true });
  });

  it("creates without looking when asked for a fresh one", async () => {
    await openSession(CODEX, tempDir(), "Workbench-dev-0a1b2c3d", true);
    expect(asked().map((entry) => (entry as string[])[0])).toEqual(["thread/start", "thread/name/set"]);
  });

  it("throws rather than hand back a session it could not name", async () => {
    fakeCodex({ fail: "thread/name/set" });
    await expect(openSession(CODEX, tempDir(), "Auth-dev", false)).rejects.toThrow(
      /^Codex .*thread\/name\/set refused/s,
    );
  });

  it("reports what the app server printed when it dies", async () => {
    fakeCodex({ crash: "not logged in" });
    await expect(openSession(CODEX, tempDir(), "Auth-dev", false)).rejects.toThrow(/^Codex .*not logged in/s);
  });
});

describe("deleteCodexSessions", () => {
  it("deletes every session with the name, and no other", async () => {
    fakeCodex({
      pages: [
        [{ id: "u1", name: "Auth-dev" }, { id: "u2", name: "Auth-qa" }],
        [{ id: "u3", name: "Auth-dev" }],
      ],
    });
    await deleteCodexSessions(CODEX, tempDir(), "Auth-dev");
    expect(asked().filter((entry) => (entry as string[])[0] === "delete")).toEqual([
      ["delete", "--force", "u1"],
      ["delete", "--force", "u3"],
    ]);
  });
});

describe("codexCommandLine", () => {
  it("resumes with the profile, the model and the docs folder", () => {
    expect(codexCommandLine("codex", "u1", "gpt-6.2-sol", "/docs/auth", undefined)).toBe(
      `codex resume -p agentrus -m gpt-6.2-sol -c 'sandbox_workspace_write.writable_roots=["/docs/auth"]' u1`,
    );
  });

  it("puts the prompt last", () => {
    expect(codexCommandLine("codex", "new-uuid", "gpt-6.2-sol", "/docs/auth", "$dev docs-dir: /docs/auth")).toBe(
      `codex resume -p agentrus -m gpt-6.2-sol -c 'sandbox_workspace_write.writable_roots=["/docs/auth"]' new-uuid '$dev docs-dir: /docs/auth'`,
    );
  });

  it("survives the shell with spaces and quotes in the docs folder and the prompt", () => {
    const docs = `/App Support/it's "d"`;
    const command = codexCommandLine("printf '%s\\n'", "u1", "gpt-6.2-sol", docs, `$dev docs-dir: ${docs}`);
    expect(execFileSync("sh", ["-c", command], { encoding: "utf8" }).trim().split("\n")).toEqual([
      "resume",
      "-p",
      "agentrus",
      "-m",
      "gpt-6.2-sol",
      "-c",
      `sandbox_workspace_write.writable_roots=["/App Support/it's \\"d\\""]`,
      "u1",
      `$dev docs-dir: ${docs}`,
    ]);
  });

  it("points a Workbench session at the MCP server without the token", () => {
    expect(codexCommandLine("codex", "u", "gpt-6.2-sol", "/d", undefined, "http://127.0.0.1:5000/mcp")).toBe(
      `codex resume -p agentrus -m gpt-6.2-sol -c 'sandbox_workspace_write.writable_roots=["/d"]' -c 'mcp_servers.agentrus.url=http://127.0.0.1:5000/mcp' -c mcp_servers.agentrus.bearer_token_env_var=AGENTRUS_MCP_TOKEN u`,
    );
  });
});

describe("codexPrompt", () => {
  const agent = (extra: Partial<Agent> = {}): Agent => ({ role: "dev", model: "sol", ...extra });
  const prompt = (chosen: Agent, extra: object = {}) =>
    codexPrompt({ agent: chosen, docsDir: "/docs/auth", initiativeName: "Auth", peers: [], ...extra });

  it("invokes a skill Codex can see", () => {
    expect(prompt(agent({ skill: "dev" }))).toBe("$dev docs-dir: /docs/auth");
    expect(prompt(agent({ skill: "dev" }), { briefPath: "/docs/auth/BRIEF-dev.md" })).toBe(
      "$dev docs-dir: /docs/auth brief: /docs/auth/BRIEF-dev.md",
    );
  });

  it("points at the file of a skill Codex cannot see", () => {
    expect(
      prompt(agent({ skill: "dev" }), {
        skillFile: "/repo/.claude/skills/dev/SKILL.md",
        briefPath: "/docs/auth/BRIEF-dev.md",
      }),
    ).toBe(
      "Read and follow /repo/.claude/skills/dev/SKILL.md docs-dir: /docs/auth brief: /docs/auth/BRIEF-dev.md",
    );
  });

  it("tells an agent with no skill to read its brief, or says nothing at all", () => {
    expect(prompt(agent(), { briefPath: "/docs/auth/BRIEF-dev.md" })).toBe(
      "Read your brief: /docs/auth/BRIEF-dev.md",
    );
    expect(prompt(agent())).toBeUndefined();
  });

  it("explains how to message Codex peers", () => {
    expect(prompt(agent({ skill: "dev" }), { peers: ["qa", "reviewer"] })).toBe(
      "$dev docs-dir: /docs/auth (Codex peers: qa, reviewer. Where your skill says SendMessage, run: " +
        "codex queue --thread 'Auth-<role>' --message '<text>', with no apostrophes in the text.)",
    );
  });

  it("double-quotes an initiative name with an apostrophe, which the approval rule still matches", () => {
    expect(prompt(agent({ skill: "dev" }), { initiativeName: "Bob's", peers: ["qa"] })).toContain(
      `--thread "Bob's-<role>" --message`,
    );
  });

  it("sends no prompt for peers alone", () => {
    expect(prompt(agent(), { peers: ["qa"] })).toBeUndefined();
  });
});

function hookCommand(toml: string, event: string): string {
  const pattern = `\\[\\[hooks\\.${event}\\.hooks\\]\\]\\ntype = "command"\\ncommand = (.*)`;
  return JSON.parse(new RegExp(pattern).exec(toml)![1]) as string;
}

describe("the files added to the Codex home", () => {
  it("writes the profile once, and leaves it alone while its hooks are the same", async () => {
    const home = process.env.CODEX_HOME!;
    const path = join(home, "agentrus.config.toml");
    await ensureProfile();
    const written = readFileSync(path, "utf8");
    for (const event of [
      "UserPromptSubmit",
      "PreToolUse",
      "PostToolUse",
      "PermissionRequest",
      "Interrupt",
      "Stop",
      "SessionEnd",
    ]) {
      expect(written).toContain(`[[hooks.${event}]]`);
    }

    const trusted = `${written}\n[hooks.state."x"]\ntrusted_hash = "sha256:abc"\n`;
    writeFileSync(path, trusted);
    await ensureProfile();
    expect(readFileSync(path, "utf8")).toBe(trusted);
  });

  it("replaces a profile whose hooks changed", async () => {
    const path = join(process.env.CODEX_HOME!, "agentrus.config.toml");
    await ensureProfile();
    const written = readFileSync(path, "utf8");
    writeFileSync(path, written.replace("printf", "echo"));
    await ensureProfile();
    expect(readFileSync(path, "utf8")).toBe(written);
  });

  it("writes hooks that record into $AGENTRUS_STATUS, and do nothing without it", async () => {
    await ensureProfile();
    const toml = readFileSync(join(process.env.CODEX_HOME!, "agentrus.config.toml"), "utf8");
    const command = (event: string) => hookCommand(toml, event);
    const status = join(tempDir(), "it's a.status");
    const run = (event: string, env: NodeJS.ProcessEnv) =>
      execFileSync("sh", ["-c", command(event)], { env: { PATH: process.env.PATH, ...env }, input: '{"a":1}' });

    run("Stop", {});
    run("SessionEnd", {});
    expect(existsSync(status)).toBe(false);
    run("Stop", { AGENTRUS_STATUS: status });
    expect(readFileSync(status, "utf8")).toBe('Stop\n{"a":1}');
    run("SessionEnd", { AGENTRUS_STATUS: status });
    expect(existsSync(status)).toBe(false);
  });

  it("survives hooks running at the same time, as they do when Codex runs tools in parallel", async () => {
    await ensureProfile();
    const command = hookCommand(
      readFileSync(join(process.env.CODEX_HOME!, "agentrus.config.toml"), "utf8"),
      "PreToolUse",
    );
    const dir = tempDir();
    const status = join(dir, "dev.status");
    const fire = () =>
      new Promise<unknown>((resolve) => {
        const hook = exec(command, { env: { ...process.env, AGENTRUS_STATUS: status } }, (error) => resolve(error));
        hook.stdin!.end('{"a":1}');
      });
    expect(await Promise.all(Array.from({ length: 20 }, fire))).toEqual(Array(20).fill(null));
    expect(readFileSync(status, "utf8")).toBe('PreToolUse\n{"a":1}');
    expect(readdirSync(dir)).toEqual(["dev.status"]);
  });

  it("writes its own rules file and not default.rules", async () => {
    const rules = join(process.env.CODEX_HOME!, "rules");
    mkdirSync(rules);
    writeFileSync(join(rules, "default.rules"), "mine");
    await ensureRules();
    expect(readFileSync(join(rules, "agentrus.rules"), "utf8")).toBe(
      'prefix_rule(pattern=["codex", "queue", "--thread"], decision="allow")\n',
    );
    expect(readFileSync(join(rules, "default.rules"), "utf8")).toBe("mine");

    const before = statSync(join(rules, "agentrus.rules")).mtimeMs;
    await ensureRules();
    expect(statSync(join(rules, "agentrus.rules")).mtimeMs).toBe(before);
  });
});

describe("codexCli.prepare", () => {
  const initiative = (worktreePath: string, name = "Auth"): Initiative =>
    ({
      id: "3f9a2c71d4e8b6a05c1f7e9d2b4a6c80",
      name,
      worktreePath,
      agents: [
        { role: "orchestrator", model: "sol", skill: "orchestrator" },
        { role: "architect", model: "astra" },
        { role: "dev", model: "sol" },
        { role: "reviewer", model: "gpt-6-luna" },
        { role: "qa", model: "opus" },
      ],
    }) as Initiative;

  it("launches a new session by id, its status path in the environment", async () => {
    const { context } = fakeContext();
    const target = initiative(tempDir());
    const agent = target.agents[0];
    const launch = await codexCli(context).prepare({
      initiative: target,
      agent,
      session: "Auth-orchestrator",
      docsDir: "/docs/auth",
    });
    expect(launch).toEqual({
      command: `${CODEX} resume -p agentrus -m gpt-6.2-sol -c 'sandbox_workspace_write.writable_roots=["/docs/auth"]' new-uuid '$orchestrator docs-dir: /docs/auth (Codex peers: architect, dev, reviewer. Where your skill says SendMessage, run: codex queue --thread '\\''Auth-<role>'\\'' --message '\\''<text>'\\'', with no apostrophes in the text.)'`,
      env: { AGENTRUS_STATUS: statusPath(context, target, agent) },
      resumed: false,
    });
  });

  it("clears the last run's status, since Codex dies with its terminal without a SessionEnd", async () => {
    const { context, storage } = fakeContext();
    const target = initiative(tempDir());
    const agent = target.agents[2];
    mkdirSync(join(storage, "status"));
    const status = statusPath(context, target, agent);
    writeFileSync(status, "PermissionRequest\n");
    // Left by a hook killed halfway. The other one belongs to another agent.
    writeFileSync(`${status}.123.tmp`, "Pre");
    writeFileSync(`${statusPath(context, target, target.agents[3])}.123.tmp`, "Pre");
    await codexCli(context).prepare({ initiative: target, agent, session: "Auth-dev", docsDir: "/d" });
    expect(readdirSync(join(storage, "status"))).toEqual([`${target.id}-reviewer.status.123.tmp`]);
  });

  it("starts a Workbench session fresh, with the MCP token only in the environment and no peers", async () => {
    const { context } = fakeContext();
    const workbench = { ...initiative(tempDir(), "Workbench"), base: true as const };
    const agent = workbench.agents[0];
    const { command, env } = await codexCli(context).prepare({
      initiative: workbench,
      agent,
      session: "Workbench-orchestrator-0a1b2c3d",
      instanceId: "0a1b2c3d",
      docsDir: "/docs/wb",
      mcp: { configPath: "/mcp.json", url: "http://127.0.0.1:5000/mcp", token: "secret" },
    });
    expect(command).not.toContain("secret");
    expect(command).not.toContain("Codex peers");
    expect(env).toEqual({
      AGENTRUS_STATUS: statusPath(context, workbench, agent, "0a1b2c3d"),
      AGENTRUS_MCP_TOKEN: "secret",
    });
    expect(asked().map((entry) => (entry as string[])[0])).toEqual(["thread/start", "thread/name/set"]);
  });

  it("finds a skill in .agents/skills before the same one in .claude/skills", async () => {
    const { context } = fakeContext();
    const target = initiative(tempDir());
    const agent: Agent = { role: "dev", model: "sol", skill: "build" };
    const claude = join(target.worktreePath, ".claude", "skills", "build");
    mkdirSync(claude, { recursive: true });
    writeFileSync(join(claude, "SKILL.md"), "x");
    const request = { initiative: target, agent, session: "Auth-dev", docsDir: "/d" };

    expect((await codexCli(context).prepare(request)).command).toContain(
      `'Read and follow ${claude}/SKILL.md docs-dir: /d`,
    );

    mkdirSync(join(target.worktreePath, ".agents", "skills"), { recursive: true });
    symlinkSync(claude, join(target.worktreePath, ".agents", "skills", "build"));
    expect((await codexCli(context).prepare(request)).command).toContain("'$build docs-dir: /d");
    expect(await codexCli(context).skills(target.worktreePath)).toEqual(["build"]);
  });

  describe("the 1024-byte tty limit", () => {
    /** The longest form: a long worktree path, a brief, peers, and a skill Codex cannot see. */
    const prepare = async (name: string) => {
      // The real command's length, which the path to the fake would inflate.
      const bin = tempDir();
      writeFileSync(join(bin, "codex"), `#!/bin/sh\nexec ${CODEX} "$@"\n`, { mode: 0o755 });
      vi.stubEnv("PATH", `${bin}:${process.env.PATH}`);
      setConfiguration({ "agentrus.codexCommand": "codex" });

      const dir = tempDir();
      const worktree = join(dir, "w".repeat(99 - dir.length));
      expect(worktree).toHaveLength(100);
      const skill = join(worktree, ".claude", "skills", "orchestrator");
      mkdirSync(skill, { recursive: true });
      writeFileSync(join(skill, "SKILL.md"), "x");
      const session = `${name}-orchestrator`;
      fakeCodex({ pages: [[{ id: "01a2bc4f-dede-77d0-8bcd-202ae93656f1", name: session }]] });
      const target = initiative(worktree, name);
      const docsDir = `/Users/someone/Library/Application Support/Code/User/globalStorage/bmonteiro.agentrus/docs/${name}`;
      return codexCli(fakeContext().context).prepare({
        initiative: target,
        agent: target.agents[0],
        session,
        docsDir,
        briefPath: `${docsDir}/BRIEF-orchestrator.md`,
      });
    };

    it("leaves room for a long initiative name", async () => {
      const { command } = await prepare("allow-mcp-initiate-agents-and-a-long-initiative-name");
      expect(command).toContain("Read and follow /");
      expect(Buffer.byteLength(command)).toBeLessThan(1024);
    });

    it("refuses a longer command before touching any session", async () => {
      await expect(
        prepare("allow-mcp-initiate-agents-and-an-even-longer-initiative-name-than-that"),
      ).rejects.toThrow(/too long for the terminal \(\d+ bytes, limit 1023\).*shorter initiative name or worktree path/);
      expect(asked()).toEqual([]);
    });
  });
});
