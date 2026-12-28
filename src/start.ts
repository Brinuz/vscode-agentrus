import { existsSync } from "node:fs";
import { AgentStart, AgentStarted } from "./mcp";
import { Agent, cliOf, Initiative } from "./model";
import { message } from "./util";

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
    // The status file also catches an agent running in another window. Only for
    // Claude: Codex leaves the file behind whenever its terminal closes. A
    // crashed Claude session does too, and blocks the agent here until the file
    // is cleared; accepted over launching a duplicate.
    const runningElsewhere =
      cliOf(agent.model) === "claude" && existsSync(deps.statusPath(initiative, agent));
    if (deps.isTerminalOpen(initiative, agent) || runningElsewhere) {
      results.push(running);
      continue;
    }
    const brief = input ? await deps.writeBrief(initiative, role, input) : undefined;
    try {
      const status = await deps.launch(initiative, agent, brief);
      results.push(status ? { role, status, brief } : running);
    } catch (error) {
      results.push({ role, status: "error", error: message(error) });
    }
  }
  return results;
}
