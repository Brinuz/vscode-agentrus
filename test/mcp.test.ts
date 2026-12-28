import { existsSync, readFileSync, statSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { AgentStart, WorkbenchMcp, WorkbenchTools } from "../src/mcp";
import { InitiativeSpec } from "../src/model";
import { tempDir } from "./helpers";

let mcp: WorkbenchMcp;
let url: string;
let auth: string;
let created: InitiativeSpec[];
let started: { initiative: string; agents: AgentStart[] }[];

const tools: WorkbenchTools = {
  start: async (initiative, agents) => {
    started.push({ initiative, agents });
    if (initiative === "Workbench") {
      throw new Error("Agents of the Workbench cannot be started through MCP.");
    }
    return agents.map(({ role }) =>
      role === "ghost"
        ? { role, status: "error", error: 'No agent "ghost" in "x".' }
        : { role, status: "created" },
    );
  },
  list: () => [{ name: "Workbench", worktreePath: "/repo", managed: false, base: true, docsDir: "/docs" }],
  create: async (spec) => {
    created.push(spec);
    if (spec.name === "clash") {
      throw new Error('"clash" already uses the docs folder "clash"');
    }
    return { name: spec.name, worktreePath: "/wt", managed: true, base: false, docsDir: "/d", warnings: [] };
  },
};

beforeEach(async () => {
  created = [];
  started = [];
  mcp = await WorkbenchMcp.start(tools, tempDir());
  const config = JSON.parse(readFileSync(mcp.configPath, "utf8"));
  ({ url } = config.mcpServers.agentrus);
  auth = config.mcpServers.agentrus.headers.Authorization;
});

afterEach(() => mcp.dispose());

function post(target: string, authorization: string | undefined, method: string, params?: unknown) {
  return fetch(target, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      ...(authorization ? { authorization } : {}),
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
}

/** The JSON-RPC message, whether it came back as JSON or as one SSE event. */
async function rpc(method: string, params?: unknown) {
  const res = await post(url, auth, method, params);
  expect(res.status).toBe(200);
  const body = await res.text();
  const data = body.trimStart().startsWith("{")
    ? body
    : body
        .split("\n")
        .find((line) => line.startsWith("data: "))!
        .slice("data: ".length);
  return JSON.parse(data);
}

const call = (name: string, args: unknown) => rpc("tools/call", { name, arguments: args });

describe("MCP server", () => {
  it("answers 401 without a token and with a wrong one", async () => {
    expect((await post(url, undefined, "tools/list")).status).toBe(401);
    expect((await post(url, "Bearer nope", "tools/list")).status).toBe(401);
  });

  it("answers 404 on another path", async () => {
    expect((await post(url.replace("/mcp", "/x"), auth, "tools/list")).status).toBe(404);
  });

  it("initializes", async () => {
    const reply = await rpc("initialize", {
      protocolVersion: "2025-03-26",
      capabilities: {},
      clientInfo: { name: "test", version: "0" },
    });
    expect(reply.result.serverInfo.name).toBe("agentrus");
  });

  it("lists exactly the three tools", async () => {
    const reply = await rpc("tools/list");
    expect(reply.result.tools.map((t: { name: string }) => t.name).sort()).toEqual([
      "create_initiative",
      "list_initiatives",
      "start_agents",
    ]);
  });

  it("passes start_agents' arguments through and returns the per-agent results", async () => {
    const reply = await call("start_agents", {
      initiative: "x",
      agents: [{ role: "architect", input: "hello" }, { role: "ghost" }],
    });
    expect(reply.result.isError).toBeUndefined();
    expect(JSON.parse(reply.result.content[0].text)).toEqual([
      { role: "architect", status: "created" },
      { role: "ghost", status: "error", error: 'No agent "ghost" in "x".' },
    ]);
    expect(started).toEqual([
      { initiative: "x", agents: [{ role: "architect", input: "hello" }, { role: "ghost" }] },
    ]);
  });

  it("returns a whole-call start_agents error as isError", async () => {
    const reply = await call("start_agents", { initiative: "Workbench", agents: [{ role: "dev" }] });
    expect(reply.result).toEqual({
      isError: true,
      content: [{ type: "text", text: "Agents of the Workbench cannot be started through MCP." }],
    });
  });

  it("rejects start_agents with no agents without calling the tool", async () => {
    const reply = await call("start_agents", { initiative: "x", agents: [] });
    expect(reply.error ?? reply.result?.isError).toBeTruthy();
    expect(started).toEqual([]);
  });

  it("returns list_initiatives as JSON text", async () => {
    const reply = await call("list_initiatives", {});
    expect(JSON.parse(reply.result.content[0].text)).toEqual(tools.list());
  });

  it("passes create_initiative's arguments through and returns the result", async () => {
    const reply = await call("create_initiative", { name: "x", where: "repo" });
    expect(reply.result.isError).toBeUndefined();
    expect(JSON.parse(reply.result.content[0].text)).toMatchObject({ name: "x", worktreePath: "/wt" });
    expect(created).toEqual([{ name: "x", where: "repo" }]);
  });

  it("returns a thrown error as isError with the same text", async () => {
    const reply = await call("create_initiative", { name: "clash", where: "repo" });
    expect(reply.result).toEqual({
      isError: true,
      content: [{ type: "text", text: '"clash" already uses the docs folder "clash"' }],
    });
  });

  it("rejects an invalid where without calling the tool", async () => {
    const reply = await call("create_initiative", { name: "x", where: "nope" });
    expect(reply.error ?? reply.result?.isError).toBeTruthy();
    expect(created).toEqual([]);
  });

  it("writes a private config naming its port and token, and removes it on dispose", () => {
    const config = JSON.parse(readFileSync(mcp.configPath, "utf8"));
    const port = new URL(url).port;
    expect(mcp.configPath.endsWith(`agentrus-${port}.json`)).toBe(true);
    expect(config.mcpServers.agentrus).toMatchObject({
      type: "http",
      url: `http://127.0.0.1:${port}/mcp`,
      headers: { Authorization: expect.stringMatching(/^Bearer [0-9a-f-]{36}$/) },
    });
    expect(mcp.url).toBe(config.mcpServers.agentrus.url);
    expect(`Bearer ${mcp.token}`).toBe(config.mcpServers.agentrus.headers.Authorization);
    expect(statSync(mcp.configPath).mode & 0o777).toBe(0o600);

    mcp.dispose();
    expect(existsSync(mcp.configPath)).toBe(false);
  });
});
