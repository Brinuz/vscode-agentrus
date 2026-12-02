import * as assert from "node:assert";
import { join } from "node:path";
import * as vscode from "vscode";

export const EXTENSION_ID = "bmonteiro.agentrus";

/** Where the test instance keeps the MCP config: test-cli's default user data dir. */
export const MCP_CONFIG_DIR = join(
  __dirname,
  "../../.vscode-test/user-data/User/globalStorage",
  EXTENSION_ID,
  "mcp",
);

export async function activated(): Promise<vscode.Extension<unknown>> {
  const extension = vscode.extensions.getExtension(EXTENSION_ID);
  assert.ok(extension, `${EXTENSION_ID} is not installed in the test instance`);
  await extension.activate();
  assert.strictEqual(extension.isActive, true);
  return extension;
}

export function contributedCommands(extension: vscode.Extension<unknown>): string[] {
  const { contributes } = extension.packageJSON as { contributes: { commands: { command: string }[] } };
  return contributes.commands.map((entry) => entry.command);
}
