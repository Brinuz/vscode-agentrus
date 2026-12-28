import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Outside the repo: VS Code puts a socket in here, and macOS refuses a socket
// path over 103 characters, which test-cli's default exceeds in most worktrees.
// Named by checkout, so two worktrees can run their tests at once.
const checkout = createHash("sha256").update(import.meta.dirname).digest("hex").slice(0, 8);

export const USER_DATA_DIR = join(tmpdir(), `agentrus-it-${checkout}`);
export const MCP_CONFIG_DIR = join(USER_DATA_DIR, "User/globalStorage/bmonteiro.agentrus/mcp");
