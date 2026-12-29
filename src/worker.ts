// Runs Vale's own browser build away from the page, so that typing stays smooth.
import "../vendor/wasm_exec.js";
import { type Files, fromTarGz } from "./archive.ts";
import type { Answer, Ask } from "./mobile.ts";

type Reply = { result?: string; error?: string } | undefined;
declare const Go: new () => { importObject: WebAssembly.Imports; run(i: WebAssembly.Instance): Promise<void> };
declare const ValeAddFile: (path: string, data: Uint8Array) => Reply;
declare const ValeResetFS: () => Reply;
declare const ValeLint: (text: string, format: string, ini: string) => Reply;

let log = "";
console.log = (...parts: unknown[]) => void (log += `${parts.join(" ")}\n`);

/** Vale says what is odd about a config only when it first reads it. */
let known = { ini: "", log: "" };
let ended = false;

async function start(archive: Uint8Array): Promise<void> {
  const go = new Go();
  const { instance } = await WebAssembly.instantiate(fromTarGz(archive, "vale-min.wasm") as BufferSource, go.importObject);
  void go.run(instance).then(() => (ended = true));
}

function load(files: Files): void {
  ValeResetFS();
  // Vale stops when its styles folder is missing, even if no style is in use.
  ValeAddFile("/styles/.keep", new Uint8Array());
  for (const [path, data] of Object.entries(files)) ValeAddFile(`/styles/${path}`, data);
  known = { ini: "", log: "" };
}

function lint(text: string, ini: string): Omit<Answer, "id"> {
  log = "";
  const reply = ValeLint(text, "md", ini);
  if (ini !== known.ini) known = { ini, log };
  return reply?.error ? { failed: reply.error } : { result: reply?.result, log: known.log };
}

addEventListener("message", async (e: MessageEvent<Ask>) => {
  const { id, ...ask } = e.data;
  const answer = (a: Omit<Answer, "id">) => (postMessage as (m: Answer) => void)({ id, ...a });
  try {
    if (ask.do === "start") await start(ask.archive);
    else if (ask.do === "load") load(ask.files);
    else {
      const found = lint(ask.text, ask.ini);
      // A crash inside Vale ends it. Whoever asked has to start it again.
      return answer(ended || (!found.result && !found.failed) ? { crashed: log.trim() || "Vale stopped without saying why." } : found);
    }
    answer({});
  } catch (error) {
    answer({ crashed: String((error as Error)?.message ?? error) });
  }
});
