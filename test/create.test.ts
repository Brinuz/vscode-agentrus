import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createFromPlan, createFromSpec, invalidName } from "../src/create";
import { Initiative, InitiativeSpec } from "../src/model";
import { Store } from "../src/store";
import { fakeContext, git, tempDir, tempRepo } from "./helpers";
import { setConfiguration } from "./vscode";

function setup() {
  const repo = tempRepo();
  const parent = tempDir();
  setConfiguration({ "agentrus.worktreeRoot": parent });
  const store = new Store(fakeContext().context, repo);
  return { repo, parent, store };
}

const named = (name: string) => ({ name }) as Initiative;

describe("invalidName", () => {
  it("refuses a name with no letters or digits", () => {
    expect(invalidName("!!!", [])).toBe("Give it a name with some letters or digits.");
  });

  it("refuses a name that differs from an existing one only by punctuation, naming it", () => {
    expect(invalidName("auth-revamp!", [named("Auth revamp")])).toBe(
      '"Auth revamp" already uses the docs folder "auth-revamp" — pick a name that differs by more than punctuation.',
    );
  });

  it("refuses the Workbench's name", () => {
    const { store } = setup();
    expect(invalidName("workbench", store.all())).toBe(
      '"Workbench" already uses the docs folder "workbench" — pick a name that differs by more than punctuation.',
    );
  });
});

describe("createFromSpec in the repo", () => {
  it("stores an unmanaged initiative on the repo's current branch, name trimmed", async () => {
    const { repo, store } = setup();
    const { initiative, warnings } = await createFromSpec(repo, store, { name: "  Auth  ", where: "repo" });

    expect(initiative).toMatchObject({ name: "Auth", managed: false, branch: "main", worktreePath: repo });
    expect(warnings).toEqual([]);
    expect(store.find(initiative.id)).toBeDefined();
  });
});

describe("createFromSpec on a new worktree", () => {
  it("defaults the branch to the prefix plus the slug, the directory to the worktree root plus the slug, cut from the current ref", async () => {
    const { repo, parent, store } = setup();
    const { initiative } = await createFromSpec(repo, store, { name: "Auth Revamp", where: "worktree" });

    const directory = join(parent, "auth-revamp");
    expect(initiative).toMatchObject({
      name: "Auth Revamp",
      branch: "initiative/auth-revamp",
      worktreePath: directory,
      managed: true,
    });
    expect(git(directory, "rev-parse", "--abbrev-ref", "HEAD")).toBe("initiative/auth-revamp");
    expect(git(directory, "rev-parse", "HEAD")).toBe(git(repo, "rev-parse", "main"));
  });

  async function refusal(spec: Partial<InitiativeSpec>, setupRepo?: (repo: string, parent: string) => string) {
    const { repo, parent, store } = setup();
    const directory = setupRepo?.(repo, parent);
    const attempt = createFromSpec(repo, store, {
      name: "Auth",
      where: "worktree",
      ...(directory ? { directory } : {}),
      ...spec,
    });
    return { attempt, store, directory };
  }

  it("refuses a relative directory", async () => {
    const { attempt, store } = await refusal({ directory: "relative/dir" });
    await expect(attempt).rejects.toThrow(/^Needs an absolute path\.$/);
    expect(store.all()).toHaveLength(1);
  });

  it("refuses a directory that is not empty", async () => {
    const { attempt, store, directory } = await refusal({}, (_, parent) => {
      const dir = join(parent, "taken");
      mkdirSync(dir);
      writeFileSync(join(dir, "file"), "x");
      return dir;
    });
    await expect(attempt).rejects.toThrow(`${directory} already exists and is not empty.`);
    expect(store.all()).toHaveLength(1);
  });

  it("refuses a directory inside the repo", async () => {
    const { attempt, store, directory } = await refusal({}, (repo) => join(repo, "nested"));
    await expect(attempt).rejects.toThrow(`${directory} is inside the repository.`);
    expect(store.all()).toHaveLength(1);
  });

  it("refuses a branch already checked out in another worktree", async () => {
    const { attempt, store } = await refusal({ branch: "main" });
    await expect(attempt).rejects.toThrow(
      '"main" is already checked out in another worktree — git allows only one at a time.',
    );
    expect(store.all()).toHaveLength(1);
  });
});

describe("createFromSpec on an existing branch", () => {
  it("refuses without a branch", async () => {
    const { repo, store } = setup();
    await expect(createFromSpec(repo, store, { name: "Auth", where: "existing" })).rejects.toThrow(
      "Name the branch to check out.",
    );
  });

  it("refuses a local branch together with a baseRef", async () => {
    const { repo, store } = setup();
    git(repo, "branch", "x");
    await expect(
      createFromSpec(repo, store, { name: "Auth", where: "existing", branch: "x", baseRef: "origin/x" }),
    ).rejects.toThrow('"x" already exists locally, so it cannot be created to track "origin/x".');
    expect(store.all()).toHaveLength(1);
  });

  it("refuses a branch that is neither local nor remote", async () => {
    const { repo, store } = setup();
    await expect(createFromSpec(repo, store, { name: "Auth", where: "existing", branch: "nope" })).rejects.toThrow(
      'No local or remote branch named "nope".',
    );
  });

  it("checks out a local branch as it is, creating no branch", async () => {
    const { repo, parent, store } = setup();
    git(repo, "branch", "feature");
    const { initiative } = await createFromSpec(repo, store, { name: "Auth", where: "existing", branch: "feature" });

    const directory = join(parent, "feature");
    expect(initiative).toMatchObject({ branch: "feature", worktreePath: directory, managed: true });
    expect(git(directory, "rev-parse", "--abbrev-ref", "HEAD")).toBe("feature");
    expect(git(repo, "branch", "--format=%(refname:short)").split("\n").sort()).toEqual(["feature", "main"]);
  });
});

describe("createFromPlan", () => {
  it("fails loudly on a plan tracking origin/x when a local x exists, checking nothing out and storing nothing (F2)", async () => {
    const { repo, parent, store } = setup();
    const origin = tempRepo();
    git(origin, "checkout", "-q", "-b", "x");
    git(origin, "commit", "-q", "--allow-empty", "-m", "remote work");
    git(repo, "remote", "add", "origin", origin);
    git(repo, "fetch", "-q", "origin");
    git(repo, "branch", "x");
    const directory = join(parent, "x");

    await expect(
      createFromPlan(repo, store, "Auth", { branch: "x", directory, baseRef: "origin/x", track: true }),
    ).rejects.toThrow(/^Could not create the worktree: /);
    expect(store.all()).toHaveLength(1);
    expect(existsSync(directory)).toBe(false);
    expect(git(repo, "worktree", "list", "--porcelain")).not.toContain("branch refs/heads/x");
  });

  it("copies the listed files into the worktree and warns about the missing ones", async () => {
    const { repo, parent, store } = setup();
    setConfiguration({ "agentrus.copyToWorktree": [".env", "missing.txt"] });
    writeFileSync(join(repo, ".env"), "SECRET=1\n");
    const directory = join(parent, "copied");

    const { initiative, warnings } = await createFromPlan(repo, store, "Auth", {
      branch: "copied",
      directory,
      baseRef: "main",
    });

    expect(readFileSync(join(directory, ".env"), "utf8")).toBe("SECRET=1\n");
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toMatch(/^Worktree created, but some files were not copied — missing\.txt: ENOENT/);
    expect(store.find(initiative.id)).toMatchObject({ name: "Auth", branch: "copied", managed: true });
  });
});
