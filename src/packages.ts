import { type Files, openZip } from "./archive.ts";
import { names, parseIni } from "./ini.ts";
import { ValeError } from "./vale.ts";

/** What a package brings, laid out as in Vale's styles folder. */
export interface Bundle {
  files: Files;
  /** Its own settings, after those of the packages that it needs. */
  configs: string[];
}

/** How far one package may lead to another. Vale has the same limit. */
const DEEPEST = 10;

/**
 * Downloads a package as `vale sync` would, for devices that cannot run it.
 * `find` gives the address for a name from the library.
 */
export async function getPackage(name: string, url: string, get: (url: string) => Promise<Uint8Array>, find: (name: string) => Promise<string | undefined>): Promise<Bundle> {
  const into: Bundle = { files: {}, configs: [] };
  const busy = new Set<string>();
  const add = async (name: string, url: string): Promise<void> => {
    if (busy.has(url)) return;
    if (busy.size >= DEEPEST) throw new ValeError(`“${name}” needs too many other packages.`);
    busy.add(url);
    for (const needed of unpack(name, openZip(await get(url), () => true), into)) {
      // A checksum can follow the address. It is not part of it.
      const plain = needed.replace(/#.*$/, "");
      const at = /^https:\/\//i.test(plain) ? plain : await find(plain);
      if (!at) throw new ValeError(`“${name}” needs “${plain}”, which is not in the library.`);
      await add(at === plain ? nameOf(at) : plain, at);
    }
    // Last, because its own settings come after those of what it needs.
    const own = settings.get(name);
    if (own !== undefined) into.configs.push(own);
    busy.delete(url);
  };
  const settings = new Map<string, string>();
  const unpack = (name: string, zip: Files, into: Bundle): string[] => {
    const { root, files } = inside(zip, name);
    const ini = files[".vale.ini"];
    if (!ini && !Object.keys(files).some((p) => p.startsWith("styles/"))) {
      replace(into.files, root, files);
      return [];
    }
    const styles: Record<string, Files> = {};
    for (const [path, data] of Object.entries(files)) {
      // Files beside the styles, such as a README, are not part of any style.
      const [, style, rest] = /^styles\/([^/]+)\/(.+)$/.exec(path) ?? [];
      if (!style || style === ".vale-config" || style === ".git") continue;
      if (style === "config") into.files[`config/${rest}`] = data;
      else (styles[style] ??= {})[rest] = data;
    }
    for (const [style, own] of Object.entries(styles)) replace(into.files, style, own);
    if (!ini) return [];
    const text = new TextDecoder().decode(ini);
    settings.set(name, text);
    return parseIni(text).top.filter((e) => e.key === "Packages").flatMap((e) => names(e.value));
  };
  await add(name, url);
  return into;
}

/** The folder in the zip that holds the package. Its name can differ a little. */
function inside(zip: Files, name: string): { root: string; files: Files } {
  const tops = [...new Set(Object.keys(zip).filter((p) => p.includes("/")).map((p) => p.split("/")[0]))];
  const root = tops.find((t) => t === name) ?? tops.find((t) => t.toLowerCase() === name.toLowerCase()) ?? (tops.length === 1 ? tops[0] : undefined);
  if (!root) throw new ValeError(`The download of “${name}” is not a Vale package.`);
  const files: Files = {};
  for (const [path, data] of Object.entries(zip)) if (path.startsWith(`${root}/`)) files[path.slice(root.length + 1)] = data;
  return { root, files };
}

/** Puts a style in place, and nothing of an earlier one with the same name stays. */
function replace(all: Files, style: string, files: Files): void {
  for (const path of Object.keys(all)) if (path.startsWith(`${style}/`)) delete all[path];
  for (const [path, data] of Object.entries(files)) all[`${style}/${path}`] = data;
}

const nameOf = (url: string) => decodeURIComponent(new URL(url).pathname.split("/").pop() ?? "").replace(/\.zip$/i, "");
