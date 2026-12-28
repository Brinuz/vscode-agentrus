import { randomUUID } from "node:crypto";
import { rmSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { createServer, IncomingMessage, Server, ServerResponse } from "node:http";
import { AddressInfo } from "node:net";
import { join } from "node:path";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import * as vscode from "vscode";
import { z } from "zod";
import { InitiativeSpec } from "./model";
import { message } from "./util";

export interface InitiativeSummary {
  name: string;
  branch?: string;
  worktreePath: string;
  managed: boolean;
  base: boolean;
  docsDir: string;
}

export interface AgentStart {
  role: string;
  input?: string;
}

export interface AgentStarted {
  role: string;
  status: "created" | "resumed" | "error";
  brief?: string;
  error?: string;
}

export interface WorkbenchTools {
  list(): InitiativeSummary[];
  create(spec: InitiativeSpec): Promise<InitiativeSummary & { warnings: string[] }>;
  start(initiative: string, agents: AgentStart[]): Promise<AgentStarted[]>;
}

/**
 * The tools Workbench agents get, served from the extension host so they act
 * on this window's store and view. Loopback only, behind a token minted per
 * activation: any local process could reach the port, none can guess that.
 *
 * Stateless: every request gets its own server and transport, so there is no
 * session to keep alive across a long-running agent.
 */
export class WorkbenchMcp implements vscode.Disposable {
  private constructor(
    private readonly http: Server,
    /** For `--mcp-config`. Named by port: every window runs its own server. */
    readonly configPath: string,
    readonly url: string,
    readonly token: string,
  ) {}

  static async start(tools: WorkbenchTools, configDir: string): Promise<WorkbenchMcp> {
    const token = randomUUID();
    const http = createServer((req, res) => void handle(req, res, token, tools));
    await new Promise<void>((resolve, reject) => {
      http.once("error", reject);
      http.listen(0, "127.0.0.1", () => resolve());
    });
    const { port } = http.address() as AddressInfo;

    const url = `http://127.0.0.1:${port}/mcp`;
    const configPath = join(configDir, `agentrus-${port}.json`);
    await mkdir(configDir, { recursive: true });
    await writeFile(
      configPath,
      JSON.stringify({
        mcpServers: {
          agentrus: {
            type: "http",
            url,
            headers: { Authorization: `Bearer ${token}` },
          },
        },
      }),
      { mode: 0o600 },
    );
    return new WorkbenchMcp(http, configPath, url, token);
  }

  dispose(): void {
    this.http.close();
    rmSync(this.configPath, { force: true });
  }
}

async function handle(
  req: IncomingMessage,
  res: ServerResponse,
  token: string,
  tools: WorkbenchTools,
): Promise<void> {
  if (req.url !== "/mcp") {
    res.writeHead(404).end();
    return;
  }
  if (req.headers.authorization !== `Bearer ${token}`) {
    res.writeHead(401).end();
    return;
  }

  const server = mcpServer(tools);
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
  res.on("close", () => {
    void transport.close();
    void server.close();
  });
  try {
    await server.connect(transport);
    await transport.handleRequest(req, res);
  } catch (error) {
    if (!res.headersSent) {
      res.writeHead(500).end(message(error));
    }
  }
}

function mcpServer(tools: WorkbenchTools): McpServer {
  const server = new McpServer({ name: "agentrus", version: "1.0.0" });

  server.registerTool(
    "list_initiatives",
    {
      description:
        "List this repo's Agent\"R\"Us initiatives: name, branch, the directory its agents run in, and its docs folder. The Workbench is the one with base: true.",
    },
    () => text(tools.list()),
  );

  server.registerTool(
    "create_initiative",
    {
      description:
        "Create an Agent\"R\"Us initiative in this repo, with its default agents, shells and docs folder. It shows up in the sidebar straight away.",
      inputSchema: {
        name: z.string().describe("Initiative name; must differ from existing ones by more than punctuation."),
        where: z
          .enum(["repo", "worktree", "existing"])
          .describe(
            "repo: run in the repo root, no worktree. worktree: new git worktree on a new branch. existing: git worktree on a branch that already exists (local, or a remote ref like origin/x).",
          ),
        branch: z
          .string()
          .optional()
          .describe("worktree: the new branch (default: the configured prefix + the name). existing: required, the branch to check out."),
        baseRef: z
          .string()
          .optional()
          .describe("worktree: ref to branch off (default: what the repo root has checked out). existing: a remote branch for `branch` to track."),
        directory: z
          .string()
          .optional()
          .describe("Absolute worktree directory (default: the configured worktree root + the branch). Must not be inside the repo."),
      },
    },
    (spec) => textOrError(() => tools.create(spec)),
  );

  server.registerTool(
    "start_agents",
    {
      description:
        "Start agents of an existing Agent\"R\"Us initiative, each in its own terminal: a new conversation, or the agent's earlier one resumed. An agent can be given an input: it is written to BRIEF-<role>.md in the initiative's docs folder, and the agent's first message points at that file. Returns one result per agent; an agent that is already running gets an error and its input is not delivered. Running means its terminal is open in this window, or it has received a prompt in another window; an agent with no skill that was opened in another window and never prompted is not detected, and neither is any Codex agent in another window. Not for the Workbench.",
      inputSchema: {
        initiative: z.string().describe("The initiative's name, exactly as list_initiatives returns it."),
        agents: z
          .array(
            z.object({
              role: z.string().describe("The agent's role, e.g. architect, dev, reviewer, qa, orchestrator, generic, or a custom one."),
              input: z.string().optional().describe("Initial instructions for the agent, delivered as its brief file."),
            }),
          )
          .min(1),
      },
    },
    ({ initiative, agents }) => textOrError(() => tools.start(initiative, agents)),
  );

  return server;
}

async function textOrError(run: () => Promise<unknown>) {
  try {
    return text(await run());
  } catch (error) {
    return { isError: true, content: [{ type: "text" as const, text: message(error) }] };
  }
}

function text(value: unknown): { content: { type: "text"; text: string }[] } {
  return { content: [{ type: "text", text: JSON.stringify(value, null, 2) }] };
}
