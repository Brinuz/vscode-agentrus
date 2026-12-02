import { mkdir, readdir, readFile, rename, stat, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import * as vscode from "vscode";
import { Doc, Initiative } from "./model";
import { sessionName } from "./sessions";
import { slugify } from "./util";

/**
 * Docs live in the extension's global storage rather than in the repo: they
 * are notes about the work, not part of it, so there is nothing to commit and
 * nothing to gitignore. Keeping them outside the worktree also means they
 * survive the initiative's worktree being removed.
 *
 * Agents are launched with `--add-dir` on this folder so they can still read
 * and write the docs despite them living outside the working tree.
 */
export function docsDir(context: vscode.ExtensionContext, initiative: Initiative): string {
  return join(context.globalStorageUri.fsPath, "docs", docsSlug(initiative));
}

/** Every repo has a Workbench by the same name, so its folder carries the repo too. */
function docsSlug(initiative: Initiative): string {
  return initiative.base
    ? `workbench-${slugify(basename(initiative.worktreePath))}-${initiative.id.slice(0, 8)}`
    : slugify(initiative.name);
}

export async function ensureDocsDir(
  context: vscode.ExtensionContext,
  initiative: Initiative,
): Promise<string> {
  const dir = docsDir(context, initiative);
  await mkdir(dir, { recursive: true });
  return dir;
}

export async function writeBrief(docsDir: string, role: string, input: string): Promise<string> {
  const path = join(docsDir, `BRIEF-${slugify(role)}.md`);
  await writeFile(path, input);
  return path;
}

/** A file in the docs folder, and the subfolder it sits in. */
export interface DocFile extends Doc {
  /** Relative to the docs folder, `/`-separated; "" for the top level. */
  folder: string;
}

/** A subfolder of the docs folder, e.g. the screenshots of one QA run. */
export interface DocFolder {
  /** Relative to the docs folder, `/`-separated. */
  rel: string;
  name: string;
  path: string;
}

export interface DocTree {
  files: DocFile[];
  folders: DocFolder[];
}

/**
 * Everything currently in the initiative's docs folder, subfolders included.
 * The folder IS the source of truth: anything that lands there — created by
 * the user or written by an agent — shows up without being registered
 * anywhere. Dotfiles and dot-folders stay hidden at every level.
 */
export async function listDocTree(
  context: vscode.ExtensionContext,
  initiative: Initiative,
): Promise<DocTree> {
  const tree: DocTree = { files: [], folders: [] };
  await walk(docsDir(context, initiative), "", tree);
  return tree;
}

async function walk(dir: string, rel: string, tree: DocTree): Promise<void> {
  let entries: [string, vscode.FileType][];
  try {
    entries = await vscode.workspace.fs.readDirectory(vscode.Uri.file(dir));
  } catch {
    // Not created yet: no agent has launched and no doc has been added.
    return;
  }
  for (const [name, type] of entries.sort(([a], [b]) => a.localeCompare(b))) {
    if (name.startsWith(".")) {
      continue;
    }
    const path = join(dir, name);
    const childRel = rel ? `${rel}/${name}` : name;
    if (type === vscode.FileType.Directory) {
      tree.folders.push({ rel: childRel, name, path });
      await walk(path, childRel, tree);
    } else if (type === vscode.FileType.File) {
      tree.files.push({ id: `file:${childRel}`, name, path, folder: rel });
    }
  }
}

/** Every file in the docs folder, at any depth. */
export async function listDocFiles(
  context: vscode.ExtensionContext,
  initiative: Initiative,
): Promise<DocFile[]> {
  return (await listDocTree(context, initiative)).files;
}

/**
 * The docs subfolder at `path`, or undefined if `path` is not one — a
 * payload from the webview is only trusted once it is found in the listing.
 */
export async function findDocFolder(
  context: vscode.ExtensionContext,
  initiative: Initiative,
  path: string,
): Promise<DocFolder | undefined> {
  return (await listDocTree(context, initiative)).folders.find((folder) => folder.path === path);
}

export async function hasDocs(
  context: vscode.ExtensionContext,
  initiative: Initiative,
): Promise<boolean> {
  return initiative.docs.length > 0 || (await listDocFiles(context, initiative)).length > 0;
}

/**
 * Docs of removed initiatives, one folder each, next to `docs/` rather than
 * inside it so the docs root only ever holds live initiatives.
 */
export function archiveRoot(context: vscode.ExtensionContext): string {
  return join(context.globalStorageUri.fsPath, "archive");
}

export async function ensureArchiveRoot(context: vscode.ExtensionContext): Promise<string> {
  const dir = archiveRoot(context);
  await mkdir(dir, { recursive: true });
  return dir;
}

/** Linked docs are the user's own files, so only the docs folder goes. */
export async function trashDocs(
  context: vscode.ExtensionContext,
  initiative: Initiative,
): Promise<void> {
  const dir = docsDir(context, initiative);
  if (await exists(dir)) {
    await vscode.workspace.fs.delete(vscode.Uri.file(dir), { recursive: true, useTrash: true });
  }
}

/**
 * Moves the docs folder, dotfiles included, into the archive with an
 * ARCHIVE.md recording what an agent would need to pick the work back up.
 */
export async function archiveDocs(
  context: vscode.ExtensionContext,
  initiative: Initiative,
  head: string | undefined,
): Promise<void> {
  const root = await ensureArchiveRoot(context);
  const now = new Date();
  const base = `${docsSlug(initiative)}-${localDate(now)}`;
  let folder = base;
  for (let n = 2; await exists(join(root, folder)); n++) {
    folder = `${base}-${n}`;
  }
  const target = join(root, folder);

  const dir = docsDir(context, initiative);
  if (await exists(dir)) {
    await rename(dir, target);
  } else {
    await mkdir(target);
  }
  await writeFile(join(target, MANIFEST), manifest(initiative, head, now));
  await writeIndex(root);
}

export const MANIFEST = "ARCHIVE.md";

function manifest(initiative: Initiative, head: string | undefined, archived: Date): string {
  const fields = {
    name: initiative.name,
    branch: initiative.branch ?? "none",
    head: head ?? "unknown",
    worktree: initiative.worktreePath,
    created: new Date(initiative.createdAt).toISOString(),
    archived: archived.toISOString(),
  };
  const agents = initiative.agents.map(
    (agent) =>
      `- ${agent.role}: model ${agent.model}, skill ${agent.skill ?? "none"}, ${initiative.base ? "a fresh session every launch" : `session \`${sessionName(initiative, agent)}\``}`,
  );
  const linked = initiative.docs.map((doc) => `- ${doc.name}: ${doc.path}`);
  return [
    "---",
    // JSON strings are valid YAML, and survive names with colons or quotes.
    ...Object.entries(fields).map(([key, value]) => `${key}: ${JSON.stringify(value)}`),
    "---",
    "",
    `# ${initiative.name}`,
    "",
    `Archived from Agent"R"Us on ${localDate(archived)}.`,
    "",
    "## Agents",
    ...(agents.length > 0 ? agents : ["None."]),
    "",
    "## Linked docs",
    ...(linked.length > 0 ? linked : ["None."]),
    "",
  ].join("\n");
}

export interface Archive {
  folder: string;
  path: string;
  name: string;
  branch: string;
  archived: string;
  /** Visible files, the manifest excluded. */
  files: string[];
}

/** Newest first. */
export async function listArchives(context: vscode.ExtensionContext): Promise<Archive[]> {
  return readArchives(archiveRoot(context));
}

async function readArchives(root: string): Promise<Archive[]> {
  let folders: string[];
  try {
    folders = await readdir(root);
  } catch {
    return [];
  }
  const archives: Archive[] = [];
  for (const folder of folders) {
    const path = join(root, folder);
    let files: string[];
    let fields: Record<string, string>;
    try {
      files = await readdir(path);
      fields = frontmatter(await readFile(join(path, MANIFEST), "utf8"));
    } catch {
      continue;
    }
    archives.push({
      folder,
      path,
      name: fields.name ?? folder,
      branch: fields.branch ?? "none",
      archived: fields.archived ?? "",
      files: files.filter((name) => name !== MANIFEST && !name.startsWith(".")).sort(),
    });
  }
  return archives.sort((a, b) => b.archived.localeCompare(a.archived));
}

/**
 * Rebuilt from every folder's ARCHIVE.md rather than appended to, so folders
 * deleted or renamed by hand drop out on the next archive.
 */
async function writeIndex(root: string): Promise<void> {
  const lines = (await readArchives(root)).map(
    (archive) =>
      `- [${archive.name}](${encodeURI(archive.folder)}/${MANIFEST}) · branch ${archive.branch} · archived ${archive.archived.slice(0, 10)} · ${archive.files.length} files`,
  );
  const header = `# Agent"R"Us archive\n\nDocs of removed initiatives, one folder each. Each folder's ${MANIFEST} records the branch, commit, agents and linked docs.\n\n`;
  await writeFile(join(root, "INDEX.md"), header + lines.join("\n") + "\n");
}

function frontmatter(text: string): Record<string, string> {
  const fields: Record<string, string> = {};
  const block = /^---\n([\s\S]*?)\n---/.exec(text);
  for (const line of block?.[1].split("\n") ?? []) {
    const match = /^(\w+): (.*)$/.exec(line);
    if (match) {
      fields[match[1]] = JSON.parse(match[2]);
    }
  }
  return fields;
}

/** The removal date as the user sees it, not UTC's. */
function localDate(date: Date): string {
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${date.getFullYear()}-${month}-${day}`;
}

async function exists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}
