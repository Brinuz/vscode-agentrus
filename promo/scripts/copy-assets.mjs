// Copies the built sidebar webview into public/ so the video renders the real
// UI. Run `npm run build` at the repo root first.
import { copyFileSync, existsSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const dist = join(here, "..", "..", "dist");
const out = join(here, "..", "public", "dist");
const files = ["webview.js", "webview.css", "codicon.css", "codicon.ttf"];

mkdirSync(out, { recursive: true });
for (const file of files) {
  const from = join(dist, file);
  if (!existsSync(from)) {
    console.error(`Missing ${from}. Run \`npm run build\` at the repo root first.`);
    process.exit(1);
  }
  copyFileSync(from, join(out, file));
}
copyFileSync(join(here, "..", "..", "resources", "agentrus.svg"), join(here, "..", "public", "agentrus.svg"));
console.log(`Copied ${files.length} webview files and the icon into public/.`);
