import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeEach } from "vitest";
import { resetConfiguration } from "./vscode";

// Anything that reaches for ~/.claude lands in a throwaway home, and git sees
// neither the user's config nor their hooks or signing setup.
const home = mkdtempSync(join(tmpdir(), "agentrus-home-"));
process.env.HOME = home;
afterAll(() => rmSync(home, { recursive: true, force: true }));
process.env.GIT_CONFIG_GLOBAL = "/dev/null";
process.env.GIT_CONFIG_NOSYSTEM = "1";
process.env.GIT_AUTHOR_NAME = "Test";
process.env.GIT_AUTHOR_EMAIL = "test@example.invalid";
process.env.GIT_COMMITTER_NAME = "Test";
process.env.GIT_COMMITTER_EMAIL = "test@example.invalid";

beforeEach(() => resetConfiguration());
