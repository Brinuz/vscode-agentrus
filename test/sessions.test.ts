import { describe, expect, it } from "vitest";
import { Agent, Initiative } from "../src/model";
import { launchCommand, sessionName } from "../src/sessions";

const agent = (extra: Partial<Agent> = {}): Agent => ({ role: "dev", model: "opus", ...extra });

describe("launchCommand", () => {
  it("creates a session with no skill", () => {
    expect(launchCommand("claude", "Auth-dev", agent(), false, "/docs/auth", "/hooks/a-dev.json")).toBe(
      "claude --name 'Auth-dev' --model opus --settings '/hooks/a-dev.json' --add-dir '/docs/auth'",
    );
  });

  it("creates a session with a skill, the prompt behind a --", () => {
    expect(
      launchCommand("claude", "Auth-dev", agent({ skill: "dev" }), false, "/docs/auth", "/hooks/a-dev.json"),
    ).toBe(
      "claude --name 'Auth-dev' --model opus --settings '/hooks/a-dev.json' --add-dir '/docs/auth' -- '/dev docs-dir: /docs/auth'",
    );
  });

  it("resumes with the same flags and no --name", () => {
    expect(
      launchCommand("claude", "Auth-dev", agent({ skill: "dev" }), true, "/docs/auth", "/hooks/a-dev.json"),
    ).toBe(
      "claude --resume 'Auth-dev' --model opus --settings '/hooks/a-dev.json' --add-dir '/docs/auth' -- '/dev docs-dir: /docs/auth'",
    );
  });

  it("puts --mcp-config between --settings and --add-dir", () => {
    expect(
      launchCommand(
        "claude",
        "Workbench-dev-0a1b2c3d",
        agent(),
        false,
        "/docs/wb",
        "/hooks/w-dev-0a1b2c3d.json",
        { mcpConfig: "/mcp/agentrus-5000.json" },
      ),
    ).toBe(
      "claude --name 'Workbench-dev-0a1b2c3d' --model opus --settings '/hooks/w-dev-0a1b2c3d.json' --mcp-config '/mcp/agentrus-5000.json' --add-dir '/docs/wb'",
    );
  });

  it("gives an agent launched without an MCP config no --mcp-config at all", () => {
    expect(launchCommand("claude", "Auth-dev", agent(), true, "/docs/auth", "/hooks/a-dev.json")).not.toContain(
      "--mcp-config",
    );
  });

  it("quotes paths with a space and with a single quote", () => {
    expect(
      launchCommand(
        "claude",
        "Bob's-dev",
        agent(),
        false,
        "/Application Support/docs",
        "/it's/hooks.json",
      ),
    ).toBe(
      "claude --name 'Bob'\\''s-dev' --model opus --settings '/it'\\''s/hooks.json' --add-dir '/Application Support/docs'",
    );
  });

  const withBrief = (extra: Partial<Agent>, resume: boolean) =>
    launchCommand(
      "claude",
      "Auth-dev",
      agent(extra),
      resume,
      "/docs/auth",
      "/hooks/a-dev.json",
      { briefPath: "/docs/auth/BRIEF-dev.md" },
    );

  it("points a skill's prompt at the brief", () => {
    expect(withBrief({ skill: "dev" }, false)).toBe(
      "claude --name 'Auth-dev' --model opus --settings '/hooks/a-dev.json' --add-dir '/docs/auth' -- '/dev docs-dir: /docs/auth brief: /docs/auth/BRIEF-dev.md'",
    );
  });

  it("tells an agent with no skill to read its brief", () => {
    expect(withBrief({}, false)).toBe(
      "claude --name 'Auth-dev' --model opus --settings '/hooks/a-dev.json' --add-dir '/docs/auth' -- 'Read your brief: /docs/auth/BRIEF-dev.md'",
    );
  });

  it("carries the brief on a resume", () => {
    expect(withBrief({ skill: "dev" }, true)).toBe(
      "claude --resume 'Auth-dev' --model opus --settings '/hooks/a-dev.json' --add-dir '/docs/auth' -- '/dev docs-dir: /docs/auth brief: /docs/auth/BRIEF-dev.md'",
    );
  });

  it("stays under the 1024-byte tty limit for a realistic launch with a brief", () => {
    const storage = "/Users/someone/Library/Application Support/Code/User/globalStorage/bmonteiro.agentrus";
    const docs = `${storage}/docs/allow-mcp-initiate-agents-and-a-long-initiative-name`;
    const command = launchCommand(
      "claude",
      "allow-mcp-initiate-agents-and-a-long-initiative-name-orchestrator",
      agent({ skill: "orchestrator" }),
      true,
      docs,
      `${storage}/hooks/3f9a2c71d4e8b6a05c1f7e9d2b4a6c80-orchestrator.json`,
      { briefPath: `${docs}/BRIEF-orchestrator.md` },
    );
    expect(Buffer.byteLength(command)).toBeLessThan(1024);
  });

  it("stays under the 1024-byte tty limit for a realistic Workbench launch", () => {
    const storage = "/Users/someone/Library/Application Support/Code/User/globalStorage/bmonteiro.agentrus";
    const id = "3f9a2c71d4e8b6a05c1f7e9d2b4a6c80";
    const command = launchCommand(
      "claude",
      "Workbench-dev-0a1b2c3d",
      agent({ skill: "dev" }),
      false,
      `${storage}/docs/workbench-vscode-agentrus-3f9a2c71`,
      `${storage}/hooks/${id}-dev-0a1b2c3d.json`,
      { mcpConfig: `${storage}/mcp/agentrus-54321.json` },
    );
    expect(Buffer.byteLength(command)).toBeLessThan(1024);
  });
});

describe("sessionName", () => {
  const initiative = { name: "Auth" } as Initiative;

  it("has no suffix at generation 1", () => {
    expect(sessionName(initiative, agent({ generation: 1 }))).toBe("Auth-dev");
  });

  it("ends with the generation past 1", () => {
    expect(sessionName(initiative, agent({ generation: 3 }))).toBe("Auth-dev-3");
  });
});
