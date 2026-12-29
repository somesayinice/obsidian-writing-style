/** Reads and writes the small part of the INI format that Vale uses. */

export interface Entry {
  key: string;
  value: string;
}

export interface Ini {
  /** Lines before the first section. */
  top: Entry[];
  sections: { name: string; entries: Entry[] }[];
  /** Lines that make no sense, as they were typed. */
  bad: string[];
}

export function parseIni(source: string): Ini {
  const ini: Ini = { top: [], sections: [], bad: [] };
  let into = ini.top;
  const lines = source.replace(/^\uFEFF/, "").split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    let line = lines[i].trim();
    if (!line || line.startsWith("#") || line.startsWith(";")) continue;
    // A backslash at the end carries on to the next line.
    while (line.endsWith("\\") && i + 1 < lines.length) line = `${line.slice(0, -1).trimEnd()} ${lines[++i].trim()}`;
    const section = /^\[(.+)\]$/.exec(line);
    if (section) {
      into = [];
      ini.sections.push({ name: section[1].trim(), entries: into });
      continue;
    }
    const at = line.indexOf("=");
    if (at < 1) ini.bad.push(line);
    else into.push({ key: line.slice(0, at).trim(), value: line.slice(at + 1).trim() });
  }
  return ini;
}

export function writeIni(ini: Pick<Ini, "top" | "sections">): string {
  const rows = (entries: Entry[]) => entries.map((e) => `${e.key} = ${e.value}`);
  return [...rows(ini.top), ...ini.sections.flatMap((s) => ["", `[${s.name}]`, ...rows(s.entries)]), ""].join("\n");
}

export const names = (value: string): string[] => value.split(",").map((v) => v.trim()).filter(Boolean);

/** True when a section applies to a Markdown note. */
export function coversMarkdown(section: string): boolean {
  if (section === "*" || section === "*.md") return true;
  const group = /^\*\.\{(.+)\}$/.exec(section);
  return group !== null && names(group[1]).includes("md");
}
