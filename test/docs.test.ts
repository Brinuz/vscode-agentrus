import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { archiveDocs, archiveRoot, docsDir, ensureDocsDir, writeBrief } from "../src/docs";
import { Initiative } from "../src/model";
import { Store } from "../src/store";
import { fakeContext } from "./helpers";

const ROOT = "/repos/vscode-agentrus";

function setup() {
  const fake = fakeContext();
  const store = new Store(fake.context, ROOT);
  return { ...fake, store, workbench: store.all()[0] };
}

describe("docsDir", () => {
  it("gives the Workbench one folder per repo, named after the repo and its id", () => {
    const { context, storage, workbench } = setup();
    expect(docsDir(context, workbench)).toBe(join(storage, "docs", "workbench-vscode-agentrus-a5514895"));
    expect(docsDir(context, workbench)).toBe(docsDir(context, workbench));
  });

  it("keeps a regular initiative named like the Workbench out of its folder", async () => {
    const { context, store, storage, workbench } = setup();
    const lookalike = await store.add("Workbench-like", ROOT, "main", false);
    expect(docsDir(context, lookalike)).toBe(join(storage, "docs", "workbench-like"));
    expect(docsDir(context, lookalike)).not.toBe(docsDir(context, workbench));
  });
});

describe("archiveDocs on the Workbench", () => {
  it("moves the folder into the archive, records the branch it was given, and lets a fresh folder start", async () => {
    const { context, workbench } = setup();
    const dir = await ensureDocsDir(context, workbench);
    writeFileSync(join(dir, "PLAN.md"), "plan\n");
    mkdirSync(join(dir, "screens"));

    const withBranch: Initiative = { ...workbench, branch: "feature/x" };
    await archiveDocs(context, withBranch, "abc123");

    expect(existsSync(dir)).toBe(false);
    const [folder] = readdirSync(archiveRoot(context)).filter((name) => name !== "INDEX.md");
    expect(folder).toMatch(/^workbench-vscode-agentrus-a5514895-\d{4}-\d{2}-\d{2}$/);
    const archived = join(archiveRoot(context), folder);
    expect(readdirSync(archived).sort()).toEqual(["ARCHIVE.md", "PLAN.md", "screens"]);
    const manifest = readFileSync(join(archived, "ARCHIVE.md"), "utf8");
    expect(manifest).toContain('branch: "feature/x"');
    expect(manifest).toContain('head: "abc123"');
    expect(manifest).toContain("a fresh session every launch");

    expect(await ensureDocsDir(context, workbench)).toBe(dir);
    expect(readdirSync(dir)).toEqual([]);
  });
});

describe("writeBrief", () => {
  it("writes the input to BRIEF-<slug of role>.md and overwrites an earlier one", async () => {
    const { context, workbench } = setup();
    const dir = await ensureDocsDir(context, workbench);

    const path = await writeBrief(dir, "Data Wrangler", "first");
    expect(path).toBe(join(dir, "BRIEF-data-wrangler.md"));
    await writeBrief(dir, "Data Wrangler", "second");
    expect(readFileSync(path, "utf8")).toBe("second");
  });
});
