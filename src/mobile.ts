// Phones and tablets cannot run programs, so Vale's browser build runs here
// inside Obsidian. It is the same Vale, and it reads the same styles.
import type { Files } from "./archive.ts";
import { type Bundle, getPackage } from "./packages.ts";
import type { PhoneDisk } from "./phone-disk.ts";
import { DOWNLOADS, VERSION } from "./release.ts";
import { type Config, type Findings, type Vale, ValeError, readAlerts, readFailure, readWarnings } from "./vale.ts";
import { get, getVale, readLibrary } from "./web.ts";

/** The finished code of worker.ts, which the build puts here. */
declare const WORKER: string;

export type Ask = { id: number } & ({ do: "start"; archive: Uint8Array } | { do: "load"; files: Files } | { do: "lint"; text: string; ini: string });
export interface Answer {
  id: number;
  result?: string;
  log?: string;
  /** Vale does not accept the config or a style. */
  failed?: string;
  /** Vale itself broke down. */
  crashed?: string;
}

/** Vale takes a lot of memory, so it is let go when it has nothing to do. */
const REST_MS = 5 * 60_000;
export class PhoneVale implements Vale {
  readonly installBytes = DOWNLOADS.mobile.bytes;
  version: string | undefined;
  private disk: PhoneDisk;
  private worker: Worker | null = null;
  /** Which state of the styles the worker has. */
  private loaded = -1;
  private asked = 0;
  private waiting = new Map<number, (a: Answer | null) => void>();
  private line: Promise<unknown> = Promise.resolve();
  private rest = 0;

  constructor(disk: PhoneDisk) {
    this.disk = disk;
  }

  async which(): Promise<{ version: string; where: string }> {
    if (!(await this.installed())) throw new ValeError("Vale is not on this device yet. The plugin can install it for you.", { install: true });
    this.version = VERSION;
    return { version: VERSION, where: "on this device" };
  }

  /** One text at a time, because a check cannot be stopped halfway. */
  lint(config: Config, text: string, signal?: AbortSignal): Promise<Findings | null> {
    const mine = this.line.then(() => (signal?.aborted ? null : this.read(config.ini, text)));
    this.line = mine.catch(() => {});
    return mine;
  }

  private async read(ini: string, text: string): Promise<Findings | null> {
    window.clearTimeout(this.rest);
    try {
      if (!this.worker) await this.wake();
      if (this.loaded !== this.disk.changes) {
        this.loaded = this.disk.changes;
        await this.ask({ do: "load", files: this.disk.all("styles") });
      }
      const a = await this.ask({ do: "lint", text, ini });
      if (!a) return null;
      if (a.failed) throw readFailure(a.failed);
      return { alerts: readAlerts(a.result ?? ""), warnings: readWarnings(a.log ?? "") };
    } finally {
      window.clearTimeout(this.rest);
      this.rest = window.setTimeout(() => this.stop(), REST_MS);
    }
  }

  private async wake(): Promise<void> {
    await this.which();
    const archive = await shelf<Uint8Array | undefined>("readonly", (s) => s.get(VERSION));
    if (!archive) throw new ValeError("Vale is no longer on this device. The plugin can install it again.", { install: true });
    const url = URL.createObjectURL(new Blob([WORKER], { type: "text/javascript" }));
    const worker = new Worker(url);
    URL.revokeObjectURL(url);
    worker.onmessage = (e: MessageEvent<Answer>) => this.waiting.get(e.data.id)?.(e.data);
    worker.onerror = (e) => {
      for (const [id, tell] of this.waiting) tell({ id, crashed: e.message || "It could not be started." });
    };
    this.worker = worker;
    this.loaded = -1;
    await this.ask({ do: "start", archive });
  }

  /** Gives null when Vale was stopped in the meantime. */
  private async ask(what: Ask extends infer A ? (A extends Ask ? Omit<A, "id"> : never) : never): Promise<Answer | null> {
    const id = ++this.asked;
    const answer = await new Promise<Answer | null>((resolve) => {
      this.waiting.set(id, resolve);
      if (this.worker) this.worker.postMessage({ id, ...what });
      else resolve(null);
    });
    this.waiting.delete(id);
    if (answer?.crashed) {
      this.stop();
      throw new ValeError(`Vale broke down on this device: ${answer.crashed.slice(0, 300)}`);
    }
    return answer;
  }

  stop(): void {
    window.clearTimeout(this.rest);
    this.worker?.terminate();
    this.worker = null;
    for (const tell of this.waiting.values()) tell(null);
  }

  async download(name: string, url?: string): Promise<Bundle> {
    const find = async (n: string) => (await readLibrary()).find((p) => p.name === n)?.url;
    const at = url ?? (await find(name));
    if (!at) throw new ValeError(`“${name}” is not in the library.`);
    return getPackage(name, at, get, find);
  }

  // Vale is kept in this device's own store and not in the vault, because the
  // vault may sync to computers that have no use for it.

  async install(): Promise<void> {
    const archive = await getVale("mobile");
    this.stop();
    await shelf("readwrite", (s) => s.clear());
    await shelf("readwrite", (s) => s.put(archive, VERSION));
  }

  async installed(): Promise<boolean> {
    return (await shelf("readonly", (s) => s.count(VERSION))) > 0;
  }

  async uninstall(): Promise<void> {
    this.stop();
    await shelf("readwrite", (s) => s.clear());
  }
}

/** Does one thing with the device's store. */
function shelf<T>(mode: IDBTransactionMode, run: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    const failed = (r: IDBRequest) => () => reject(new ValeError(`This device does not let the plugin store Vale: ${r.error?.message ?? "no reason given"}`));
    const opening = indexedDB.open("obsidian-writing-style", 1);
    opening.onupgradeneeded = () => void opening.result.createObjectStore("vale");
    opening.onerror = failed(opening);
    opening.onsuccess = () => {
      const db = opening.result;
      const asked = run(db.transaction("vale", mode).objectStore("vale"));
      asked.onsuccess = () => {
        resolve(asked.result);
        db.close();
      };
      asked.onerror = failed(asked);
    };
  });
}
