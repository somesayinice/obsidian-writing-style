import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, dirname, isAbsolute, join, sep } from "node:path";

export type ValeSeverity = "suggestion" | "warning" | "error";

export interface ValeAlert {
  Action?: { Name: string; Params: string[] | null };
  Span: number[];
  Check: string;
  Link: string;
  Message: string;
  Severity: ValeSeverity;
  Match: string;
  Line: number;
}

/** A failure that the writer can do something about. */
export class ValeError extends Error {}

export interface ValeOptions {
  /** Path to the program. Empty means: find it. */
  program: string;
  /** The writer's own config file. Only ever read. Empty means: use ours. */
  ownConfig: string;
  /** Where our config and the downloaded rules live. */
  dataDir: string;
  packages: string[];
  minAlertLevel: ValeSeverity;
}

interface Program {
  path: string;
  version: string;
}

/** The first version whose download command works with today's rule sets. */
const OLDEST = 3;

/** These add settings, not rules. Vale stops if one is listed as a style. */
const NOT_STYLES = ["Hugo"];

const INSTALL =
  process.platform === "win32"
    ? "winget install -e --id errata-ai.Vale"
    : process.platform === "darwin"
      ? "brew install vale"
      : "sudo snap install vale";

export class Vale {
  private preparing: Promise<void> | null = null;
  private options: () => ValeOptions;
  private onDownload: () => void;
  /** The program in use, once a good one has been found. */
  private found: Program | null = null;
  private foundFor = "";

  constructor(options: () => ValeOptions, onDownload: () => void) {
    this.options = options;
    this.onDownload = onDownload;
  }

  get config(): string {
    const { ownConfig, dataDir } = this.options();
    return ownConfig || join(dataDir, ".vale.ini");
  }

  /** Checks a text. Stops early, with null, when the signal fires. */
  async lint(text: string, signal: AbortSignal): Promise<ValeAlert[] | null> {
    await this.prepare();
    if (signal.aborted) return null;
    const { code, out, err } = await this.run(["--ext", ".md", "--output", "JSON"], text, signal);
    if (signal.aborted) return null;
    // 0: nothing found. 1: found something. 2: Vale itself has a problem.
    if (code === 0 || code === 1) {
      try {
        return Object.values(JSON.parse(out || "{}") as Record<string, ValeAlert[]>).flat();
      } catch {
        throw new ValeError("Vale sent an answer that could not be read. Is it version 2 or later?");
      }
    }
    throw new ValeError(this.explain(out || err));
  }

  /** Which Vale is used, for the Test button. */
  async which(): Promise<Program> {
    this.found = null;
    return this.locate();
  }

  /**
   * Finds the newest Vale. An old one can come first on the path and hide a new
   * one, so all of them are asked for their version.
   */
  private async locate(): Promise<Program> {
    const chosen = this.options().program;
    if (this.found && this.foundFor === chosen) return this.found;
    const paths = chosen ? [chosen] : candidates();
    const all = (await Promise.all(paths.map((path) => this.versionOf(path)))).filter((p) => p !== null);
    if (!all.length) {
      throw new ValeError(
        chosen
          ? `There is no working Vale at ${chosen}. Check the path in the settings, or clear it.`
          : `Vale was not found. If it is installed, put its full path in the settings. If not, install it with:\n${INSTALL}`
      );
    }
    const best = all.reduce((a, b) => (newer(b.version, a.version) ? b : a));
    if (major(best.version) < OLDEST) throw new ValeError(`The Vale at ${best.path} is version ${best.version}. This plugin needs version ${OLDEST} or later. Get it with:\n${INSTALL}`);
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

  /** Writes our config and downloads the rules, when either has changed. */
  private prepare(): Promise<void> {
    this.preparing ??= this.sync().finally(() => (this.preparing = null));
    return this.preparing;
  }

  private async sync(): Promise<void> {
    const { ownConfig, dataDir, packages, minAlertLevel } = this.options();
    if (ownConfig) {
      if (!isAbsolute(ownConfig)) throw new ValeError(`“${ownConfig}” is not a full path. Give the whole path of your Vale config in the settings, or clear it.`);
      if (!existsSync(ownConfig)) throw new ValeError(`There is no Vale config at ${ownConfig}. Check the path in the settings.`);
      return;
    }
    const styles = packages.filter((p) => !NOT_STYLES.includes(p));
    if (!styles.length) throw new ValeError("No rules are turned on. Choose at least one set in the settings.");
    mkdirSync(join(dataDir, "styles"), { recursive: true });
    const ini = ["StylesPath = styles", `MinAlertLevel = ${minAlertLevel}`, `Packages = ${packages.join(", ")}`, "", "[*]", `BasedOnStyles = ${styles.join(", ")}`, ""].join("\n");
    if (read(this.config) !== ini) writeFileSync(this.config, ini);

    // The marker is written only after a download that worked, so a failed one
    // (no Vale yet, no internet) is tried again at the next check.
    const marker = join(dataDir, ".downloaded");
    const wanted = packages.join(",");
    if (read(marker) === wanted && styles.every((s) => existsSync(join(dataDir, "styles", s)))) return;
    // Complain about Vale itself before promising a download.
    await this.locate();
    this.onDownload();
    const { code, out, err } = await this.run(["sync"], "");
    if (code !== 0) throw new ValeError(`Vale could not download its rules. Check your internet connection, then try again.\n${this.explain(err || out)}`);
    writeFileSync(marker, wanted);
  }

  private async run(args: string[], input: string, signal?: AbortSignal): Promise<Result> {
    const { path } = await this.locate();
    return this.spawn(path, ["--config", this.config, ...args], input, signal, dirname(this.config));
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
      const stop = () => child.kill();
      signal?.addEventListener("abort", stop, { once: true });
      child.on("error", (e: NodeJS.ErrnoException) => {
        signal?.removeEventListener("abort", stop);
        // It may have been moved or updated. Look again next time.
        this.found = null;
        reject(new ValeError(`Vale could not start: ${e.message}`));
      });
      child.on("close", (code) => {
        signal?.removeEventListener("abort", stop);
        resolve({ code, out, err });
      });
      // Vale may stop before it has read everything.
      child.stdin.on("error", () => {});
      child.stdin.end(input);
    });
  }

  /** Puts Vale's own error into words that a writer can act on. */
  private explain(output: string): string {
    try {
      const e = JSON.parse(output) as { Text?: string; Path?: string; Line?: number };
      // A downloaded rule that Vale cannot read was written for a newer Vale.
      const styles = join(this.options().dataDir, "styles") + sep;
      if (e.Path?.startsWith(styles) && this.found) {
        const set = e.Path.slice(styles.length).split(sep)[0];
        // So that an updated Vale is noticed without a restart.
        const { version } = this.found;
        this.found = null;
        return `The rules in “${set}” need a newer Vale than yours (${version}). Update Vale, or turn off “${set}” in the settings. To update:\n${INSTALL}`;
      }
      if (e.Text) return `Vale: ${e.Text}${e.Path ? ` (${e.Path}, line ${e.Line})` : ""}`;
    } catch {
      /* plain text */
    }
    const plain = output.replace(/\u001b\[[0-9;]*m/g, "").trim();
    return plain ? `Vale: ${plain.slice(0, 400)}` : "Vale stopped without saying why.";
  }
}

interface Result {
  code: number | null;
  out: string;
  err: string;
}

const major = (version: string) => Number(version.split(".")[0]);

export function newer(a: string, b: string): boolean {
  const [x, y] = [a, b].map((v) => v.split(".").map(Number));
  for (let i = 0; i < 3; i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) > (y[i] ?? 0);
  return false;
}

/** Every Vale on the path, and in the places where installers put it. */
function candidates(): string[] {
  const windows = process.platform === "win32";
  const env = environment();
  const path = env[Object.keys(env).find((k) => k.toUpperCase() === "PATH")!] ?? "";
  const dirs = path.split(delimiter).map((d) => d.replace(/^"(.*)"$/, "$1"));
  if (windows && env.LOCALAPPDATA) {
    // winget adds this to the path, but a running Obsidian does not see that.
    const packages = join(env.LOCALAPPDATA, "Microsoft", "WinGet", "Packages");
    try {
      dirs.push(...readdirSync(packages).filter((d) => /^errata-ai\.vale_/i.test(d)).map((d) => join(packages, d)));
    } catch {
      /* no winget packages */
    }
  }
  const files = dirs.filter((d) => isAbsolute(d)).map((d) => join(d, windows ? "vale.exe" : "vale"));
  return [...new Set(files)].filter((f) => existsSync(f));
}

/** The environment, with the places where installers put Vale added to the path. */
export function environment(env: NodeJS.ProcessEnv = process.env, platform: string = process.platform): NodeJS.ProcessEnv {
  const home = homedir();
  const extra =
    platform === "win32"
      ? [
          join(env.LOCALAPPDATA ?? join(home, "AppData", "Local"), "Microsoft", "WinGet", "Links"),
          join(env.ProgramData ?? "C:\\ProgramData", "chocolatey", "bin"),
          join(home, "scoop", "shims")
        ]
      : ["/opt/homebrew/bin", "/usr/local/bin", "/home/linuxbrew/.linuxbrew/bin", "/snap/bin", join(home, ".local", "bin")];
  // Windows calls it "Path". A second key called "PATH" would shadow it.
  const key = Object.keys(env).find((k) => k.toUpperCase() === "PATH") ?? "PATH";
  const separator = platform === "win32" ? ";" : platform === process.platform ? delimiter : ":";
  return { ...env, [key]: [env[key], ...extra].filter(Boolean).join(separator) };
}

function read(path: string): string | null {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return null;
  }
}
