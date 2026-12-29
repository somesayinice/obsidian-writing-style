import assert from "node:assert/strict";
import { test } from "node:test";
import { fixes, marksFrom, sectionAround } from "../src/text.ts";
import { environment, newer, type ValeAlert } from "../src/vale.ts";

const alert = (Line: number, Span: number[], more: Partial<ValeAlert> = {}): ValeAlert => ({ Line, Span, Check: "a.b", Link: "", Message: "", Match: "", Severity: "warning", ...more });

test("marks land on the words, also after emoji and Hebrew", () => {
  const text = "One very.\n😀 The café was very quiet.\nשָׁלוֹם is very odd.";
  const m = marksFrom(text, [alert(1, [5, 8]), alert(2, [16, 19]), alert(3, [12, 15])]);
  assert.deepEqual(m.map((x) => text.slice(x.from, x.to)), ["very", "very", "very"]);
});

test("one mark for two rules on the same words: the graver one, then the one with a fix", () => {
  const fix = { Action: { Name: "replace", Params: ["to"] } };
  const m = marksFrom("in order to", [alert(1, [1, 11]), alert(1, [1, 11], { ...fix, Check: "with.fix" }), alert(1, [1, 11], { Severity: "suggestion" })]);
  assert.deepEqual(m.map((x) => x.alert.Check), ["with.fix"]);
});

test("alerts that point nowhere are dropped", () => {
  assert.deepEqual(marksFrom("Short.", [alert(9, [1, 2]), alert(1, [0, 0]), alert(1, [40, 44])]), []);
});

test("fixes", () => {
  assert.deepEqual(fixes(alert(1, [1, 1], { Action: { Name: "", Params: null } })), []);
  assert.deepEqual(fixes(alert(1, [1, 1], { Action: { Name: "remove", Params: null } })), [""]);
});

test("a section ends at a heading, but not at a # inside code", () => {
  const text = "# A\none\n```sh\n# not a heading\n```\ntwo\n## B\nthree";
  const s = sectionAround(text, text.indexOf("two"));
  assert.equal(text.slice(s.from, s.to), text.slice(0, text.indexOf("## B")));
  const b = sectionAround(text, text.length);
  assert.equal(text.slice(b.from, b.to), "## B\nthree");
});

test("on Windows, the path keeps its own key and separator", () => {
  const env = environment({ Path: "C:\\Tools\\vale", LOCALAPPDATA: "C:\\L", ProgramData: "C:\\ProgramData" }, "win32");
  assert.equal(env.PATH, undefined);
  assert.equal(env.Path!.split(";")[0], "C:\\Tools\\vale");
  assert.equal(env.Path!.split(";").length, 4);
});

test("versions compare by number, not by letter", () => {
  assert.equal(newer("3.10.0", "3.9.9"), true);
  assert.equal(newer("1.3.2", "3.33.2"), false);
  assert.equal(newer("3.0", "3.0.0"), false);
});
