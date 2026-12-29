import type { Files } from "./archive.ts";
import type { Bundle } from "./packages.ts";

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

/** Where Vale says that a problem is. */
export interface Problem {
  text: string;
  /** From the plugin's data folder on, with "/" between the parts. Or a full path, outside it. */
  path: string;
  line: number;
}

/** A failure that the writer can do something about. */
export class ValeError extends Error {
  problem?: Problem;
  /** True when installing Vale would solve it. */
  install = false;
  constructor(message: string, more: { problem?: Problem; install?: boolean } = {}) {
    super(message);
    Object.assign(this, more);
  }
}

export interface Config {
  /** The file, for a Vale that reads it from disk. */
  path: string;
  /** What is in the file, for a Vale that cannot. */
  ini: string;
}

export interface Findings {
  alerts: ValeAlert[];
  warnings: string[];
}

/** Vale, as a program on a computer or inside Obsidian on a phone. */
export interface Vale {
  /** The version in use, once a good one has been found. */
  readonly version: string | undefined;
  /** How much `install` downloads. Nothing, when there is no Vale for this device. */
  readonly installBytes: number;
  /** Finds Vale. Fails with a ValeError when there is none that works. */
  which(): Promise<{ version: string; where: string }>;
  /** Checks a text. Gives null when the signal fires first. */
  lint(config: Config, text: string, signal?: AbortSignal): Promise<Findings | null>;
  /** Downloads a package, with everything that it needs. */
  download(name: string, url?: string): Promise<Bundle>;
  install(): Promise<void>;
  /** True when `install` was used, and `uninstall` has something to take away. */
  installed(): Promise<boolean>;
  uninstall(): Promise<void>;
  /** Ends whatever is running. */
  stop(): void;
}

/**
 * The plugin's data folder. Paths start there, with "/" between the parts.
 * Reading is instant, so that the settings can be drawn in one go.
 */
export interface Disk {
  open(): Promise<void>;
  exists(path: string): boolean;
  /** The names right inside a folder, without hidden ones. */
  list(dir: string): { folders: string[]; files: string[] };
  read(path: string): string | null;
  write(path: string, data: string | Uint8Array): void;
  remove(path: string): void;
  /** Everything under a folder. */
  all(dir: string): Files;
  /** Waits until everything is really saved. */
  saved(): Promise<void>;
}

/** Reads the JSON that Vale gives for a text. */
export function readAlerts(json: string): ValeAlert[] {
  try {
    return Object.values(JSON.parse(json || "{}") as Record<string, ValeAlert[]>).flat();
  } catch {
    throw new ValeError("Vale sent an answer that could not be read. Try updating Vale.");
  }
}

/** Vale's warnings, out of everything that it logs. */
export const readWarnings = (log: string): string[] => log.split("\n").flatMap((l) => /^W\d+ (.+)$/.exec(l.trim())?.[1] ?? []);

/** Works out what went wrong, from JSON or from the report that Vale prints. */
export function readFailure(output: string): ValeError {
  try {
    const e = JSON.parse(output) as { Text?: string; Path?: string; Line?: number };
    if (e.Text) return failure({ text: e.Text, path: e.Path ?? "", line: e.Line ?? 0 });
  } catch {
    /* not JSON */
  }
  const text = output.replace(/\u001b\[[0-9;]*m/g, "").replace(/[^\n]*[█▓░][^\n]*/g, "").trim();
  // E201 Invalid value [styles/Mine/Rule.yml:5:6]: … the lines around it … the reason.
  const report = /^E\d+ .*?\[(.*?)(?::(\d+):\d+)?\].*?\n([^]*?)\s*(?:Execution stopped with code \d+\.)?$/.exec(text);
  const reason = report?.[3].trim().split(/\n\s*\n/).pop()?.trim();
  if (report && reason) return failure({ text: reason, path: report[2] ? report[1] : "", line: Number(report[2] ?? 0) });
  return new ValeError(text.slice(0, 600) || "Vale stopped without saying why.");
}

const failure = (problem: Problem) => new ValeError(problem.text.slice(0, 600), { problem });

export function newer(a: string, b: string): boolean {
  const [x, y] = [a, b].map((v) => v.split(".").map(Number));
  for (let i = 0; i < 3; i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) > (y[i] ?? 0);
  return false;
}
