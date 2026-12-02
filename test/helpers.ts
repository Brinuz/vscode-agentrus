import { execFileSync } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type * as vscode from "vscode";
import { onTestFinished } from "vitest";

/** Stored as JSON, like VS Code does: what comes back is a copy. */
class Memento {
  private readonly values = new Map<string, unknown>();

  keys(): readonly string[] {
    return [...this.values.keys()];
  }

  get<T>(key: string, fallback?: T): T | undefined {
    return this.values.has(key) ? structuredClone(this.values.get(key) as T) : fallback;
  }

  async update(key: string, value: unknown): Promise<void> {
    if (value === undefined) {
      this.values.delete(key);
    } else {
      this.values.set(key, structuredClone(value));
    }
  }

  setKeysForSync(): void {}
}

export interface FakeContext {
  context: vscode.ExtensionContext;
  globalState: Memento;
  workspaceState: Memento;
  storage: string;
}

export function fakeContext(): FakeContext {
  const globalState = new Memento();
  const workspaceState = new Memento();
  const storage = tempDir();
  const context: Partial<vscode.ExtensionContext> = {
    globalState,
    workspaceState,
    globalStorageUri: { fsPath: storage } as vscode.Uri,
    subscriptions: [],
  };
  return { context: context as vscode.ExtensionContext, globalState, workspaceState, storage };
}

/** A fresh directory, canonical (macOS /var is /private/var), removed after the test. */
export function tempDir(): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "agentrus-test-")));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

export function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
}

/** `git init` on branch main with one commit, removed after the test. */
export function tempRepo(): string {
  const repo = tempDir();
  git(repo, "init", "-q", "-b", "main");
  writeFileSync(join(repo, "README.md"), "test\n");
  git(repo, "add", "README.md");
  git(repo, "commit", "-q", "-m", "initial");
  return repo;
}
