import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { hasUncommittedWork, removeWorktree } from "../src/git";
import { git, tempDir, tempRepo } from "./helpers";

function withWorktree() {
  const repo = tempRepo();
  const worktree = join(tempDir(), "wt");
  git(repo, "worktree", "add", "-q", "-b", "wt", worktree);
  return { repo, worktree };
}

describe("hasUncommittedWork", () => {
  it("is false for a clean worktree", async () => {
    const { worktree } = withWorktree();
    expect(await hasUncommittedWork(worktree)).toBe(false);
  });

  it("is true for an untracked file", async () => {
    const { worktree } = withWorktree();
    writeFileSync(join(worktree, "new.txt"), "x");
    expect(await hasUncommittedWork(worktree)).toBe(true);
  });
});

describe("removeWorktree", () => {
  it("removes a clean worktree", async () => {
    const { repo, worktree } = withWorktree();
    await removeWorktree(repo, worktree, false);
    expect(existsSync(worktree)).toBe(false);
  });

  it("refuses a dirty worktree without force, leaving the work in place", async () => {
    const { repo, worktree } = withWorktree();
    writeFileSync(join(worktree, "README.md"), "changed\n");

    await expect(removeWorktree(repo, worktree, false)).rejects.toThrow();
    expect(existsSync(join(worktree, "README.md"))).toBe(true);
    expect(git(worktree, "status", "--porcelain")).toBe("M README.md");
  });

  it("removes a dirty worktree with force", async () => {
    const { repo, worktree } = withWorktree();
    writeFileSync(join(worktree, "README.md"), "changed\n");
    await removeWorktree(repo, worktree, true);
    expect(existsSync(worktree)).toBe(false);
  });
});
