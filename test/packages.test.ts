import assert from "node:assert/strict";
import { test } from "node:test";
import { gzipSync, zipSync } from "fflate";
import { fromTarGz } from "../src/archive.ts";
import type { Source } from "../src/config.ts";
import { Library } from "../src/library.ts";
import { PhoneDisk } from "../src/phone-disk.ts";
import { getPackage } from "../src/packages.ts";

const bytes = (s: string) => new TextEncoder().encode(s);
const zip = (files: Record<string, string>) => zipSync(Object.fromEntries(Object.entries(files).map(([p, s]) => [p, bytes(s)])));
const RULE = "extends: existence\nmessage: No\nlevel: error\ntokens:\n  - very\n";

const WEB: Record<string, Uint8Array> = {
  "https://x/Plain.zip": zip({ "Plain/One.yml": RULE, "Plain/README.md": "hi" }),
  "https://x/Std.zip": zip({ "Std/One.yml": RULE }),
  "https://x/Big.zip": zip({
    "big/.vale.ini": "Packages = https://x/Std.zip#sha256:00, Plain\n[*.md]\nBasedOnStyles = Big\nBig.Two = NO\n",
    "big/README.md": "hi",
    "big/styles/README.md": "hi",
    "big/styles/Big/Two.yml": RULE,
    "big/styles/Std/Old.yml": RULE,
    "big/styles/config/vocabularies/Big/accept.txt": "Van Til\n"
  }),
  "https://x/Loop.zip": zip({ "Loop/.vale.ini": "Packages = https://x/Loop.zip\n", "Loop/styles/Loop/One.yml": RULE })
};
const get = async (url: string) => WEB[url];
const find = async (name: string) => (name === "Plain" ? "https://x/Plain.zip" : undefined);

test("a package brings its styles, its settings and what it needs", async () => {
  const plain = await getPackage("Plain", "https://x/Plain.zip", get, find);
  assert.deepEqual(Object.keys(plain.files).sort(), ["Plain/One.yml", "Plain/README.md"]);
  const big = await getPackage("Big", "https://x/Big.zip", get, find);
  // The needed “Std” replaces the older one inside the package, as it does in Vale.
  assert.deepEqual(Object.keys(big.files).sort(), ["Big/Two.yml", "Plain/One.yml", "Plain/README.md", "Std/One.yml", "config/vocabularies/Big/accept.txt"]);
  assert.equal(big.configs.length, 1);
  assert.deepEqual(Object.keys((await getPackage("Loop", "https://x/Loop.zip", get, find)).files), ["Loop/One.yml"]);
});

/** The part of Obsidian's file access that the plugin uses, kept in memory. */
function vault(files = new Map<string, Uint8Array>()) {
  const under = (p: string) => [...files.keys()].filter((k) => k.startsWith(`${p}/`));
  const made = new Set<string>();
  const isFolder = (p: string) => made.has(p) || under(p).length > 0;
  return {
    files,
    exists: async (p: string) => files.has(p) || isFolder(p),
    stat: async (p: string) => (files.has(p) ? { type: "file" } : isFolder(p) ? { type: "folder" } : null),
    list: async (p: string) => ({
      files: under(p).filter((k) => !k.slice(p.length + 1).includes("/")),
      folders: [...new Set(under(p).filter((k) => k.slice(p.length + 1).includes("/")).map((k) => `${p}/${k.slice(p.length + 1).split("/")[0]}`))]
    }),
    readBinary: async (p: string) => files.get(p)!.slice().buffer,
    writeBinary: async (p: string, d: ArrayBuffer) => {
      if (!isFolder(p.slice(0, p.lastIndexOf("/")))) throw new Error(`no folder for ${p}`);
      files.set(p, new Uint8Array(d));
    },
    mkdir: async (p: string) => void made.add(p),
    remove: async (p: string) => void files.delete(p),
    rmdir: async (p: string) => {
      made.delete(p);
      for (const k of under(p)) files.delete(k);
    }
  };
}
const phone = (v: ReturnType<typeof vault>) => new PhoneDisk(v as never, "a/data");

test("the phone's folder is the same after it is opened again", async () => {
  const v = vault();
  const library = new Library(phone(v));
  await library.open();
  library.place("Big", await getPackage("Big", "https://x/Big.zip", get, find));
  library.saveList({ id: "Mine", kind: "list", on: true, list: { level: "warning", lines: "very\nutilize = use" } } as Source);
  library.saveVocabulary("T", { accept: "Van Til\n\n", reject: "" });
  const disk = phone(v);
  await disk.open();
  await (library as unknown as { disk: PhoneDisk }).disk.saved();
  const again = new Library(phone(v));
  await again.open();
  assert.deepEqual(again.installed, library.installed);
  assert.deepEqual(again.installed.Big.styles, ["Big", "Plain", "Std"]);
  assert.deepEqual(again.vocabularies, ["Big", "T"]);
  assert.deepEqual(again.readVocabulary("T"), { accept: "Van Til\n", reject: "\n" });
  assert.deepEqual(again.rules("Mine").map((r) => r.name), ["Mine.Avoid", "Mine.Replace"]);
  assert.equal(again.has("Big"), true);
});

test("what is removed on a phone is gone, also from the vault", async () => {
  const v = vault(new Map([["a/data/styles/Std/One.yml", bytes(RULE)], ["a/data/styles/Std2/One.yml", bytes(RULE)], ["a/data/library.json", bytes("{}")]]));
  const disk = phone(v);
  await disk.open();
  assert.deepEqual(disk.list("styles").folders.sort(), ["Std", "Std2"]);
  disk.remove("styles/Std");
  await disk.saved();
  assert.equal(disk.exists("styles/Std"), false);
  assert.deepEqual([...v.files.keys()], ["a/data/styles/Std2/One.yml", "a/data/library.json"]);
});

test("a file that cannot be saved is reported once", async () => {
  const v = vault();
  v.writeBinary = async () => {
    throw new Error("disk full");
  };
  const disk = phone(v);
  disk.write("styles/A/One.yml", RULE);
  await assert.rejects(disk.saved(), /disk full/);
  await disk.saved();
});

test("one file is taken out of a .tar.gz", () => {
  const block = (name: string, body: Uint8Array) => {
    const head = new Uint8Array(512);
    head.set(bytes(name));
    head.set(bytes(`${body.length.toString(8).padStart(11, "0")}\0`), 124);
    const rest = new Uint8Array(Math.ceil(body.length / 512) * 512);
    rest.set(body);
    return [...head, ...rest];
  };
  const tar = gzipSync(new Uint8Array([...block("LICENSE", bytes("x".repeat(700))), ...block("bin/vale", bytes("program")), ...new Uint8Array(1024)]));
  assert.equal(new TextDecoder().decode(fromTarGz(tar, "vale")), "program");
  assert.throws(() => fromTarGz(tar, "other"), /no other/);
});
