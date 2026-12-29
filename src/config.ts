import { type Entry, type Ini, coversMarkdown, names, parseIni, writeIni } from "./ini.ts";
import type { ValeSeverity } from "./vale.ts";

export type Level = ValeSeverity | "off";

export interface WordList {
  level: ValeSeverity;
  /** One phrase on each line, or "phrase = better phrase". */
  lines: string;
}

/** Something that brings rules: a download, a folder, or a word list. */
export interface Source {
  id: string;
  kind: "library" | "import" | "list";
  on: boolean;
  /** For a bundle: the styles in use. Empty means the ones it suggests. */
  parts?: string[];
  /** Where it came from, for downloading it again. */
  url?: string;
  list?: WordList;
}

/** What a source turned out to hold once it was installed. */
export interface Installed {
  styles: string[];
  /** The styles that a bundle turns on by itself. */
  suggested: string[];
  vocabularies: string[];
  /** Rule levels and patterns that the package needs to work well. */
  entries: Entry[];
}

export interface Skip {
  quotes: boolean;
  quoted: boolean;
  headings: boolean;
  lists: boolean;
  tables: boolean;
  /** Comments, link targets, tags, math and ((citations)). */
  obsidian: boolean;
  /** Patterns of the writer's own. */
  patterns: string[];
}

export interface ConfigInput {
  sources: Source[];
  installed: Record<string, Installed>;
  minAlertLevel: ValeSeverity;
  vocabularies: string[];
  spelling: boolean;
  repetition: boolean;
  skip: Skip;
  rules: Record<string, Level>;
  extra: string;
}

export const MAIN = "*.md";
/** What Vale skips when nothing is set. A new list replaces it. */
const SKIPPED = ["script", "style", "pre", "figure"];
/** These belong to a section. People often write them without one. */
const IN_SECTION = new Set(["BasedOnStyles", "BlockIgnores", "TokenIgnores", "CommentDelimiters", "Transform", "View", "Blueprint"]);
/** These add up. Any other key keeps its last value. */
const ADDS_UP = new Set(["BlockIgnores", "TokenIgnores"]);

export function partsInUse(source: Source, installed: Installed | undefined): string[] {
  const styles = installed?.styles ?? [];
  const chosen = source.parts?.filter((p) => styles.includes(p));
  return chosen?.length ? chosen : (installed?.suggested ?? []);
}

/**
 * Builds the whole config. Packages come with settings of their own, and if
 * Vale read those, one package could switch off the styles of another. So only
 * the parts that are safe are taken over, and everything ends up in one section.
 */
export function buildConfig(c: ConfigInput): { ini: string; problems: string[] } {
  const styles: string[] = [];
  const main: Entry[] = [];
  const vocabularies = new Set(c.vocabularies);
  for (const s of c.sources) {
    if (!s.on) continue;
    const has = c.installed[s.id];
    styles.push(...partsInUse(s, has));
    main.push(...(has?.entries ?? []));
  }
  if (c.spelling || c.repetition || vocabularies.size) {
    styles.push("Vale");
    if (!c.spelling) main.push({ key: "Vale.Spelling", value: "NO" });
    if (!c.repetition) main.push({ key: "Vale.Repetition", value: "NO" });
  }
  for (const [key, level] of Object.entries(c.rules)) main.push({ key, value: level === "off" ? "NO" : level });

  const { skip } = c;
  if (skip.obsidian) {
    main.push(
      { key: "BlockIgnores", value: "(?s) *(%%.*?%%), (?s) *(\\$\\$.*?\\$\\$)" },
      { key: "TokenIgnores", value: "(\\[\\[[^\\]|\\n]+\\|?), (\\(\\([^)\\n]*\\)\\)), (\\$[^$\\n]+\\$), (%%[^%\\n]*%%), (#[\\w/-]+)" }
    );
  }
  if (skip.quoted) main.push({ key: "TokenIgnores", value: "(“[^”\\n]+”), (\"[^\"\\n]+\")" });
  for (const p of skip.patterns) main.push({ key: "TokenIgnores", value: /^\(.*\)$/.test(p) ? p : `(${p})` });
  const scopes = [skip.quotes ? ["blockquote"] : [], skip.headings ? ["h1", "h2", "h3", "h4", "h5", "h6"] : [], skip.lists ? ["ul", "ol", "li"] : [], skip.tables ? ["table"] : []].flat();

  const problems: string[] = [];
  const extra = parseIni(c.extra);
  for (const line of extra.bad) problems.push(`“${line}” is not a setting. Write it as: name = value`);
  const top: Entry[] = [
    { key: "StylesPath", value: "styles" },
    { key: "MinAlertLevel", value: c.minAlertLevel }
  ];
  const others: Ini["sections"] = [];
  for (const e of extra.top) {
    if (e.key === "StylesPath") problems.push("StylesPath is set by the plugin, so that line is left out.");
    else if (e.key === "Packages") problems.push("Add packages under Styles instead. The Packages line is left out.");
    else if (e.key === "Vocab") for (const v of names(e.value)) vocabularies.add(v);
    else if (e.key === "SkippedScopes") scopes.push(...names(e.value).filter((s) => !SKIPPED.includes(s)));
    else if (e.key.includes(".") || IN_SECTION.has(e.key)) addTo(main, styles, e);
    else set(top, e);
  }
  for (const s of extra.sections) {
    // Vale would let a second section for notes replace the first one.
    if (coversMarkdown(s.name)) for (const e of s.entries) addTo(main, styles, e);
    else others.push(s);
  }
  if (vocabularies.size) set(top, { key: "Vocab", value: [...vocabularies].join(", ") });
  if (scopes.length) set(top, { key: "SkippedScopes", value: [...SKIPPED, ...new Set(scopes)].join(", ") });

  const last = new Map<string, Entry>();
  for (const e of main) if (!ADDS_UP.has(e.key)) last.set(e.key, e);
  const entries = [{ key: "BasedOnStyles", value: [...new Set(styles)].join(", ") }, ...last.values(), ...main.filter((e) => ADDS_UP.has(e.key))];
  return { ini: writeIni({ top, sections: [{ name: MAIN, entries }, ...others] }), problems };
}

function addTo(main: Entry[], styles: string[], e: Entry): void {
  if (e.key === "BasedOnStyles") styles.push(...names(e.value));
  else main.push(e);
}

function set(entries: Entry[], e: Entry): void {
  const at = entries.findIndex((x) => x.key === e.key);
  if (at < 0) entries.push(e);
  else entries[at] = e;
}

/** Reads the settings that came with a package, and keeps what is safe. */
export function readPackageConfig(sources: string[], styles: string[]): Pick<Installed, "suggested" | "vocabularies" | "entries"> {
  const suggested: string[] = [];
  const vocabularies: string[] = [];
  const entries: Entry[] = [];
  for (const source of sources) {
    const ini = parseIni(source);
    for (const e of ini.top) if (e.key === "Vocab") vocabularies.push(...names(e.value));
    for (const s of ini.sections) {
      if (!coversMarkdown(s.name)) continue;
      for (const e of s.entries) {
        if (e.key === "BasedOnStyles") suggested.push(...names(e.value).filter((n) => styles.includes(n)));
        else if (ADDS_UP.has(e.key) || e.key.includes(".")) entries.push(e);
      }
    }
  }
  return { suggested: [...new Set(suggested)], vocabularies, entries };
}

/** Turns a word list into Vale's rule files. */
export function listRules(list: WordList): Record<string, string> {
  const avoid: string[] = [];
  const swap: [string, string][] = [];
  for (const raw of list.lines.split("\n")) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const pair = /^(.*?)\s*(?:=>|->|→|=)\s*(.*)$/.exec(line);
    if (pair && pair[1] && pair[2]) swap.push([pattern(pair[1]), pair[2]]);
    else avoid.push(pattern(pair?.[1] || line));
  }
  // JSON's quoting is also valid YAML, and it is safe for any text.
  const q = (s: string) => JSON.stringify(s);
  const files: Record<string, string> = {};
  const write = (name: string, head: string[], rows: string[]) => {
    if (rows.length) files[`${name}.yml`] = [...head, ...rows, ""].join("\n");
  };
  // Vale looks for a word's edge on both sides. A phrase that starts or ends
  // with a symbol has none there, so it needs a rule that does not ask for one.
  const symbols = (p: string) => !/^[\p{L}\p{N}_]/u.test(p) || !/(?:[\p{L}\p{N}_]|\\w\*)$/u.test(p);
  for (const odd of [false, true]) {
    const more = [`level: ${list.level}`, "ignorecase: true", ...(odd ? ["nonword: true"] : [])];
    const tail = odd ? "Symbols" : "";
    write(`Avoid${tail}`, ["extends: existence", `message: ${q("You chose to avoid “%s”.")}`, ...more, "tokens:"], avoid.filter((t) => symbols(t) === odd).map((t) => `  - ${q(t)}`));
    write(`Replace${tail}`, ["extends: substitution", `message: ${q("Use “%s” instead of “%s”.")}`, ...more, "action:", "  name: replace", "swap:"], swap.filter(([t]) => symbols(t) === odd).map(([a, b]) => `  ${q(a)}: ${q(b)}`));
  }
  return files;
}

/** Plain words, except that a * at the end of a word stands for any ending. */
function pattern(phrase: string): string {
  return phrase
    .split(/\s+/)
    .map((w) => {
      const open = w.endsWith("*");
      const word = (open ? w.slice(0, -1) : w).replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/['’]/g, "['’]");
      return open ? `${word}\\w*` : word;
    })
    .join("\\s+");
}

/** A name that Vale and every file system accept. */
export const safeName = (name: string): string => name.trim().replace(/[^A-Za-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "");
