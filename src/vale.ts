import { spawn } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, dirname, isAbsolute, join } from "node:path";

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
export class ValeError extends Error {
  problem?: Problem;
  constructor(message: string, problem?: Problem) {
    super(message);
    this.problem = problem;
  }
}

interface Program {
  path: string;
  version: string;
}

/** The first version whose download command works with today's rule sets. */
const OLDEST = 3;

export const INSTALL =
  process.platform === "win32"
    ? "winget install -e --id errata-ai.Vale"
    : process.platform === "darwin"
      ? "brew install vale"
      : "sudo snap install vale";

export class Vale {
  private chosen: () => string;
  /** The program in use, once a good one has been found. */
  private found: Program | null = null;
  private foundFor = "";

  /** `chosen` gives the path from the settings, or "" to look for Vale. */
  constructor(chosen: () => string) {
    this.chosen = chosen;
  }

  /** Checks a text. Stops early, with null, when the signal fires. */
  async lint(config: string, text: string, signal?: AbortSignal): Promise<{ alerts: ValeAlert[]; warnings: string[] } | null> {
    const { code, out, err } = await this.run(config, ["--ext", ".md", "--output", "JSON"], text, signal);
    if (signal?.aborted) return null;
    // 0: nothing found. 1: found something. 2: Vale itself has a problem.
    if (code !== 0 && code !== 1) throw new ValeError(plain(out || err), problemIn(out || err));
    try {
      const alerts = Object.values(JSON.parse(out || "{}") as Record<string, ValeAlert[]>).flat();
      const warnings = plain(err).split("\n").flatMap((l) => /^W\d+ (.+)$/.exec(l.trim())?.[1] ?? []);
      return { alerts, warnings };
    } catch {
      throw new ValeError("Vale sent an answer that could not be read. Try updating Vale.");
    }
  }

  /** Lets Vale download the packages that a config names. */
  async sync(config: string): Promise<void> {
    const { code, out, err } = await this.run(config, ["sync"], "");
    if (code !== 0) throw new ValeError(plain(err || out));
  }

  /** The version in use, if one has been found. */
  get version(): string | undefined {
    return this.found?.version;
  }

  /** Looks again, so that an updated Vale is noticed without a restart. */
  lookAgain(): void {
    this.found = null;
  }

  /** Which Vale is used, for the Test button. */
  async which(): Promise<Program> {
    this.lookAgain();
    return this.locate();
  }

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
}

/** Where Vale says that a problem is. */
export interface Problem {
  text: string;
  path: string;
  line: number;
}

function problemIn(output: string): Problem | undefined {
  try {
    const e = JSON.parse(output) as { Text?: string; Path?: string; Line?: number };
    return e.Text ? { text: e.Text, path: e.Path ?? "", line: e.Line ?? 0 } : undefined;
  } catch {
    return undefined;
  }
}

/** Vale's output as a person would read it, without colours or JSON. */
function plain(output: string): string {
  const text = problemIn(output)?.text ?? output.replace(/\u001b\[[0-9;]*m/g, "").replace(/[^\n]*[█▓░][^\n]*/g, "").trim();
  return text.slice(0, 600) || "Vale stopped without saying why.";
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
