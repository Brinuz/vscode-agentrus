import * as assert from "node:assert";
import * as vscode from "vscode";

export const EXTENSION_ID = "bmonteiro.agentrus";

/** Where the test instance keeps the MCP config. Set by .vscode-test.mjs. */
export const MCP_CONFIG_DIR = process.env.AGENTRUS_TEST_MCP_DIR ?? "";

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
