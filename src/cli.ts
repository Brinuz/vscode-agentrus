import type * as vscode from "vscode";
import { claudeCli } from "./claude";
import { codexCli } from "./codex";
import type { WorkbenchMcp } from "./mcp";
import { Agent, cliOf, Initiative } from "./model";

export interface LaunchRequest {
  initiative: Initiative;
  agent: Agent;
  session: string;
  docsDir: string;
  /** Set for a Workbench session, which is always a new conversation. */
  instanceId?: string;
  briefPath?: string;
  mcp?: Pick<WorkbenchMcp, "configPath" | "url" | "token">;
}

export interface Launch {
  command: string;
  env?: Record<string, string>;
  resumed: boolean;
}

/** What differs between the coding CLIs an agent can run in. */
export interface Cli {
  /** Everything a launch needs on disk, and the command that starts it. */
  prepare(request: LaunchRequest): Promise<Launch>;
  deleteSessions(worktreePath: string, name: string): Promise<void>;
  /** Names of the skills an agent can start with. */
  skills(worktreePath: string): Promise<string[]>;
}

export function cliFor(context: vscode.ExtensionContext, model: string): Cli {
  return cliOf(model) === "codex" ? codexCli(context) : claudeCli(context);
}
