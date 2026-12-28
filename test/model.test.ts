import { describe, expect, it } from "vitest";
import { cliOf } from "../src/model";

describe("cliOf", () => {
  it.each(["astra", "sol", "gpt-6-luna"])("runs %s in Codex", (model) => {
    expect(cliOf(model)).toBe("codex");
  });

  it.each(["fable", "opus", "sonnet", "haiku", "claude-opus-5-6", "something-else"])(
    "runs %s in Claude",
    (model) => {
      expect(cliOf(model)).toBe("claude");
    },
  );
});
