import type { Files } from "./archive.ts";
import { type Installed, type Source, listRules, readPackageConfig, safeName } from "./config.ts";
import type { Bundle } from "./packages.ts";
import { type Disk, ValeError } from "./vale.ts";

const RECORD = "library.json";
const STYLES = "styles";
const VOCABULARIES = `${STYLES}/config/vocabularies`;
/** Folders inside "styles" that are not styles. */
const RESERVED = new Set(["config", "vale", ".vale-config"]);
/** What version 1.1 and earlier could download, straight into "styles". */
const LEGACY = ["Google", "Microsoft", "RedHat", "alex", "proselint", "write-good", "Joblint"];

const isRule = (file: string) => /\.ya?ml$/i.test(file);
const byName = (a: string, b: string) => a.localeCompare(b);

/** The folder where the plugin keeps styles, and the record of what came from where. */
export class Library {
  installed: Record<string, Installed> = {};
  private disk: Disk;
  private opening: Promise<void> | null = null;
  /** False until `open` is done. Nothing can be read before that. */
  isOpen = false;

  constructor(disk: Disk) {
    this.disk = disk;
  }

  open(): Promise<void> {
    this.opening ??= this.disk.open().then(
      () => {
        this.tidyOldVersion();
        this.reload();
        this.isOpen = true;
      },
      (e) => {
        this.opening = null;
        throw e;
      }
    );
    return this.opening;
  }

  /** Reads the record again. Another computer may have changed a synced vault. */
  reload(): void {
    try {
      this.installed = JSON.parse(this.disk.read(RECORD) ?? "{}") as Record<string, Installed>;
    } catch {
      this.installed = {};
    }
  }

  private save(): void {
    this.disk.write(RECORD, JSON.stringify(this.installed, null, 1));
  }

  /** Version 1.1 let Vale manage this folder. Those downloads are fetched anew. */
  private tidyOldVersion(): void {
    if (!this.disk.exists(`${STYLES}/.vale-config`)) return;
    for (const name of [...LEGACY, ".vale-config"]) this.disk.remove(`${STYLES}/${name}`);
    this.disk.remove(".downloaded");
  }

  /** True when everything that a source brought is still on disk. */
  has(id: string): boolean {
    return this.installed[id]?.styles.every((s) => this.disk.exists(`${STYLES}/${s}`)) ?? false;
  }

  /** Style folders that were put here by hand. */
  loose(): string[] {
    const known = new Set(Object.values(this.installed).flatMap((i) => i.styles));
    return this.disk
      .list(STYLES)
      .folders.sort(byName)
      .filter((n) => !known.has(n) && !RESERVED.has(n.toLowerCase()) && this.ruleFiles(n).length > 0);
  }

  get vocabularies(): string[] {
    return this.disk.list(VOCABULARIES).folders.sort(byName);
  }

  ruleFiles(style: string): string[] {
    return this.disk.list(`${STYLES}/${style}`).files.filter(isRule).sort();
  }

  /** The rules of a style, with the level and message from each file. */
  rules(style: string): { name: string; level: string; message: string }[] {
    return this.ruleFiles(style).flatMap((f) => {
      const text = this.disk.read(`${STYLES}/${style}/${f}`) ?? "";
      const field = (k: string) => new RegExp(`^${k}:\\s*(.*)$`, "m").exec(text)?.[1].trim().replace(/^(["'])(.*)\1$/, "$2") ?? "";
      if (!field("extends")) return [];
      return [{ name: `${style}.${f.replace(/\.ya?ml$/i, "")}`, level: field("level") || "warning", message: field("message") }];
    });
  }

  /**
   * Copies the styles of a package in, and records them. Two bundles can both
   * have a style with the same name, such as "Strict". The later one then gets
   * a longer name.
   */
  place(id: string, { files, configs }: Bundle): void {
    const styles = [...new Set(Object.keys(files).filter((p) => /^[^/]+\/[^/]+$/.test(p) && isRule(p)).map((p) => p.split("/")[0]))].filter((n) => n !== "config" && !n.startsWith(".")).sort(byName);
    const brought = Object.keys(files).flatMap((p) => /^config\/vocabularies\/([^/]+)\//.exec(p)?.[1] ?? []);
    const read = readPackageConfig(configs, styles);

    for (const s of this.installed[id]?.styles ?? []) this.disk.remove(`${STYLES}/${s}`);
    delete this.installed[id];
    const taken = new Set([...Object.values(this.installed).flatMap((i) => i.styles), ...this.loose()]);
    const rename = (style: string) => (styles.includes(style) && taken.has(style) ? `${id}-${style}` : style);
    for (const [path, data] of Object.entries(files)) {
      const [first, ...rest] = path.split("/");
      this.disk.write([STYLES, rename(first), ...rest].join("/"), data);
    }
    this.installed[id] = {
      styles: styles.map(rename),
      suggested: suggest(id, styles, read.suggested).map(rename),
      vocabularies: [...new Set(brought)].sort(byName),
      entries: read.entries.map((e) => {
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
      const at = path.lastIndexOf("/");
      const dir = path.slice(0, Math.max(at, 0));
      if (!folders.has(dir)) folders.set(dir, {});
      folders.get(dir)![path.slice(at + 1)] = data;
    }
    const styles: string[] = [];
    const vocabularies: string[] = [];
    const text = (d: Uint8Array) => new TextDecoder().decode(d);
    for (const [dir, content] of folders) {
      const name = safeName(dir.split("/").pop() || fallback) || "Style";
      if (Object.keys(content).some((f) => /^(accept|reject)\.txt$/i.test(f))) {
        for (const [f, d] of Object.entries(content)) if (/^(accept|reject)\.txt$/i.test(f)) this.disk.write(`${VOCABULARIES}/${name}/${f.toLowerCase()}`, d);
        vocabularies.push(name);
      } else if (Object.entries(content).some(([f, d]) => isRule(f) && /^extends:/m.test(text(d)))) {
        if (RESERVED.has(name.toLowerCase())) throw new ValeError(`A style cannot be called “${name}”. Rename its folder first.`);
        const taken = Object.entries(this.installed).find(([, i]) => i.styles.includes(name));
        if (taken) throw new ValeError(`There is already a style called “${name}”. Remove it first, or rename the folder.`);
        for (const [f, d] of Object.entries(content)) this.disk.write(`${STYLES}/${name}/${f}`, d);
        styles.push(name);
      }
      // Dictionaries for the spelling check.
      for (const [f, d] of Object.entries(content)) if (/\.(dic|aff)$/i.test(f)) this.disk.write(`${STYLES}/config/dictionaries/${f}`, d);
    }
    if (!styles.length && !vocabularies.length) throw new ValeError("No Vale rules or vocabularies were found there. A style is a folder of .yml files that start with “extends:”.");
    return { styles, vocabularies };
  }

  /** Records an import as one source, so that it can be switched and removed. */
  adopt(id: string, styles: string[], vocabularies: string[] = []): void {
    this.installed[id] = { styles, suggested: suggest(id, styles, []), vocabularies, entries: [] };
    this.save();
  }

  /** Writes the rules of a word list. */
  saveList(source: Source): void {
    this.disk.remove(`${STYLES}/${source.id}`);
    const files = listRules(source.list!);
    for (const [f, text] of Object.entries(files)) this.disk.write(`${STYLES}/${source.id}/${f}`, text);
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
    return [...(gone?.styles ?? []).map((s) => `${STYLES}/${s}`), ...(gone?.vocabularies ?? []).filter((v) => !kept.has(v)).map((v) => `${VOCABULARIES}/${v}`)].filter((p) => this.disk.exists(p));
  }

  readVocabulary(name: string): { accept: string; reject: string } {
    const read = (f: string) => this.disk.read(`${VOCABULARIES}/${name}/${f}`) ?? "";
    return { accept: read("accept.txt"), reject: read("reject.txt") };
  }

  saveVocabulary(name: string, v: { accept: string; reject: string }): void {
    const clean = (s: string) => s.split("\n").map((l) => l.trim()).filter(Boolean).join("\n") + "\n";
    this.disk.write(`${VOCABULARIES}/${name}/accept.txt`, clean(v.accept));
    this.disk.write(`${VOCABULARIES}/${name}/reject.txt`, clean(v.reject));
  }

  vocabularyPath(name: string): string {
    return `${VOCABULARIES}/${name}`;
  }
}

/** Which styles of a bundle to start with. None, when only the writer can tell. */
function suggest(id: string, styles: string[], suggested: string[]): string[] {
  if (suggested.length) return suggested;
  if (styles.length <= 1) return styles;
  return styles.filter((s) => s === id);
}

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
