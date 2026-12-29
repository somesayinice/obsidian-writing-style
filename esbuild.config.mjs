import { readFileSync } from "node:fs";
import { build } from "esbuild";

const shared = { bundle: true, minify: true, target: "es2022", legalComments: "none" };

// Vale's browser build runs in a worker. Its code travels inside main.js,
// because Obsidian installs no other files.
const worker = await build({ ...shared, entryPoints: ["src/worker.ts"], format: "iife", write: false });

await build({
  ...shared,
  entryPoints: ["src/index.ts"],
  format: "cjs",
  // Not "node", because phones have none. Only src/desktop.ts asks for these.
  platform: "browser",
  external: ["obsidian", "electron", "@codemirror/*", "@lezer/*", "node:*"],
  define: { WORKER: JSON.stringify(worker.outputFiles[0].text) },
  banner: { js: `/*\n${readFileSync("NOTICE.txt", "utf8").trim()}\n*/` },
  outfile: "main.js"
});
