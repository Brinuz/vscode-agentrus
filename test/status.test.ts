import { statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { hookActivity, transcriptActivity } from "../src/status";
import { tempDir } from "./helpers";

const NOW = Date.parse("2026-12-02T12:00:00Z");
const ago = (ms: number) => new Date(NOW - ms).toISOString();
const SECOND = 1000;
const MINUTE = 60 * SECOND;

function transcript(...records: object[]): string {
  const path = join(tempDir(), "session.jsonl");
  writeFileSync(path, records.map((r) => JSON.stringify(r)).join("\n") + "\n");
  return path;
}

const assistant = (stop_reason: string, timestamp?: string) => ({
  type: "assistant",
  ...(timestamp ? { timestamp } : {}),
  message: { stop_reason, content: [{ text: "..." }] },
});
const user = (text: string, timestamp: string) => ({
  type: "user",
  timestamp,
  message: { content: [{ text }] },
});

describe("transcriptActivity", () => {
  it("is undefined for a missing transcript", async () => {
    expect(await transcriptActivity(join(tempDir(), "none.jsonl"), NOW)).toBeUndefined();
  });

  it("is idle after an assistant turn that ended", async () => {
    expect(await transcriptActivity(transcript(assistant("end_turn", ago(5 * SECOND))), NOW)).toBe("idle");
  });

  it("is working while a tool runs", async () => {
    expect(await transcriptActivity(transcript(assistant("tool_use", ago(10 * MINUTE))), NOW)).toBe("working");
  });

  it("is idle when a tool call has been quiet for over 30 minutes", async () => {
    expect(await transcriptActivity(transcript(assistant("tool_use", ago(31 * MINUTE))), NOW)).toBe("idle");
  });

  it("is working right after a prompt", async () => {
    expect(await transcriptActivity(transcript(user("do it", ago(30 * SECOND))), NOW)).toBe("working");
  });

  it("is idle when a prompt went unanswered for over 2 minutes", async () => {
    expect(await transcriptActivity(transcript(user("do it", ago(3 * MINUTE))), NOW)).toBe("idle");
  });

  it("is idle after an interruption, however fresh", async () => {
    const file = transcript(assistant("tool_use", ago(20 * SECOND)), user("[Request interrupted by user]", ago(SECOND)));
    expect(await transcriptActivity(file, NOW)).toBe("idle");
  });

  it("reads past trailing metadata to the last message", async () => {
    const file = transcript(
      assistant("tool_use", ago(MINUTE)),
      { type: "summary", summary: "title" },
      { type: "system", content: "notice" },
    );
    expect(await transcriptActivity(file, NOW)).toBe("working");
  });

  it("is undefined when only metadata is present", async () => {
    expect(await transcriptActivity(transcript({ type: "summary", summary: "title" }), NOW)).toBeUndefined();
  });

  it("falls back to the file's mtime for a message with no timestamp", async () => {
    const file = transcript(assistant("tool_use"));
    const mtime = statSync(file).mtimeMs;
    expect(await transcriptActivity(file, mtime + 31 * MINUTE)).toBe("idle");
    expect(await transcriptActivity(file, mtime + MINUTE)).toBe("working");
  });

  it("takes a user record with plain-string content as a prompt", async () => {
    const file = transcript({ type: "user", timestamp: ago(SECOND), message: { content: "hello" } });
    expect(await transcriptActivity(file, NOW)).toBe("working");
  });
});

describe("hookActivity", () => {
  it.each([
    ["UserPromptSubmit", "working"],
    ["PreToolUse", "working"],
    ["PostToolUse", "working"],
    ["PermissionRequest", "needs-you"],
    ["Interrupt", "idle"],
    ["Stop", "idle"],
  ] as const)("reads Codex's %s as %s", (event, activity) => {
    expect(hookActivity({ event })).toBe(activity);
  });
});
