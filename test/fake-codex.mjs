// Stands in for the codex CLI. Reads FAKE_CODEX_STATE and appends what it was asked to `<state>.log`.
import { appendFileSync, readFileSync } from "node:fs";
import { createInterface } from "node:readline";

const path = process.env.FAKE_CODEX_STATE;
const state = JSON.parse(readFileSync(path, "utf8"));
const log = (entry) => appendFileSync(`${path}.log`, `${JSON.stringify(entry)}\n`);
const args = process.argv.slice(2);

if (args[0] === "debug") {
  process.stdout.write(JSON.stringify({ models: state.models }));
} else if (args[0] === "delete") {
  log(args);
} else if (args[0] === "app-server") {
  if (state.crash) {
    process.stderr.write(state.crash);
    process.exit(1);
  }
  createInterface({ input: process.stdin }).on("line", (line) => {
    const { id, method, params } = JSON.parse(line);
    if (id === undefined) {
      return;
    }
    log([method, params]);
    const reply = (body) => process.stdout.write(`${JSON.stringify({ id, ...body })}\n`);
    if (state.fail === method) {
      reply({ error: { code: -1, message: `${method} refused` } });
    } else if (method === "thread/list") {
      const page = Number(params.cursor ?? 0);
      reply({
        result: {
          data: state.pages[page] ?? [],
          nextCursor: page + 1 < state.pages.length ? String(page + 1) : null,
        },
      });
    } else if (method === "thread/start") {
      process.stdout.write(`${JSON.stringify({ method: "thread/started", params: {} })}\n`);
      reply({ result: { thread: { id: "new-uuid" } } });
    } else {
      reply({ result: {} });
    }
  });
}
