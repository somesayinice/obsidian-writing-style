import assert from "node:assert/strict";
import { test } from "node:test";
import { type ConfigInput, buildConfig, listRules, readPackageConfig, safeName } from "../src/config.ts";
import { coversMarkdown, parseIni } from "../src/ini.ts";
import { webAddress } from "../src/library.ts";
import { isAboutNote, propertyLines } from "../src/text.ts";

const skip = { quotes: false, quoted: false, headings: false, lists: false, tables: false, obsidian: false, patterns: [] };
const has = (styles: string[], suggested = styles, more = {}) => ({ styles, suggested, vocabularies: [], entries: [], ...more });
const base: ConfigInput = {
  sources: [{ id: "write-good", kind: "library", on: true }],
  installed: { "write-good": has(["write-good"]) },
  minAlertLevel: "suggestion",
  vocabularies: [],
  spelling: false,
  repetition: false,
  skip,
  rules: {},
  extra: ""
};
const ini = (more: Partial<ConfigInput>) => parseIni(buildConfig({ ...base, ...more }).ini);
const main = (more: Partial<ConfigInput>) => Object.fromEntries(ini(more).sections[0].entries.map((e) => [e.key, e.value]));
const top = (more: Partial<ConfigInput>) => Object.fromEntries(ini(more).top.map((e) => [e.key, e.value]));

test("one section, and only the styles that are on", () => {
  assert.equal(buildConfig(base).ini, "StylesPath = styles\nMinAlertLevel = suggestion\n\n[*.md]\nBasedOnStyles = write-good\n");
  assert.equal(main({ sources: [{ id: "write-good", kind: "library", on: false }] }).BasedOnStyles, "");
});

test("a bundle uses what it suggests, until the writer chooses", () => {
  const installed = { Fiction: has(["Fiction", "Leonard", "Strunk"], ["Fiction"]) };
  assert.equal(main({ sources: [{ id: "Fiction", kind: "library", on: true }], installed }).BasedOnStyles, "Fiction");
  assert.equal(main({ sources: [{ id: "Fiction", kind: "library", on: true, parts: ["Leonard", "Gone"] }], installed }).BasedOnStyles, "Leonard");
});

test("a package keeps its rule settings but cannot change the rest", () => {
  const read = readPackageConfig(["MinAlertLevel = error\nVocab = Terms\n[*.{md,txt}]\nBasedOnStyles = A, Other\nA.Rule = NO\nTokenIgnores = (x), \\\n (y)\n[*.adoc]\nA.Two = NO"], ["A", "B"]);
  assert.deepEqual(read, { suggested: ["A"], vocabularies: ["Terms"], entries: [{ key: "A.Rule", value: "NO" }, { key: "TokenIgnores", value: "(x), (y)" }] });
});

test("vocabularies turn on the checks that use them, without spelling", () => {
  const m = main({ vocabularies: ["Mine"] });
  assert.equal(m.BasedOnStyles, "write-good, Vale");
  assert.equal(m["Vale.Spelling"], "NO");
  assert.equal(top({ vocabularies: ["Mine"] }).Vocab, "Mine");
});

test("extra lines are merged, and win", () => {
  const extra = "Vocab = Two\nMinAlertLevel = error\nLang = es\nwrite-good.Weasel = error\nPackages = X\nnonsense\n\n[*]\nBasedOnStyles = Vale\nwrite-good.Passive = NO\nTokenIgnores = (a)\n[formats]\nqmd = md";
  const { ini: text, problems } = buildConfig({ ...base, vocabularies: ["Mine"], rules: { "write-good.Weasel": "off" }, extra });
  const p = parseIni(text);
  const t = Object.fromEntries(p.top.map((e) => [e.key, e.value]));
  const m = Object.fromEntries(p.sections[0].entries.map((e) => [e.key, e.value]));
  assert.deepEqual([t.Vocab, t.MinAlertLevel, t.Lang, t.Packages], ["Mine, Two", "error", "es", undefined]);
  assert.deepEqual([m.BasedOnStyles, m["write-good.Weasel"], m["write-good.Passive"], m.TokenIgnores], ["write-good, Vale", "error", "NO", "(a)"]);
  assert.equal(p.sections[1].name, "formats");
  assert.equal(problems.length, 2);
});

test("word lists become rules", () => {
  const files = listRules({ level: "warning", lines: "impact*\nat the end of the day\nutilize = use\nin order to -> to\nC++\n# a note\n" });
  assert.match(files["Avoid.yml"], /- "impact\\\\w\*"\n {2}- "at\\\\s\+the/);
  assert.match(files["AvoidSymbols.yml"], /nonword: true\ntokens:\n {2}- "C\\\\\+\\\\\+"/);
  assert.match(files["Replace.yml"], /"utilize": "use"\n {2}"in\\\\s\+order\\\\s\+to": "to"/);
  assert.deepEqual(Object.keys(listRules({ level: "error", lines: "x = y" })), ["Replace.yml"]);
});

test("names, addresses and sections", () => {
  assert.equal(safeName("  My own words! "), "My-own-words");
  assert.deepEqual(webAddress("https://github.com/a/b/tree/main/vale/styles"), { url: "https://github.com/a/b/archive/main.zip", name: "b", inside: "vale/styles", strip: true });
  assert.equal(webAddress("https://github.com/a/b.git").url, "https://github.com/a/b/archive/HEAD.zip");
  assert.throws(() => webAddress("http://x.org/a.zip"), /https/);
  assert.throws(() => webAddress("https://x.org/page"), /\.zip/);
  assert.deepEqual(["*", "*.md", "*.{adoc,md}", "*.adoc", "formats"].map(coversMarkdown), [true, true, true, false, false]);
});

test("properties and whole-note advice are told apart from the text", () => {
  assert.equal(propertyLines("---\ntitle: very\n---\nText"), 3);
  assert.equal(propertyLines("Text\n---\nmore\n---\n"), 0);
  const a = { Line: 1, Span: [1, 1], Check: "R.G", Link: "", Message: "", Severity: "warning" as const };
  assert.deepEqual([isAboutNote({ ...a, Match: "" }), isAboutNote({ ...a, Match: "I" })], [true, false]);
});
