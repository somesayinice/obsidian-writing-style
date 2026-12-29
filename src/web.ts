import { requestUrl } from "obsidian";
import { DOWNLOADS, RELEASE } from "./release.ts";
import { ValeError } from "./vale.ts";

export interface Package {
  name: string;
  description: string;
  homepage: string;
  url: string;
  tags: string[];
  deprecated?: { by?: string };
}

const LIBRARY_URL = "https://raw.githubusercontent.com/vale-cli/packages/HEAD/library.json";

/** Obsidian's own way to the web, which works on every device. */
export async function get(url: string): Promise<Uint8Array> {
  let r: { status: number; arrayBuffer: ArrayBuffer };
  try {
    r = await requestUrl({ url, throw: false });
  } catch {
    throw new ValeError("That address could not be reached. Check it, and your internet connection.");
  }
  if (r.status !== 200) throw new ValeError(r.status === 404 ? "Nothing was found at that address." : `That address answered with an error (${r.status}).`);
  return new Uint8Array(r.arrayBuffer);
}

/** Downloads Vale itself, and makes sure that it is exactly the file it should be. */
export async function getVale(kind: string): Promise<Uint8Array> {
  const { file, sha256 } = DOWNLOADS[kind];
  const data = await get(RELEASE + file);
  const sum = new Uint8Array(await crypto.subtle.digest("SHA-256", data as BufferSource));
  if (Array.from(sum, (b) => b.toString(16).padStart(2, "0")).join("") !== sha256) throw new ValeError("The download of Vale was damaged on the way, so it was thrown away. Try again.");
  return data;
}

/** Kinds of styles, from the ones for general prose to the ones for code. */
const ORDER = ["prose", "creative", "research", "inclusive-language", "accessibility", "ai", "docs", "ux", "hiring", "spelling", "localization", "markup", "code", "api", "config"];

let shelf: Package[] | null = null;

/** Vale's own list of packages. Read once for each time Obsidian runs. */
export async function readLibrary(): Promise<Package[]> {
  if (shelf) return shelf;
  let list: Package[];
  try {
    list = JSON.parse(new TextDecoder().decode(await get(LIBRARY_URL))) as Package[];
  } catch {
    throw new ValeError("The style library could not be reached. Check your internet connection.");
  }
  const rank = (p: Package) => (p.deprecated ? 100 : Math.min(...p.tags.map((t) => ORDER.indexOf(t)).filter((n) => n >= 0), 50));
  shelf = list.filter((p) => p.name && /^https:/.test(p.url)).sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name));
  return shelf;
}

export const knownPackage = (name: string): Package | undefined => shelf?.find((p) => p.name === name);
