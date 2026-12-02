import { existsSync } from "node:fs";
import { AgentStart, AgentStarted } from "./mcp";
import { Agent, Initiative } from "./model";

export interface StartDeps {
  initiatives: Initiative[];
  isTerminalOpen(initiative: Initiative, agent: Agent): boolean;
  /** The hook status file: present while the agent runs in any window. */
  statusPath(initiative: Initiative, agent: Agent): string;
  writeBrief(initiative: Initiative, role: string, input: string): Promise<string>;
  /** Undefined when nothing was sent, because the agent's terminal was already open. */
  launch(initiative: Initiative, agent: Agent, briefPath?: string): Promise<"created" | "resumed" | undefined>;
}

export async function startAgents(
  deps: StartDeps,
  name: string,
  requests: AgentStart[],
): Promise<AgentStarted[]> {
  const initiative = deps.initiatives.find((i) => i.name === name);
  if (!initiative) {
    throw new Error(`No initiative named "${name}".`);
  }
  if (initiative.base) {
    throw new Error("The Workbench's agents cannot be started through MCP.");
  }

  const results: AgentStarted[] = [];
  for (const { role, input } of requests) {
    const agent = initiative.agents.find((a) => a.role === role);
    if (!agent) {
      results.push({ role, status: "error", error: `"${name}" has no agent "${role}".` });
      continue;
    }
    const running: AgentStarted = {
      role,
      status: "error",
      error: `"${role}" is already running; its input was not delivered.`,
    };
    // A crashed session leaves its status file behind and blocks the agent
    // here until the file is cleared; accepted over launching a duplicate.
    if (deps.isTerminalOpen(initiative, agent) || existsSync(deps.statusPath(initiative, agent))) {
      results.push(running);
      continue;
    }
    const brief = input ? await deps.writeBrief(initiative, role, input) : undefined;
    const status = await deps.launch(initiative, agent, brief);
    results.push(status ? { role, status, brief } : running);
  }
  return results;
}
