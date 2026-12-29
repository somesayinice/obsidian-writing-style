import { gunzipSync, unzipSync } from "fflate";
import { ValeError } from "./vale.ts";

/** Files from a folder or an archive, with "/" between the parts of each path. */
export type Files = Record<string, Uint8Array>;

const MAX_BYTES = 60_000_000;
const WANTED = /\.(ya?ml|txt|dic|aff|tengo)$/i;

/** True for the kinds of files that writing rules are made of. */
export const wanted = (path: string): boolean => WANTED.test(path);

/** Opens a zip in memory. Leaves out what `keep` does not want. */
export function openZip(data: Uint8Array, keep: (path: string) => boolean = wanted): Files {
  let total = 0;
  try {
    return unzipSync(data, {
      filter: (f) => {
        if (f.name.endsWith("/") || f.name.split("/").includes("..") || !keep(f.name)) return false;
        total += f.originalSize;
        if (total > MAX_BYTES) throw new ValeError("That zip is too big for a set of writing rules.");
        return true;
      }
    });
  } catch (e) {
    throw e instanceof ValeError ? e : new ValeError("That is not a zip file that can be opened.");
  }
}

/** Takes one file out of a .tar.gz. */
export function fromTarGz(data: Uint8Array, name: string): Uint8Array {
  const tar = gunzipSync(data);
  const text = (at: number, length: number) => new TextDecoder().decode(tar.subarray(at, at + length)).replace(/\0.*$/s, "").trim();
  for (let at = 0; at + 512 <= tar.length && tar[at] !== 0; ) {
    const size = parseInt(text(at + 124, 12), 8) || 0;
    if (text(at, 100).split("/").pop() === name) return tar.subarray(at + 512, at + 512 + size);
    at += 512 + Math.ceil(size / 512) * 512;
  }
  throw new ValeError(`The download has no ${name} in it.`);
}

/** GitHub puts a whole repository inside one more folder. */
export const stripTop = (files: Files): Files => Object.fromEntries(Object.entries(files).map(([p, d]) => [p.replace(/^[^/]+\//, ""), d]));
