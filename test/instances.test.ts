import { existsSync, writeFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import * as vscode from "vscode";
import { ensureHookSettings, settingsPath, statusPath } from "../src/hooks";
import { Instance, Instances, newInstance } from "../src/instances";
import { Initiative } from "../src/model";
import { Store } from "../src/store";
import { Terminals } from "../src/terminals";
import { fakeContext } from "./helpers";

const terminalNamed = (name: string) => ({ name, dispose: () => {} }) as vscode.Terminal;

/** The real registry; a terminal "opens" by being adopted under its key. */
function setup() {
  const fake = fakeContext();
  const store = new Store(fake.context, "/repos/app");
  const terminals = new Terminals();
  const instances = new Instances(fake.context, store, terminals);
  const workbench = store.all()[0];
  const open = (initiative: Initiative, key: string) => terminals.adopt(initiative, key, terminalNamed(key));
  return { ...fake, store, terminals, instances, workbench, open };
}

describe("closing Workbench sessions", () => {
  it("keeps a running session listed when two others close back to back, and removes both closed ones' hook files (F1)", async () => {
    const { context, terminals, instances, workbench, open } = setup();
    const dev = workbench.agents.find((a) => a.role === "dev")!;
    const started: Instance[] = [];
    for (let n = 0; n < 3; n++) {
      const instance = newInstance(workbench, dev);
      await ensureHookSettings(context, workbench, dev, instance.id);
      writeFileSync(statusPath(context, workbench, dev, instance.id), "Stop\n");
      instances.add(instance);
      open(workbench, instance.key);
      started.push(instance);
    }
    const [first, second, third] = started;

    // The second close fires while the first run is still awaiting file removal.
    terminals.disposeKey(workbench, first.key);
    terminals.disposeKey(workbench, second.key);

    const gone = (i: Instance) =>
      !existsSync(settingsPath(context, workbench, dev, i.id)) &&
      !existsSync(statusPath(context, workbench, dev, i.id));
    await vi.waitFor(() => expect(gone(first) && gone(second)).toBe(true));
    expect(instances.all().map((i) => i.id)).toEqual([third.id]);
    expect(gone(third)).toBe(false);
  });
});

describe("adopting a terminal that survived a reload (F8)", () => {
  it("takes a Workbench session terminal, keys it by role and id, and lists it before the terminal is adopted", () => {
    const { terminals, instances, workbench } = setup();
    const listedAtAdopt: string[][] = [];
    const adopt = terminals.adopt.bind(terminals);
    vi.spyOn(terminals, "adopt").mockImplementation((...args) => {
      listedAtAdopt.push(instances.all().map((i) => i.key));
      adopt(...args);
    });
    const terminal = terminalNamed("Workbench-dev-0a1b2c3d");

    expect(instances.adopt(workbench, terminal)).toBe(true);

    expect(instances.find(workbench.id, "0a1b2c3d")).toEqual({
      id: "0a1b2c3d",
      initiativeId: workbench.id,
      role: "dev",
      sessionName: "Workbench-dev-0a1b2c3d",
      key: "agent:dev:0a1b2c3d",
    });
    expect(listedAtAdopt).toEqual([["agent:dev:0a1b2c3d"]]);
    expect(terminals.isRunning(workbench, "agent:dev:0a1b2c3d")).toBe(true);
  });

  it("takes a role with a hyphen in it", async () => {
    const { store, instances, workbench } = setup();
    await store.addAgent(workbench.id, { role: "my-role", model: "opus", custom: true });

    expect(instances.adopt(workbench, terminalNamed("Workbench-my-role-0a1b2c3d"))).toBe(true);
    expect(instances.find(workbench.id, "0a1b2c3d")?.role).toBe("my-role");
  });

  it.each([
    ["no 8-hex suffix", "Workbench-dev"],
    ["a suffix that is not hex", "Workbench-dev-0a1b2c3z"],
    ["a role the Workbench does not have", "Workbench-ghost-0a1b2c3d"],
    ["another initiative's prefix", "Auth-dev-0a1b2c3d"],
  ])("refuses a terminal with %s", (_, name) => {
    const { instances, workbench } = setup();
    expect(instances.adopt(workbench, terminalNamed(name))).toBe(false);
    expect(instances.all()).toEqual([]);
  });

  it("refuses a terminal it already tracks", () => {
    const { instances, workbench } = setup();
    const terminal = terminalNamed("Workbench-dev-0a1b2c3d");
    instances.adopt(workbench, terminal);

    expect(instances.adopt(workbench, terminal)).toBe(false);
    expect(instances.all()).toHaveLength(1);
  });

  it("refuses a terminal whose key is already running", () => {
    const { instances, workbench, open } = setup();
    open(workbench, "agent:dev:0a1b2c3d");

    expect(instances.adopt(workbench, terminalNamed("Workbench-dev-0a1b2c3d"))).toBe(false);
    expect(instances.all()).toEqual([]);
  });
});

describe("list and find", () => {
  it("filter by initiative and role", async () => {
    const { store, instances, workbench, open } = setup();
    const other = await store.add("Other", "/repos/app", "main", false);
    const dev = workbench.agents.find((a) => a.role === "dev")!;
    const qa = workbench.agents.find((a) => a.role === "qa")!;
    const added = [newInstance(workbench, dev), newInstance(workbench, qa), newInstance(other, dev)];
    for (const instance of added) {
      instances.add(instance);
      open(store.find(instance.initiativeId)!, instance.key);
    }

    expect(instances.list(workbench.id, "dev")).toEqual([added[0]]);
    expect(instances.list(workbench.id, "qa")).toEqual([added[1]]);
    expect(instances.find(workbench.id, added[2].id)).toBeUndefined();
    expect(instances.find(other.id, added[2].id)).toEqual(added[2]);
  });
});
