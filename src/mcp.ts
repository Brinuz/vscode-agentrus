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

export interface WorkbenchTools {
  list(): InitiativeSummary[];
  create(spec: InitiativeSpec): Promise<InitiativeSummary & { warnings: string[] }>;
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
  ) {}

  static async start(tools: WorkbenchTools, configDir: string): Promise<WorkbenchMcp> {
    const token = randomUUID();
    const http = createServer((req, res) => void handle(req, res, token, tools));
    await new Promise<void>((resolve, reject) => {
      http.once("error", reject);
      http.listen(0, "127.0.0.1", () => resolve());
    });
    const { port } = http.address() as AddressInfo;

    const configPath = join(configDir, `agentrus-${port}.json`);
    await mkdir(configDir, { recursive: true });
    await writeFile(
      configPath,
      JSON.stringify({
        mcpServers: {
          agentrus: {
            type: "http",
            url: `http://127.0.0.1:${port}/mcp`,
            headers: { Authorization: `Bearer ${token}` },
          },
        },
      }),
      { mode: 0o600 },
    );
    return new WorkbenchMcp(http, configPath);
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
    async (spec) => {
      try {
        return text(await tools.create(spec));
      } catch (error) {
        return { isError: true, content: [{ type: "text" as const, text: message(error) }] };
      }
    },
  );

  return server;
}

function text(value: unknown): { content: { type: "text"; text: string }[] } {
  return { content: [{ type: "text", text: JSON.stringify(value, null, 2) }] };
}
