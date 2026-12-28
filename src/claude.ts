import * as vscode from "vscode";
import type { Cli } from "./cli";
import { ensureHookSettings } from "./hooks";
import { deleteSessions, launchCommand, sessionExists } from "./sessions";
import { claudeSkillDirs, listSkills } from "./skills";

export function claudeCli(context: vscode.ExtensionContext): Cli {
  return {
    async prepare({ initiative, agent, session, docsDir, instanceId, briefPath, mcp }) {
      const claudeCommand = vscode.workspace
        .getConfiguration("agentrus")
        .get<string>("claudeCommand", "claude");

      // Rewritten on every launch, so an agent whose conversation predates the
      // status hooks starts reporting as soon as it is next opened.
      const settings = await ensureHookSettings(context, initiative, agent, instanceId);

      // Disk is the source of truth for create-vs-resume: resuming a name with
      // no session behind it opens claude's picker and eats any queued prompt,
      // so the `started` flag alone (stale after a terminal closed before its
      // first message) is not enough to decide.
      const resumed = instanceId
        ? false
        : ((await sessionExists(initiative.worktreePath, session)) ?? agent.started ?? false);

      return {
        command: launchCommand(claudeCommand, session, agent, resumed, docsDir, settings, {
          mcpConfig: mcp?.configPath,
          briefPath,
        }),
        resumed,
      };
    },

    async deleteSessions(worktreePath, name) {
      await deleteSessions(worktreePath, name);
    },

    skills: (worktreePath) => listSkills(claudeSkillDirs(worktreePath)),
  };
}
