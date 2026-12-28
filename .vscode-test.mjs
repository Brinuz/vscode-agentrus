import { execFileSync } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defineConfig } from "@vscode/test-cli";
import { MCP_CONFIG_DIR, USER_DATA_DIR } from "./test/integration/user-data.mjs";

// A config left by an earlier, interrupted run would fail after-run.mjs.
rmSync(MCP_CONFIG_DIR, { recursive: true, force: true });

// Throwaway workspaces, never this repo: one git repo with a commit, one plain folder.
const scratch = realpathSync(mkdtempSync(join(tmpdir(), "agentrus-integration-")));
process.on("exit", () => rmSync(scratch, { recursive: true, force: true }));

const repo = join(scratch, "repo");
const plain = join(scratch, "plain");
const git = (...args) =>
  execFileSync("git", args, {
    cwd: repo,
    env: {
      ...process.env,
      GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_AUTHOR_NAME: "Test",
      GIT_AUTHOR_EMAIL: "test@example.invalid",
      GIT_COMMITTER_NAME: "Test",
      GIT_COMMITTER_EMAIL: "test@example.invalid",
    },
  });
execFileSync("mkdir", [repo, plain]);
git("init", "-q", "-b", "main");
writeFileSync(join(repo, "README.md"), "test\n");
git("add", "README.md");
git("commit", "-q", "-m", "initial");

// Insiders: the version under test cannot already be running, and Stable is the one in daily use.
const shared = {
  version: "insiders",
  launchArgs: ["--profile-temp", "--disable-extensions", `--user-data-dir=${USER_DATA_DIR}`],
  env: { AGENTRUS_TEST_MCP_DIR: MCP_CONFIG_DIR },
  mocha: { ui: "bdd", timeout: 60_000 },
};

export default defineConfig([
  { ...shared, label: "git workspace", files: "out/integration/git-workspace.test.js", workspaceFolder: repo },
  { ...shared, label: "plain folder", files: "out/integration/plain-folder.test.js", workspaceFolder: plain },
]);
