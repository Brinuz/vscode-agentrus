import { afterEach, expect, it, vi } from "vitest";
import { Initiative } from "../src/model";
import { Terminals } from "../src/terminals";
import { window } from "./vscode";

afterEach(() => vi.restoreAllMocks());

it("opens a terminal with the environment it was given", () => {
  const create = vi.spyOn(window, "createTerminal");
  const initiative = { id: "i1", worktreePath: "/repo" } as Initiative;
  new Terminals().open(initiative, { key: "dev", name: "dev", icon: "x", env: { A: "1" } });
  expect(create.mock.calls[0][0]).toMatchObject({ name: "dev", env: { A: "1" } });
});
