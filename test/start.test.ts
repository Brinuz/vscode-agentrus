import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { Agent, Initiative } from "../src/model";
import { StartDeps, startAgents } from "../src/start";
import { tempDir } from "./helpers";

const initiative = (name: string, extra: Partial<Initiative> = {}) =>
  ({
    name,
    agents: [
      { role: "architect", model: "opus", skill: "architect" },
      { role: "generic", model: "opus" },
    ],
    ...extra,
  }) as Initiative;

function setup(overrides: Partial<StartDeps> = {}) {
  const statusDir = tempDir();
  const deps = {
    initiatives: [initiative("Auth"), initiative("Workbench", { base: true })],
    isTerminalOpen: vi.fn((_: Initiative, __: Agent) => false),
    statusPath: (_: Initiative, agent: Agent) => join(statusDir, `${agent.role}.status`),
    writeBrief: vi.fn(async (_: Initiative, role: string) => `/docs/BRIEF-${role}.md`),
    launch: vi.fn(async (): Promise<"created" | "resumed" | undefined> => "created"),
    ...overrides,
  };
  return deps;
}

describe("startAgents", () => {
  it("throws for an unknown initiative", async () => {
    await expect(startAgents(setup(), "Nope", [{ role: "architect" }])).rejects.toThrow(
      'No initiative named "Nope".',
    );
  });

  it("throws for the Workbench", async () => {
    const deps = setup();
    await expect(startAgents(deps, "Workbench", [{ role: "architect" }])).rejects.toThrow(
      "The Workbench's agents cannot be started through MCP.",
    );
    expect(deps.launch).not.toHaveBeenCalled();
  });

  it("errors an unknown role for that entry only and still launches the others", async () => {
    const deps = setup();
    expect(await startAgents(deps, "Auth", [{ role: "ghost" }, { role: "generic" }])).toEqual([
      { role: "ghost", status: "error", error: '"Auth" has no agent "ghost".' },
      { role: "generic", status: "created" },
    ]);
    expect(deps.launch).toHaveBeenCalledTimes(1);
  });

  it("refuses an agent whose terminal is open in this window, before writing its brief", async () => {
    const deps = setup({ isTerminalOpen: vi.fn(() => true) });
    expect(await startAgents(deps, "Auth", [{ role: "architect", input: "hello" }])).toEqual([
      { role: "architect", status: "error", error: '"architect" is already running; its input was not delivered.' },
    ]);
    expect(deps.writeBrief).not.toHaveBeenCalled();
    expect(deps.launch).not.toHaveBeenCalled();
  });

  it("refuses an agent with a status file, e.g. running in another window, before writing its brief", async () => {
    const deps = setup();
    writeFileSync(deps.statusPath(deps.initiatives[0], deps.initiatives[0].agents[0]), "Stop\n{}");
    expect(await startAgents(deps, "Auth", [{ role: "architect", input: "hello" }])).toEqual([
      { role: "architect", status: "error", error: '"architect" is already running; its input was not delivered.' },
    ]);
    expect(deps.writeBrief).not.toHaveBeenCalled();
    expect(deps.launch).not.toHaveBeenCalled();
  });

  it("launches a Codex agent whose status file was left behind, but not one whose terminal is open", async () => {
    const codex = { role: "dev", model: "sol" };
    const isTerminalOpen = vi.fn(() => false);
    const deps = setup({ initiatives: [initiative("Auth", { agents: [codex] })], isTerminalOpen });
    writeFileSync(deps.statusPath(deps.initiatives[0], codex), "Stop\n{}");
    expect(await startAgents(deps, "Auth", [{ role: "dev" }])).toEqual([{ role: "dev", status: "created" }]);

    isTerminalOpen.mockReturnValue(true);
    expect(await startAgents(deps, "Auth", [{ role: "dev" }])).toEqual([
      { role: "dev", status: "error", error: '"dev" is already running; its input was not delivered.' },
    ]);
    expect(deps.launch).toHaveBeenCalledTimes(1);
  });

  it("writes a brief only for a non-empty input and launches with its path", async () => {
    const deps = setup();
    const results = await startAgents(deps, "Auth", [
      { role: "architect", input: "hello" },
      { role: "generic", input: "" },
    ]);
    expect(results).toEqual([
      { role: "architect", status: "created", brief: "/docs/BRIEF-architect.md" },
      { role: "generic", status: "created" },
    ]);
    expect(deps.writeBrief).toHaveBeenCalledTimes(1);
    expect(deps.writeBrief).toHaveBeenCalledWith(deps.initiatives[0], "architect", "hello");
    expect(deps.launch).toHaveBeenCalledWith(deps.initiatives[0], deps.initiatives[0].agents[0], "/docs/BRIEF-architect.md");
    expect(deps.launch).toHaveBeenCalledWith(deps.initiatives[0], deps.initiatives[0].agents[1], undefined);
  });

  it("passes a resumed launch through", async () => {
    const deps = setup({ launch: vi.fn(async () => "resumed" as const) });
    expect(await startAgents(deps, "Auth", [{ role: "generic" }])).toEqual([
      { role: "generic", status: "resumed" },
    ]);
  });

  it("reports a launch that sent nothing as already running", async () => {
    const deps = setup({ launch: vi.fn(async () => undefined) });
    expect(await startAgents(deps, "Auth", [{ role: "generic" }])).toEqual([
      { role: "generic", status: "error", error: '"generic" is already running; its input was not delivered.' },
    ]);
  });

  it("reports an agent that failed to launch, e.g. on a missing Codex, and still launches the others", async () => {
    const codex = { role: "dev", model: "sol", skill: "dev" };
    const deps = setup({
      initiatives: [initiative("Auth", { agents: [codex, { role: "generic", model: "opus" }] })],
      launch: vi.fn(async (_: Initiative, agent: Agent) => {
        if (agent.role === "dev") {
          throw new Error("Codex could not list its models: codex: command not found");
        }
        return "created" as const;
      }),
    });
    expect(await startAgents(deps, "Auth", [{ role: "dev" }, { role: "generic" }])).toEqual([
      { role: "dev", status: "error", error: "Codex could not list its models: codex: command not found" },
      { role: "generic", status: "created" },
    ]);
  });

  it("launches a Codex agent with its brief like any other", async () => {
    const codex = { role: "dev", model: "sol", skill: "dev" };
    const deps = setup({ initiatives: [initiative("Auth", { agents: [codex] })] });
    expect(await startAgents(deps, "Auth", [{ role: "dev", input: "hello" }])).toEqual([
      { role: "dev", status: "created", brief: "/docs/BRIEF-dev.md" },
    ]);
  });
});
