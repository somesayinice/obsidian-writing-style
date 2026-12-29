import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { unzipSync } from "fflate";
import { type Installed, type Source, listRules, readPackageConfig, safeName } from "./config.ts";
import { ValeError } from "./vale.ts";

export interface Package {
  name: string;
  description: string;
  homepage: string;
  url: string;
  tags: string[];
  deprecated?: { by?: string };
}

export const LIBRARY_URL = "https://raw.githubusercontent.com/vale-cli/packages/HEAD/library.json";

/** Files from a folder or zip, with "/" between the parts of each path. */
export type Files = Record<string, Uint8Array>;

const WANTED = /\.(ya?ml|txt|dic|aff|tengo)$/i;
/** A program that syncs the vault can hold a file for a moment. */
const ERASE = { recursive: true, force: true, maxRetries: 8, retryDelay: 150 };
const MAX_BYTES = 60_000_000;
/** Folders inside "styles" that are not styles. */
const RESERVED = new Set(["config", "vale", ".vale-config"]);
/** What version 1.1 and earlier could download, straight into "styles". */
const LEGACY = ["Google", "Microsoft", "RedHat", "alex", "proselint", "write-good", "Joblint"];

/** The folder where the plugin keeps styles, and the record of what came from where. */
export class Library {
  readonly styles: string;
  private record: string;
  private dir: string;
  installed: Record<string, Installed> = {};

  constructor(dir: string) {
    this.dir = dir;
    this.styles = join(dir, "styles");
    this.record = join(dir, "library.json");
    mkdirSync(join(this.styles, "config", "vocabularies"), { recursive: true });
    this.tidyOldVersion();
    this.reload();
  }

  /** Reads the record again. Another computer may have changed a synced vault. */
  reload(): void {
    try {
      this.installed = JSON.parse(readFileSync(this.record, "utf8")) as Record<string, Installed>;
    } catch {
      this.installed = {};
    }
  }

  private save(): void {
    writeFileSync(this.record, JSON.stringify(this.installed, null, 1));
  }

  /** Version 1.1 let Vale manage this folder. Those downloads are fetched anew. */
  private tidyOldVersion(): void {
    const old = join(this.styles, ".vale-config");
    if (!existsSync(old)) return;
    for (const name of LEGACY) rmSync(join(this.styles, name), ERASE);
    rmSync(old, ERASE);
    rmSync(join(this.dir, ".downloaded"), { force: true });
  }

  /** True when everything that a source brought is still on disk. */
  has(id: string): boolean {
    return this.installed[id]?.styles.every((s) => existsSync(join(this.styles, s))) ?? false;
  }

  /** Style folders that were put here by hand. */
  loose(): string[] {
    const known = new Set(Object.values(this.installed).flatMap((i) => i.styles));
    return this.folders(this.styles).filter((n) => !known.has(n) && !RESERVED.has(n.toLowerCase()) && this.ruleFiles(n).length > 0);
  }

  get vocabularies(): string[] {
    return this.folders(join(this.styles, "config", "vocabularies"));
  }

  private folders(dir: string): string[] {
    try {
      return readdirSync(dir).filter((n) => !n.startsWith(".") && statSync(join(dir, n)).isDirectory()).sort((a, b) => a.localeCompare(b));
    } catch {
      return [];
    }
  }

  ruleFiles(style: string): string[] {
    try {
      return readdirSync(join(this.styles, style)).filter((f) => /\.ya?ml$/i.test(f)).sort();
    } catch {
      return [];
    }
  }

  /** The rules of a style, with the level and message from each file. */
  rules(style: string): { name: string; level: string; message: string }[] {
    return this.ruleFiles(style).flatMap((f) => {
      const text = readFileSync(join(this.styles, style, f), "utf8");
      const field = (k: string) => new RegExp(`^${k}:\\s*(.*)$`, "m").exec(text)?.[1].trim().replace(/^(["'])(.*)\1$/, "$2") ?? "";
      if (!field("extends")) return [];
      return [{ name: `${style}.${f.replace(/\.ya?ml$/i, "")}`, level: field("level") || "warning", message: field("message") }];
    });
  }

  /**
   * Lets Vale download a package into a folder of its own, then takes over its
   * styles. This way a failed download leaves everything else as it was.
   */
  async download(source: Source, sync: (config: string) => Promise<void>): Promise<void> {
    // Not in the vault, where Dropbox and the like would start to sync it.
    const temp = mkdtempSync(join(tmpdir(), "writing-style-"));
    try {
      const config = join(temp, ".vale.ini");
      mkdirSync(join(temp, "styles"));
      writeFileSync(config, `StylesPath = styles\nPackages = ${source.url ?? source.id}\n\n[*]\nBasedOnStyles = Vale\n`);
      await sync(config);
      const from = join(temp, "styles");
      const styles = this.folders(from).filter((n) => n !== "config" && readdirSync(join(from, n)).some((f) => /\.ya?ml$/i.test(f)));
      const kept = join(from, ".vale-config");
      const configs = existsSync(kept) ? readdirSync(kept).filter((f) => f.endsWith(".ini")).sort().map((f) => readFileSync(join(kept, f), "utf8")) : [];
      const vocabularies = this.folders(join(from, "config", "vocabularies"));
      const read = readPackageConfig(configs, styles);
      this.place(source.id, from, { ...read, styles, suggested: suggest(source.id, styles, read.suggested), vocabularies });
    } finally {
      rmSync(temp, ERASE);
    }
  }

  /**
   * Copies styles in, and records them. Two bundles can both have a style with
   * the same name, such as "Strict". The later one then gets a longer name.
   */
  private place(id: string, from: string, what: Installed): void {
    for (const s of this.installed[id]?.styles ?? []) rmSync(join(this.styles, s), ERASE);
    delete this.installed[id];
    const taken = new Set([...Object.values(this.installed).flatMap((i) => i.styles), ...this.loose()]);
    const rename = (style: string) => (what.styles.includes(style) && taken.has(style) ? `${id}-${style}` : style);
    for (const name of readdirSync(from)) {
      if (name !== ".vale-config") cpSync(join(from, name), join(this.styles, rename(name)), { recursive: true, force: true });
    }
    this.installed[id] = {
      ...what,
      styles: what.styles.map(rename),
      suggested: what.suggested.map(rename),
      entries: what.entries.map((e) => {
        const [style, ...rule] = e.key.split(".");
        return rule.length ? { ...e, key: [rename(style), ...rule].join(".") } : e;
      })
    };
    this.save();
  }

  /**
   * Takes styles and vocabularies from any set of files. A style is a folder
   * with Vale rules in it, and a vocabulary has an accept.txt or reject.txt.
   */
  import(files: Files, fallback: string, inside = ""): { styles: string[]; vocabularies: string[] } {
    const folders = new Map<string, Files>();
    for (const [path, data] of Object.entries(files)) {
      if (inside && !path.startsWith(`${inside}/`)) continue;
      const dir = path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "";
      if (!folders.has(dir)) folders.set(dir, {});
      folders.get(dir)![basename(path)] = data;
    }
    const styles: string[] = [];
    const vocabularies: string[] = [];
    const text = (d: Uint8Array) => new TextDecoder().decode(d);
    for (const [dir, content] of folders) {
      const name = safeName(dir.split("/").pop() || fallback) || "Style";
      if (Object.keys(content).some((f) => /^(accept|reject)\.txt$/i.test(f))) {
        for (const [f, d] of Object.entries(content)) if (/^(accept|reject)\.txt$/i.test(f)) this.write(join("config", "vocabularies", name, f.toLowerCase()), d);
        vocabularies.push(name);
      } else if (Object.entries(content).some(([f, d]) => /\.ya?ml$/i.test(f) && /^extends:/m.test(text(d)))) {
        if (RESERVED.has(name.toLowerCase())) throw new ValeError(`A style cannot be called “${name}”. Rename its folder first.`);
        const taken = Object.entries(this.installed).find(([, i]) => i.styles.includes(name));
        if (taken) throw new ValeError(`There is already a style called “${name}”. Remove it first, or rename the folder.`);
        for (const [f, d] of Object.entries(content)) this.write(join(name, f), d);
        styles.push(name);
      }
      // Dictionaries for the spelling check.
      for (const [f, d] of Object.entries(content)) if (/\.(dic|aff)$/i.test(f)) this.write(join("config", "dictionaries", f), d);
    }
    if (!styles.length && !vocabularies.length) throw new ValeError("No Vale rules or vocabularies were found there. A style is a folder of .yml files that start with “extends:”.");
    return { styles, vocabularies };
  }

  /** Records an import as one source, so that it can be switched and removed. */
  adopt(id: string, styles: string[], vocabularies: string[] = []): void {
    this.installed[id] = { styles, suggested: suggest(id, styles, []), vocabularies, entries: [] };
    this.save();
  }

  private write(path: string, data: Uint8Array | string): void {
    const to = join(this.styles, path);
    mkdirSync(dirname(to), { recursive: true });
    writeFileSync(to, data);
  }

  /** Writes the rules of a word list. */
  saveList(source: Source): void {
    rmSync(join(this.styles, source.id), ERASE);
    const files = listRules(source.list!);
    for (const [f, text] of Object.entries(files)) this.write(join(source.id, f), text);
    const styles = Object.keys(files).length ? [source.id] : [];
    this.installed[source.id] = { styles, suggested: styles, vocabularies: [], entries: [] };
    this.save();
  }

  /** Forgets a source. Gives back the folders to throw away. */
  forget(id: string): string[] {
    const gone = this.installed[id];
    delete this.installed[id];
    this.save();
    const kept = new Set(Object.values(this.installed).flatMap((i) => i.vocabularies));
    return [...(gone?.styles ?? []).map((s) => join(this.styles, s)), ...(gone?.vocabularies ?? []).filter((v) => !kept.has(v)).map((v) => join(this.styles, "config", "vocabularies", v))].filter((p) => existsSync(p));
  }

  readVocabulary(name: string): { accept: string; reject: string } {
    const read = (f: string) => {
      try {
        return readFileSync(join(this.styles, "config", "vocabularies", name, f), "utf8");
      } catch {
        return "";
      }
    };
    return { accept: read("accept.txt"), reject: read("reject.txt") };
  }

  saveVocabulary(name: string, v: { accept: string; reject: string }): void {
    const clean = (s: string) => s.split("\n").map((l) => l.trim()).filter(Boolean).join("\n") + "\n";
    this.write(join("config", "vocabularies", name, "accept.txt"), clean(v.accept));
    this.write(join("config", "vocabularies", name, "reject.txt"), clean(v.reject));
  }

  vocabularyPath(name: string): string {
    return join(this.styles, "config", "vocabularies", name);
  }
}

/** Which styles of a bundle to start with. None, when only the writer can tell. */
function suggest(id: string, styles: string[], suggested: string[]): string[] {
  if (suggested.length) return suggested;
  if (styles.length <= 1) return styles;
  return styles.filter((s) => s === id);
}

/** Opens a zip in memory, and keeps only the kinds of files that Vale reads. */
export function openZip(data: Uint8Array): Files {
  let total = 0;
  try {
    return unzipSync(data, {
      filter: (f) => {
        if (!WANTED.test(f.name) || f.name.includes("..")) return false;
        total += f.originalSize;
        if (total > MAX_BYTES) throw new ValeError("That zip is too big for a set of writing rules.");
        return true;
      }
    });
  } catch (e) {
    throw e instanceof ValeError ? e : new ValeError("That is not a zip file that can be opened.");
  }
}

/** GitHub puts a whole repository inside one more folder. */
export const stripTop = (files: Files): Files => Object.fromEntries(Object.entries(files).map(([p, d]) => [p.replace(/^[^/]+\//, ""), d]));

export const wanted = (path: string): boolean => WANTED.test(path);

/** Works out what to download for a web address. */
export function webAddress(input: string): { url: string; name: string; inside: string; strip: boolean } {
  let u: URL;
  try {
    u = new URL(input.trim());
  } catch {
    throw new ValeError("That is not a web address. Paste a link to a .zip file or a GitHub repository.");
  }
  if (u.protocol !== "https:") throw new ValeError("Use an address that starts with https://");
  const parts = u.pathname.split("/").filter(Boolean).map(decodeURIComponent);
  if (/\.zip$/i.test(u.pathname)) return { url: u.href, name: parts[parts.length - 1].replace(/\.zip$/i, ""), inside: "", strip: false };
  if (u.hostname === "github.com" && parts.length >= 2) {
    const [owner, repo, kind, ref, ...rest] = parts;
    const project = repo.replace(/\.git$/, "");
    const at = kind === "tree" && ref ? ref : "HEAD";
    return { url: `https://github.com/${owner}/${project}/archive/${at}.zip`, name: project, inside: kind === "tree" ? rest.join("/") : "", strip: true };
  }
  throw new ValeError("Paste a link to a .zip file or a GitHub repository.");
}
