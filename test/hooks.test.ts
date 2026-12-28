import { exec } from "node:child_process";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  ensureHookSettings,
  readStatus,
  removeHookFiles,
  settingsPath,
  statusPath,
} from "../src/hooks";
import { Initiative } from "../src/model";
import { fakeContext, tempDir } from "./helpers";

const initiative = { id: "init-1" } as Initiative;
const agent = { role: "My Role", model: "opus" };

describe("hook file paths", () => {
  it("names a regular agent's files by initiative id and role slug", () => {
    const { context, storage } = fakeContext();
    expect(settingsPath(context, initiative, agent)).toBe(join(storage, "hooks", "init-1-my-role.json"));
    expect(statusPath(context, initiative, agent)).toBe(join(storage, "status", "init-1-my-role.status"));
  });

  it("adds the instance id for a Workbench session, so two sessions of one role never share a file", () => {
    const { context, storage } = fakeContext();
    expect(settingsPath(context, initiative, agent, "0a1b2c3d")).toBe(
      join(storage, "hooks", "init-1-my-role-0a1b2c3d.json"),
    );
    expect(statusPath(context, initiative, agent, "0a1b2c3d")).toBe(
      join(storage, "status", "init-1-my-role-0a1b2c3d.status"),
    );
    expect(statusPath(context, initiative, agent, "0a1b2c3d")).not.toBe(
      statusPath(context, initiative, agent, "99887766"),
    );
  });
});

describe("ensureHookSettings", () => {
  it("wires all seven events to this session's status file, SessionEnd removing it", async () => {
    const { context } = fakeContext();
    const path = await ensureHookSettings(context, initiative, agent, "0a1b2c3d");
    const status = statusPath(context, initiative, agent, "0a1b2c3d");
    const { hooks } = JSON.parse(readFileSync(path, "utf8")) as {
      hooks: Record<string, { hooks: { command: string }[] }[]>;
    };
    const command = (event: string) => hooks[event][0].hooks[0].command;

    expect(Object.keys(hooks)).toEqual([
      "UserPromptSubmit",
      "PreToolUse",
      "PostToolUse",
      "PostToolUseFailure",
      "Notification",
      "Stop",
      "SessionEnd",
    ]);
    for (const event of Object.keys(hooks).filter((e) => e !== "SessionEnd")) {
      expect(command(event)).toBe(
        `{ printf '${event}\\n'; cat; } > '${status}'.$$.tmp && mv '${status}'.$$.tmp '${status}'`,
      );
    }
    expect(command("SessionEnd")).toBe(`rm -f '${status}'`);
  });

  it("survives hooks running at the same time, as they do when Claude runs tools in parallel", async () => {
    const { context, storage } = fakeContext();
    const path = await ensureHookSettings(context, initiative, agent);
    const { hooks } = JSON.parse(readFileSync(path, "utf8"));
    const command = hooks.PreToolUse[0].hooks[0].command as string;
    const fire = () =>
      new Promise<unknown>((resolve) => {
        exec(command, (error) => resolve(error)).stdin!.end('{"a":1}');
      });
    expect(await Promise.all(Array.from({ length: 20 }, fire))).toEqual(Array(20).fill(null));
    expect(readFileSync(statusPath(context, initiative, agent), "utf8")).toBe('PreToolUse\n{"a":1}');
    expect(readdirSync(join(storage, "status"))).toEqual(["init-1-my-role.status"]);
  });

  it("clears temp files a killed hook left behind, keeping the status", async () => {
    const { context, storage } = fakeContext();
    await ensureHookSettings(context, initiative, agent);
    const status = statusPath(context, initiative, agent);
    writeFileSync(status, "Stop\n");
    writeFileSync(`${status}.123.tmp`, "Pre");
    await ensureHookSettings(context, initiative, agent);
    expect(readdirSync(join(storage, "status"))).toEqual(["init-1-my-role.status"]);
  });
});

describe("readStatus", () => {
  const write = (text: string) => {
    const path = join(tempDir(), "agent.status");
    writeFileSync(path, text);
    return path;
  };

  it("returns the event and the payload's message", async () => {
    expect(await readStatus(write('Notification\n{"message":"Claude needs your permission"}'))).toEqual({
      event: "Notification",
      message: "Claude needs your permission",
    });
  });

  it("returns the event when the payload is half written", async () => {
    expect(await readStatus(write('Stop\n{"session_id":"ab'))).toEqual({ event: "Stop", message: undefined });
  });

  it("returns undefined for an unknown first line", async () => {
    expect(await readStatus(write("Bogus\n{}"))).toBeUndefined();
  });

  it("returns undefined for a missing file", async () => {
    expect(await readStatus(join(tempDir(), "none.status"))).toBeUndefined();
  });
});

describe("removeHookFiles", () => {
  it("removes one session's two files and leaves a sibling session's", async () => {
    const { context } = fakeContext();
    for (const id of ["0a1b2c3d", "99887766"]) {
      await ensureHookSettings(context, initiative, agent, id);
      writeFileSync(statusPath(context, initiative, agent, id), "Stop\n");
    }

    await removeHookFiles(context, initiative, agent, "0a1b2c3d");

    expect(existsSync(settingsPath(context, initiative, agent, "0a1b2c3d"))).toBe(false);
    expect(existsSync(statusPath(context, initiative, agent, "0a1b2c3d"))).toBe(false);
    expect(existsSync(settingsPath(context, initiative, agent, "99887766"))).toBe(true);
    expect(existsSync(statusPath(context, initiative, agent, "99887766"))).toBe(true);
  });
});
