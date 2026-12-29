// Everything that needs Node. A phone has none, so nothing here may be loaded there.
import { spawn } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { delimiter, dirname, isAbsolute, join, sep } from "node:path";
import { type Files, fromTarGz, openZip } from "./archive.ts";
import type { Bundle } from "./packages.ts";
import { DOWNLOADS } from "./release.ts";
import { type Config, type Disk, type Findings, type Vale, ValeError, newer, readAlerts, readFailure, readWarnings } from "./vale.ts";

/** A program that syncs the vault can hold a file for a moment. */
const ERASE = { recursive: true, force: true, maxRetries: 8, retryDelay: 150 };

/** The first version whose download command works with today's rule sets. */
const OLDEST = 3;
const WINDOWS = process.platform === "win32";
const PROGRAM = WINDOWS ? "vale.exe" : "vale";

export class ComputerDisk implements Disk {
  private root: string;
  constructor(root: string) {
    this.root = root;
  }

  async open(): Promise<void> {
    // Vale stops when its styles folder is missing, even if no style is in use.
    mkdirSync(join(this.root, "styles", "config", "vocabularies"), { recursive: true });
  }

  async saved(): Promise<void> {}

  exists(path: string): boolean {
    return existsSync(join(this.root, path));
  }

  list(dir: string): { folders: string[]; files: string[] } {
    const folders: string[] = [];
    const files: string[] = [];
    try {
      for (const name of readdirSync(join(this.root, dir))) {
        if (name.startsWith(".")) continue;
        (statSync(join(this.root, dir, name)).isDirectory() ? folders : files).push(name);
      }
    } catch {
      /* there is no such folder */
    }
    return { folders, files };
  }

  read(path: string): string | null {
    return readText(join(this.root, path));
  }

  write(path: string, data: string | Uint8Array): void {
    const to = join(this.root, path);
    mkdirSync(dirname(to), { recursive: true });
    writeFileSync(to, data);
  }

  remove(path: string): void {
    rmSync(join(this.root, path), ERASE);
  }

  all(dir: string): Files {
    return readFolder(join(this.root, dir));
  }
}

/** Reads a file anywhere on the computer. */
export function readText(path: string): string | null {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return null;
  }
}

/** Shows a folder in Explorer, Finder or the like. */
export function openFolder(path: string): void {
  const { shell } = (window as unknown as { require(m: "electron"): { shell: { openPath(p: string): Promise<string> } } }).require("electron");
  void shell.openPath(path);
}

function readFolder(dir: string, into: Files = {}, before = ""): Files {
  for (const e of existsSync(dir) ? readdirSync(dir, { withFileTypes: true }) : []) {
    if (e.isDirectory()) readFolder(join(dir, e.name), into, `${before}${e.name}/`);
    else if (e.isFile()) into[before + e.name] = readFileSync(join(dir, e.name));
  }
  return into;
}

interface Program {
  path: string;
  version: string;
}

interface Result {
  code: number | null;
  out: string;
  err: string;
}

export class ComputerVale implements Vale {
  readonly installBytes: number;
  private chosen: () => string;
  private root: string;
  private get: (kind: string) => Promise<Uint8Array>;
  /** The program in use, once a good one has been found. */
  private found: Program | null = null;
  private foundFor = "";
  private running = new Set<() => void>();

  /**
   * `chosen` gives the path from the settings, or "" to look for Vale. `root`
   * is the plugin's data folder, and `get` downloads a Vale.
   */
  constructor(chosen: () => string, root: string, get: (kind: string) => Promise<Uint8Array>) {
    this.chosen = chosen;
    this.root = root;
    this.get = get;
    this.installBytes = DOWNLOADS[KIND]?.bytes ?? 0;
  }

  async lint(config: Config, text: string, signal?: AbortSignal): Promise<Findings | null> {
    const { code, out, err } = await this.run(config.path, ["--ext", ".md", "--output", "JSON"], text, signal);
    if (signal?.aborted) return null;
    // 0: nothing found. 1: found something. 2: Vale itself has a problem.
    if (code !== 0 && code !== 1) throw this.failure(out || err);
    return { alerts: readAlerts(out), warnings: readWarnings(err) };
  }

  /** Lets Vale download a package into a folder of its own, and reads what came. */
  async download(name: string, url?: string): Promise<Bundle> {
    // Not in the vault, where Dropbox and the like would start to sync it.
    const temp = mkdtempSync(join(tmpdir(), "writing-style-"));
    try {
      const config = join(temp, ".vale.ini");
      mkdirSync(join(temp, "styles"));
      writeFileSync(config, `StylesPath = styles\nPackages = ${url ?? name}\n\n[*]\nBasedOnStyles = Vale\n`);
      const { code, out, err } = await this.run(config, ["sync"], "");
      if (code !== 0) throw readFailure(err || out);
      const files = readFolder(join(temp, "styles"));
      const own = Object.keys(files).filter((p) => p.startsWith(".vale-config/"));
      const inis = own.filter((p) => /^\.vale-config\/[^/]+\.ini$/.test(p)).sort((a, b) => a.localeCompare(b, "en", { numeric: true }));
      const configs = inis.map((p) => new TextDecoder().decode(files[p]));
      for (const p of own) delete files[p];
      return { files, configs };
    } finally {
      rmSync(temp, ERASE);
    }
  }

  get version(): string | undefined {
    return this.found?.version;
  }

  async which(): Promise<{ version: string; where: string }> {
    // Looks again, so that an updated Vale is noticed without a restart.
    this.found = null;
    const { path, version } = await this.locate();
    return { version, where: `at ${path}` };
  }

  // Installing

  /**
   * Puts the official Vale into a folder that belongs to this computer and to
   * this plugin. That needs no administrator, and it changes nothing for other
   * programs. The folder is not in the vault, which may sync to other systems.
   */
  async install(): Promise<void> {
    if (!this.installBytes) throw new ValeError("Vale has no ready-made program for this kind of computer. You can build it yourself, and then set its path in the settings.");
    const data = await this.get(KIND);
    const program = WINDOWS ? openZip(data, (p) => p === PROGRAM)[PROGRAM] : fromTarGz(data, PROGRAM);
    if (!program) throw new ValeError("The download has no Vale in it.");
    const home = ownFolder();
    mkdirSync(home, { recursive: true });
    const fresh = join(home, `new-${PROGRAM}`);
    try {
      writeFileSync(fresh, program);
      chmodSync(fresh, 0o755);
      if (!(await this.versionOf(fresh))) throw new ValeError("Vale was downloaded, but it does not start on this computer. A virus scanner may be stopping it.");
      // Last, so that a Vale that works is never replaced by one that does not.
      this.stop();
      await patiently(() => renameSync(fresh, join(home, PROGRAM)));
    } finally {
      rmSync(fresh, ERASE);
    }
    this.found = null;
  }

  async installed(): Promise<boolean> {
    return existsSync(join(ownFolder(), PROGRAM));
  }

  async uninstall(): Promise<void> {
    this.stop();
    rmSync(ownFolder(), ERASE);
    this.found = null;
  }

  stop(): void {
    for (const stop of this.running) stop();
  }

  // Finding and running

  /**
   * Finds the newest Vale. An old one can come first on the path and hide a new
   * one, so all of them are asked for their version.
   */
  private async locate(): Promise<Program> {
    const chosen = this.chosen();
    if (this.found && this.foundFor === chosen) return this.found;
    const paths = chosen ? [chosen] : candidates();
    const all = (await Promise.all(paths.map((path) => this.versionOf(path)))).filter((p) => p !== null);
    if (!all.length) {
      if (chosen) throw new ValeError(`There is no working Vale at ${chosen}. Check the path in the settings, or clear it.`);
      throw new ValeError("Vale is not on this computer yet. The plugin can install it for you.", { install: true });
    }
    const best = all.reduce((a, b) => (newer(b.version, a.version) ? b : a));
    if (Number(best.version.split(".")[0]) < OLDEST) {
      const old = `The Vale at ${best.path} is version ${best.version}, which is too old.`;
      if (chosen) throw new ValeError(`${old} Update it, or clear its path in the settings.`);
      throw new ValeError(`${old} The plugin can install a new one beside it.`, { install: true });
    }
    this.foundFor = chosen;
    return (this.found = best);
  }

  private async versionOf(path: string): Promise<Program | null> {
    try {
      const { out } = await this.spawn(path, ["--version"], "");
      const version = /(\d+\.\d+(?:\.\d+)?)/.exec(out)?.[1];
      return version ? { path, version } : null;
    } catch {
      return null;
    }
  }

  private async run(config: string, args: string[], input: string, signal?: AbortSignal): Promise<Result> {
    const { path } = await this.locate();
    return this.spawn(path, ["--config", config, ...args], input, signal, dirname(config));
  }

  private spawn(program: string, args: string[], input: string, signal?: AbortSignal, cwd?: string): Promise<Result> {
    return new Promise((resolve, reject) => {
      // Without windowsHide, Windows flashes a console window at each check.
      const child = spawn(program, args, { env: environment(), windowsHide: true, cwd });
      let out = "";
      let err = "";
      // Lets Node join characters that arrive in two pieces.
      child.stdout.setEncoding("utf8").on("data", (d: string) => (out += d));
      child.stderr.setEncoding("utf8").on("data", (d: string) => (err += d));
      const stop = () => void child.kill();
      const done = () => {
        signal?.removeEventListener("abort", stop);
        this.running.delete(stop);
      };
      signal?.addEventListener("abort", stop, { once: true });
      this.running.add(stop);
      child.on("error", (e: NodeJS.ErrnoException) => {
        done();
        // It may have been moved or updated. Look again next time.
        this.found = null;
        reject(new ValeError(`Vale could not start: ${e.message}`));
      });
      child.on("close", (code) => {
        done();
        resolve({ code, out, err });
      });
      // Vale may stop before it has read everything.
      child.stdin.on("error", () => {});
      child.stdin.end(input);
    });
  }

  /** The paths of problems start at the data folder, as the rest of the plugin has them. */
  private failure(output: string): ValeError {
    const e = readFailure(output);
    const inside = this.root + sep;
    if (e.problem && samePath(e.problem.path.slice(0, inside.length), inside)) e.problem.path = e.problem.path.slice(inside.length).split(/[\\/]/).join("/");
    return e;
  }
}

/** Windows keeps a program from being replaced while it runs or is being scanned. */
async function patiently(run: () => void): Promise<void> {
  for (let left = 12; ; left--) {
    try {
      return run();
    } catch (e) {
      if (!left) throw e;
      await new Promise((done) => setTimeout(done, 250));
    }
  }
}

/** The name of this kind of computer in the list of downloads. */
const KIND = `${process.platform}-${process.arch}`;

/** Windows accepts either slash and either case. */
function samePath(a: string, b: string): boolean {
  const plain = (p: string) => (WINDOWS ? p.replace(/\//g, "\\").toLowerCase() : p);
  return plain(a) === plain(b);
}

/** Where `install` puts Vale. */
function ownFolder(env: NodeJS.ProcessEnv = process.env): string {
  const home = homedir();
  const base = WINDOWS ? env.LOCALAPPDATA || join(home, "AppData", "Local") : process.platform === "darwin" ? join(home, "Library", "Application Support") : env.XDG_DATA_HOME || join(home, ".local", "share");
  return join(base, "obsidian-writing-style");
}

/** Every Vale on the path, and in the places where installers put it. */
function candidates(): string[] {
  const env = environment();
  const path = env[Object.keys(env).find((k) => k.toUpperCase() === "PATH")!] ?? "";
  const dirs = [ownFolder(), ...path.split(delimiter).map((d) => d.replace(/^"(.*)"$/, "$1"))];
  if (WINDOWS && env.LOCALAPPDATA) {
    // winget adds this to the path, but a running Obsidian does not see that.
    const packages = join(env.LOCALAPPDATA, "Microsoft", "WinGet", "Packages");
    try {
      dirs.push(...readdirSync(packages).filter((d) => /^errata-ai\.vale_/i.test(d)).map((d) => join(packages, d)));
    } catch {
      /* no winget packages */
    }
  }
  const files = dirs.filter((d) => isAbsolute(d)).map((d) => join(d, PROGRAM));
  return [...new Set(files)].filter((f) => existsSync(f));
}

/** The environment, with the places where installers put Vale added to the path. */
export function environment(env: NodeJS.ProcessEnv = process.env, platform: string = process.platform): NodeJS.ProcessEnv {
  const windows = platform === "win32";
  const home = homedir();
  const extra = windows
    ? [
        join(env.LOCALAPPDATA ?? join(home, "AppData", "Local"), "Microsoft", "WinGet", "Links"),
        join(env.ProgramData ?? "C:\\ProgramData", "chocolatey", "bin"),
        join(home, "scoop", "shims")
      ]
    : ["/opt/homebrew/bin", "/usr/local/bin", "/home/linuxbrew/.linuxbrew/bin", "/snap/bin", join(home, ".local", "bin")];
  // Windows calls it "Path". A second key called "PATH" would shadow it.
  const key = Object.keys(env).find((k) => k.toUpperCase() === "PATH") ?? "PATH";
  return { ...env, [key]: [env[key], ...extra].filter(Boolean).join(windows ? ";" : ":") };
}
