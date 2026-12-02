import { readdir } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import * as vscode from "vscode";
import { addWorktree, canonical, currentRef, listBranches, listRemoteBranches } from "./git";
import { Initiative, InitiativeSpec } from "./model";
import { seedWorktree } from "./seed";
import { Store } from "./store";
import { message, slugify } from "./util";

export interface WorktreePlan {
  branch: string;
  directory: string;
  /** The ref a new branch is cut from, or the remote branch being tracked. */
  baseRef?: string;
  /** Whether the branch is created as a tracking branch for `baseRef`. */
  track?: boolean;
}

export async function isNonEmptyDir(path: string): Promise<boolean> {
  try {
    return (await readdir(path)).length > 0;
  } catch {
    // Missing, or not a directory — either way git will have its own say.
    return false;
  }
}

/** Whether `path` sits under `parent`. Both canonicalized: on macOS /tmp is
 * really /private/tmp, and a symlinked path would otherwise look unrelated. */
export async function isInside(parent: string, path: string): Promise<boolean> {
  const [a, b] = await Promise.all([canonical(parent), canonical(path)]);
  const rel = relative(a, b);
  return rel !== "" && !rel.startsWith("..") && !isAbsolute(rel);
}

/** Git's rules for a ref name, enough of them to catch a typo early. */
export function invalidBranch(value: string): string | undefined {
  const name = value.trim();
  if (!name) {
    return "Give the branch a name.";
  }
  if (/[\s~^:?*[\\]/.test(name)) {
    return "No spaces, and none of ~ ^ : ? * [ \\";
  }
  if (name.startsWith("/") || name.endsWith("/") || name.includes("//")) {
    return "No leading, trailing or doubled slashes.";
  }
  if (name.includes("..") || name.startsWith("-") || name.endsWith(".lock")) {
    return "Cannot contain \"..\", start with \"-\", or end with \".lock\".";
  }
  return undefined;
}

/**
 * Two initiatives whose names slugify the same would share a docs folder
 * (docs.ts) and produce the same session names (sessions.ts) — each one's
 * agents writing into the other's notes. Caught at creation, the only moment
 * the clash can be introduced. The Workbench is in the list, so no initiative
 * can be named after it.
 */
export function invalidName(value: string, initiatives: Initiative[]): string | undefined {
  const slug = slugify(value);
  if (!slug) {
    return "Give it a name with some letters or digits.";
  }
  const clash = initiatives.find((i) => slugify(i.name) === slug);
  return clash
    ? `"${clash.name}" already uses the docs folder "${slug}" — pick a name that differs by more than punctuation.`
    : undefined;
}

export interface Created {
  initiative: Initiative;
  warnings: string[];
}

/** What the UI does once the worktree plan is settled. */
export async function createFromPlan(
  root: string,
  store: Store,
  name: string,
  plan: WorktreePlan,
): Promise<Created> {
  let created: string;
  try {
    created = await addWorktree(
      root,
      plan.directory,
      plan.branch,
      plan.baseRef ?? plan.branch,
      plan.track,
    );
  } catch (error) {
    throw new Error(`Could not create the worktree: ${message(error)}`);
  }

  // Untracked config (.env and friends) does not travel with `git worktree
  // add`; carry over whatever the user listed.
  const copies = vscode.workspace.getConfiguration("agentrus").get<string[]>("copyToWorktree", []);
  const failures = await seedWorktree(root, created, copies);
  const warnings =
    failures.length > 0
      ? [`Worktree created, but some files were not copied — ${failures.join("; ")}`]
      : [];
  return { initiative: await store.add(name, created, plan.branch, true), warnings };
}

/** The MCP tool's way in: no prompts, so refusals throw the UI's own wording. */
export async function createFromSpec(root: string, store: Store, spec: InitiativeSpec): Promise<Created> {
  const name = spec.name.trim();
  const nameProblem = invalidName(name, store.all());
  if (nameProblem) {
    throw new Error(nameProblem);
  }
  if (spec.where === "repo") {
    return { initiative: await store.add(name, root, await currentRef(root), false), warnings: [] };
  }
  return createFromPlan(root, store, name, await planFromSpec(root, spec, name));
}

/**
 * Fills in what the spec leaves out the way the UI proposes it, and refuses
 * what the UI would warn about: a directory inside the repo included, since
 * an MCP caller has nobody to ask "use it anyway".
 */
async function planFromSpec(root: string, spec: InitiativeSpec, name: string): Promise<WorktreePlan> {
  const config = vscode.workspace.getConfiguration("agentrus");
  const parent = worktreeRoot(root, config.get<string>("worktreeRoot", ""));
  const plan =
    spec.where === "worktree"
      ? await newBranchPlan(
          root,
          spec,
          `${config.get<string>("branchPrefix", "initiative/")}${slugify(name)}`,
          parent,
        )
      : await existingBranchPlan(root, spec, parent);

  const branchProblem = invalidBranch(plan.branch);
  if (branchProblem) {
    throw new Error(branchProblem);
  }
  if (!isAbsolute(plan.directory)) {
    throw new Error("Needs an absolute path.");
  }
  if (await isNonEmptyDir(plan.directory)) {
    throw new Error(`${plan.directory} already exists and is not empty.`);
  }
  if (await isInside(root, plan.directory)) {
    throw new Error(`${plan.directory} is inside the repository.`);
  }
  return plan;
}

/** The directory follows the branch, unless both are left out. */
async function newBranchPlan(
  root: string,
  spec: InitiativeSpec,
  defaultBranch: string,
  parent: string,
): Promise<WorktreePlan> {
  const branch = spec.branch ?? defaultBranch;
  await refuseTakenBranch(root, branch);
  return {
    branch,
    directory: spec.directory ?? join(parent, slugify(spec.branch ?? spec.name)),
    baseRef: spec.baseRef ?? (await currentRef(root)),
  };
}

async function existingBranchPlan(
  root: string,
  spec: InitiativeSpec,
  parent: string,
): Promise<WorktreePlan> {
  if (!spec.branch) {
    throw new Error("Name the branch to check out.");
  }
  const local = (await listBranches(root)).some((branch) => branch.name === spec.branch);
  if (local && spec.baseRef) {
    throw new Error(
      `"${spec.branch}" already exists locally, so it cannot be created to track "${spec.baseRef}".`,
    );
  }
  if (local) {
    await refuseTakenBranch(root, spec.branch);
    return { branch: spec.branch, directory: spec.directory ?? join(parent, slugify(spec.branch)) };
  }
  const remotes = await listRemoteBranches(root);
  const remoteRef = spec.baseRef ?? spec.branch;
  if (!remotes.includes(remoteRef)) {
    throw new Error(`No local or remote branch named "${remoteRef}".`);
  }
  const branch = spec.baseRef ? spec.branch : withoutRemote(spec.branch);
  return {
    branch,
    directory: spec.directory ?? join(parent, slugify(branch)),
    baseRef: remoteRef,
    track: true,
  };
}

async function refuseTakenBranch(root: string, name: string): Promise<void> {
  const taken = (await listBranches(root)).find((branch) => branch.name === name)?.worktree;
  if (taken) {
    throw new Error(
      `"${name}" is already checked out in another worktree — git allows only one at a time.`,
    );
  }
}

/** "origin/feature/x" → "feature/x", the name a local branch would take. */
export function withoutRemote(ref: string): string {
  return ref.split("/").slice(1).join("/");
}

export function worktreeRoot(root: string, configured: string): string {
  if (!configured) {
    return join(dirname(root), `${basename(root)}-worktrees`);
  }
  return isAbsolute(configured) ? configured : resolve(root, configured);
}
