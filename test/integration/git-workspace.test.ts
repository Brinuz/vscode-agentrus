import * as assert from "node:assert";
import { readdirSync } from "node:fs";
import * as vscode from "vscode";
import { activated, contributedCommands, MCP_CONFIG_DIR } from "./extension";

describe("in a git workspace", () => {
  it("activates without throwing", async () => {
    await activated();
  });

  it("registers every command in contributes.commands", async () => {
    const extension = await activated();
    const registered = new Set(await vscode.commands.getCommands(true));
    const missing = contributedCommands(extension).filter((command) => !registered.has(command));
    assert.deepStrictEqual(missing, []);
  });

  // after-run.mjs checks the same folder is empty once the window has closed.
  it("writes the MCP config while it runs", async () => {
    await activated();
    const configs = readdirSync(MCP_CONFIG_DIR).filter((name) => /^agentrus-\d+\.json$/.test(name));
    assert.strictEqual(configs.length, 1);
  });
});
