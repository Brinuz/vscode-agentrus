import * as assert from "node:assert";
import * as vscode from "vscode";
import { activated, contributedCommands } from "./extension";

describe("in a folder that is not a git repo", () => {
  it("activates without throwing", async () => {
    await activated();
  });

  it("still registers every command in contributes.commands", async () => {
    const extension = await activated();
    const registered = new Set(await vscode.commands.getCommands(true));
    const missing = contributedCommands(extension).filter((command) => !registered.has(command));
    assert.deepStrictEqual(missing, []);
  });
});
