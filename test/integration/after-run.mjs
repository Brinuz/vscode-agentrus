// Runs once the test windows have closed. Deactivation disposes the MCP server,
// which deletes its config file; one left behind means disposal broke off.
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";

const dir = join(import.meta.dirname, "../../.vscode-test/user-data/User/globalStorage/bmonteiro.agentrus/mcp");
if (!existsSync(dir)) {
  console.error(`after-run: ${dir} does not exist, so the extension never started its MCP server.`);
  process.exit(1);
}
const left = readdirSync(dir).filter((name) => /^agentrus-\d+\.json$/.test(name));
if (left.length > 0) {
  console.error(`after-run: not disposed cleanly, MCP config left behind: ${left.join(", ")}`);
  process.exit(1);
}
console.log("after-run: MCP config removed on window close, deactivation disposed cleanly.");
