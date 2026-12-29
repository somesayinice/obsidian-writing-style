// Points the plugin at a release of Vale: the version, the sizes, the checksums
// from the release itself, and the loader that belongs to the browser build.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";

const version = process.argv[2]?.replace(/^v/, "");
if (!/^\d+\.\d+\.\d+$/.test(version ?? "")) throw new Error("Give a version, such as 3.33.2");
const base = `https://github.com/vale-cli/vale/releases/download/v${version}/`;
const FILES = {
  "win32-x64": `vale_${version}_Windows_64-bit.zip`,
  "win32-arm64": `vale_${version}_Windows_arm64.zip`,
  "darwin-x64": `vale_${version}_macOS_64-bit.tar.gz`,
  "darwin-arm64": `vale_${version}_macOS_arm64.tar.gz`,
  "linux-x64": `vale_${version}_Linux_64-bit.tar.gz`,
  "linux-arm64": `vale_${version}_Linux_arm64.tar.gz`,
  mobile: `vale_${version}_wasm_min.tar.gz`
};
// curl, because it follows the proxy settings of the computer.
const get = (file) => execFileSync("curl", ["-sfL", base + file], { maxBuffer: 1e9 });

const sums = new Map(
  get(`vale_${version}_checksums.txt`)
    .toString()
    .trim()
    .split("\n")
    .map((l) => l.split(/\s+/).reverse())
);
const rows = Object.entries(FILES).map(([key, file]) => {
  const data = get(file);
  const sha256 = createHash("sha256").update(data).digest("hex");
  if (sha256 !== sums.get(file)) throw new Error(`${file} does not match the checksum of the release`);
  if (key === "mobile") writeFileSync("vendor/wasm_exec.js", execFileSync("tar", ["xzOf", "-", "wasm_exec.js"], { input: data }));
  return `  ${/-/.test(key) ? `"${key}"` : key}: { file: "${file}", bytes: ${data.length}, sha256: "${sha256}" }`;
});

const path = "src/release.ts";
const source = readFileSync(path, "utf8")
  .replace(/VERSION = ".*"/, `VERSION = "${version}"`)
  .replace(/(DOWNLOADS[^=]*= )\{[^]*\};/, `$1{\n${rows.join(",\n")}\n};`);
writeFileSync(path, source);
console.log(`The plugin now installs Vale ${version}. Run the tests before you release it.`);
