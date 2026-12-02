import { createHash } from "node:crypto";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { DEFAULT_AGENTS, Initiative } from "../src/model";
import { Store } from "../src/store";
import { fakeContext, git, tempDir, tempRepo } from "./helpers";

const ROOT = "/repos/app";
const KEY = `agentrus.initiatives/${ROOT}`;
const ORDERED = `agentrus.ordered/${ROOT}`;

function workbenchId(root: string): string {
  return createHash("sha256").update(root).digest("hex").slice(0, 32);
}

function stored(id: string, extra: Partial<Initiative> = {}): Initiative {
  return {
    id,
    name: id,
    worktreePath: `/wt/${id}`,
    managed: true,
    agents: [],
    shells: [],
    docs: [],
    createdAt: 1,
    ...extra,
  };
}

async function storeWith(initiatives: Initiative[]) {
  const fake = fakeContext();
  await fake.globalState.update(KEY, initiatives);
  await fake.globalState.update(ORDERED, true);
  return { ...fake, store: new Store(fake.context, ROOT) };
}

const ids = (store: Store) => store.all().map((i) => i.id);

describe("Workbench pinning", () => {
  it("gives a new repo exactly one Workbench, first, unmanaged, on the root, with an id derived from the root", () => {
    const { context } = fakeContext();
    const store = new Store(context, ROOT);

    const all = store.all();
    expect(all).toHaveLength(1);
    expect(all[0]).toMatchObject({
      name: "Workbench",
      base: true,
      managed: false,
      worktreePath: ROOT,
      id: workbenchId(ROOT),
    });
  });

  it("derives the same Workbench id in two stores on the same root", () => {
    const a = new Store(fakeContext().context, ROOT);
    const b = new Store(fakeContext().context, ROOT);
    expect(a.all()[0].id).toBe(b.all()[0].id);
  });

  it("moves a stored Workbench that is not first to the front, keeping the others' order", async () => {
    const base = stored("wb", { base: true, managed: false, worktreePath: ROOT });
    const { store } = await storeWith([stored("a"), base, stored("b")]);
    expect(ids(store)).toEqual(["wb", "a", "b"]);
  });

  it("adds a Workbench in front of stored initiatives that predate it, and persists it", async () => {
    const { store, globalState } = await storeWith([stored("a"), stored("b")]);
    expect(ids(store)).toEqual([workbenchId(ROOT), "a", "b"]);
    expect(globalState.get<Initiative[]>(KEY)?.map((i) => i.id)).toEqual([workbenchId(ROOT), "a", "b"]);
  });

  it("creates no Workbench and writes nothing without a repo root", () => {
    const { context, globalState } = fakeContext();
    const store = new Store(context, undefined);
    expect(store.all()).toEqual([]);
    expect(globalState.keys()).toEqual([]);
  });
});

describe("remove", () => {
  it("leaves the Workbench in place", async () => {
    const { store } = await storeWith([stored("a")]);
    await store.remove(workbenchId(ROOT));
    expect(ids(store)).toEqual([workbenchId(ROOT), "a"]);
  });

  it("removes only the initiative asked for", async () => {
    const { store } = await storeWith([stored("a"), stored("b")]);
    await store.remove("a");
    expect(ids(store)).toEqual([workbenchId(ROOT), "b"]);
  });
});

describe("moveInitiative", () => {
  it("does not move the Workbench", async () => {
    const { store } = await storeWith([stored("a")]);
    expect(await store.moveInitiative(workbenchId(ROOT), 1)).toBe(false);
    expect(ids(store)).toEqual([workbenchId(ROOT), "a"]);
  });

  it("does not move the top regular initiative above the Workbench", async () => {
    const { store } = await storeWith([stored("a"), stored("b")]);
    expect(await store.moveInitiative("a", -1)).toBe(false);
    expect(ids(store)).toEqual([workbenchId(ROOT), "a", "b"]);
  });

  it("clamps at the end instead of wrapping", async () => {
    const { store } = await storeWith([stored("a"), stored("b")]);
    expect(await store.moveInitiative("a", 5)).toBe(true);
    expect(ids(store)).toEqual([workbenchId(ROOT), "b", "a"]);
    expect(await store.moveInitiative("a", 1)).toBe(false);
  });

  it("moves a regular initiative by the delta", async () => {
    const { store } = await storeWith([stored("a"), stored("b"), stored("c")]);
    expect(await store.moveInitiative("c", -1)).toBe(true);
    expect(ids(store)).toEqual([workbenchId(ROOT), "a", "c", "b"]);
  });
});

describe("reorderInitiative", () => {
  it("refuses to drag the Workbench", async () => {
    const { store } = await storeWith([stored("a")]);
    expect(await store.reorderInitiative(workbenchId(ROOT), "a")).toBe(false);
    expect(ids(store)).toEqual([workbenchId(ROOT), "a"]);
  });

  it("lands an initiative dropped on the Workbench at index 1", async () => {
    const { store } = await storeWith([stored("a"), stored("b")]);
    expect(await store.reorderInitiative("b", workbenchId(ROOT))).toBe(true);
    expect(ids(store)).toEqual([workbenchId(ROOT), "b", "a"]);
  });

  it("puts an initiative dropped on no target last", async () => {
    const { store } = await storeWith([stored("a"), stored("b")]);
    expect(await store.reorderInitiative("a", undefined)).toBe(true);
    expect(ids(store)).toEqual([workbenchId(ROOT), "b", "a"]);
  });

  it("refuses a drop on itself", async () => {
    const { store } = await storeWith([stored("a"), stored("b")]);
    expect(await store.reorderInitiative("a", "a")).toBe(false);
    expect(ids(store)).toEqual([workbenchId(ROOT), "a", "b"]);
  });
});

describe("migration of stored initiatives", () => {
  it("fills missing shells, docs and managed with [], [] and true", async () => {
    const old = stored("a");
    const legacy: Partial<Initiative> = { ...old };
    delete legacy.shells;
    delete legacy.docs;
    delete legacy.managed;
    const { store } = await storeWith([legacy as Initiative]);

    expect(store.find("a")).toMatchObject({ shells: [], docs: [], managed: true });
  });

  it("joins a relative doc path to the worktree and leaves an absolute one", async () => {
    const { store } = await storeWith([
      stored("a", {
        docs: [
          { id: "d1", name: "plan", path: "docs/plan.md" },
          { id: "d2", name: "notes", path: "/elsewhere/notes.md" },
        ],
      }),
    ]);
    expect(store.find("a")?.docs.map((d) => d.path)).toEqual([
      join("/wt/a", "docs/plan.md"),
      "/elsewhere/notes.md",
    ]);
  });

  it("restarts an agent stored with a sessionId as not started, generation 1", async () => {
    const agent = { role: "dev", model: "opus", sessionId: "uuid", started: true, generation: 4 };
    const { store } = await storeWith([stored("a", { agents: [agent] })]);
    expect(store.find("a")?.agents.find((a) => a.role === "dev")).toEqual({
      role: "dev",
      model: "opus",
      started: false,
      generation: 1,
    });
  });

  it("inserts missing default agents in DEFAULT_AGENTS order, user-named agents after", async () => {
    const { store } = await storeWith([
      stored("a", {
        agents: [
          { role: "dev", model: "opus" },
          { role: "helper", model: "haiku", custom: true },
        ],
      }),
    ]);
    expect(store.find("a")?.agents.map((a) => a.role)).toEqual([...DEFAULT_AGENTS, "helper"]);
  });

  it("uses the legacy workspaceState list when globalState has none, then moves it over", async () => {
    const fake = fakeContext();
    await fake.workspaceState.update("agentrus.initiatives", [stored("old")]);
    const store = new Store(fake.context, ROOT);
    await new Promise((resolve) => setImmediate(resolve));

    expect(ids(store)).toEqual([workbenchId(ROOT), "old"]);
    expect(fake.globalState.get<Initiative[]>(KEY)?.map((i) => i.id)).toEqual([workbenchId(ROOT), "old"]);
    expect(fake.workspaceState.get("agentrus.initiatives")).toBeUndefined();
  });
});

describe("agents and docs", () => {
  it("refuses an agent whose role is taken", async () => {
    const { store } = await storeWith([stored("a")]);
    expect(await store.addAgent("a", { role: "dev", model: "opus" })).toBeUndefined();
    expect(store.find("a")?.agents.filter((a) => a.role === "dev")).toHaveLength(1);
  });

  it("returns the existing doc when the same path is added again", async () => {
    const { store } = await storeWith([stored("a")]);
    const first = await store.addDoc("a", "plan", "/docs/plan.md");
    const second = await store.addDoc("a", "other name", "/docs/plan.md");
    expect(second).toEqual(first);
    expect(store.find("a")?.docs).toHaveLength(1);
  });
});

describe("reconcile", () => {
  it("drops a managed initiative whose worktree is gone, never an unmanaged one or the Workbench", async () => {
    const repo = tempRepo();
    const parent = tempDir();
    const live = join(parent, "live");
    const gone = join(parent, "gone");
    git(repo, "worktree", "add", "-q", "-b", "live", live);

    const fake = fakeContext();
    const key = `agentrus.initiatives/${repo}`;
    await fake.globalState.update(key, [
      stored("live", { worktreePath: live }),
      stored("gone", { worktreePath: gone }),
      stored("unmanaged", { worktreePath: join(parent, "missing-too"), managed: false }),
    ]);
    await fake.globalState.update(`agentrus.ordered/${repo}`, true);
    const store = new Store(fake.context, repo);

    expect(await store.reconcile(repo)).toBe(true);
    expect(ids(store)).toEqual([workbenchId(repo), "live", "unmanaged"]);
  });

  it("drops nothing when git fails", async () => {
    const notARepo = tempDir();
    const { store } = await storeWith([stored("a", { worktreePath: "/nowhere" })]);
    expect(await store.reconcile(notARepo)).toBe(false);
    expect(ids(store)).toEqual([workbenchId(ROOT), "a"]);
  });
});
