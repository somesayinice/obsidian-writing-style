import type { ValeAlert, ValeSeverity } from "./vale.ts";

export interface Mark {
  from: number;
  to: number;
  alert: ValeAlert;
}

const WEIGHT: Record<ValeSeverity, number> = { suggestion: 0, warning: 1, error: 2 };

/**
 * Turns Vale's line and column into offsets in the text.
 *
 * Vale counts whole characters. JavaScript counts an emoji, and anything else
 * outside the basic plane, as two. Without the conversion, every mark after an
 * emoji lands too far to the left.
 */
export function marksFrom(text: string, alerts: ValeAlert[], offset = 0): Mark[] {
  const lines = text.split("\n");
  const starts: number[] = [];
  let at = 0;
  for (const line of lines) {
    starts.push(at);
    at += line.length + 1;
  }

  // Two rules often flag the same words. Keep the one that says the most.
  const best = new Map<string, Mark>();
  for (const alert of alerts) {
    const line = lines[alert.Line - 1];
    const [first, last] = alert.Span ?? [0, 0];
    if (line === undefined || !last) continue;
    const start = unitsBefore(line, first - 1);
    const end = Math.min(line.length, Math.max(unitsBefore(line, last), start + 1));
    if (start >= end) continue;
    const from = offset + starts[alert.Line - 1] + start;
    const to = offset + starts[alert.Line - 1] + end;
    const key = `${from},${to}`;
    const other = best.get(key);
    if (!other || rank(alert) > rank(other.alert)) best.set(key, { from, to, alert });
  }
  return [...best.values()].sort((a, b) => a.from - b.from || b.to - a.to);
}

const rank = (a: ValeAlert) => WEIGHT[a.Severity] * 2 + (fixes(a).length ? 1 : 0);

function unitsBefore(line: string, characters: number): number {
  // Most lines have no such characters, and then the two counts agree.
  if (!/[\uD800-\uDBFF]/.test(line)) return Math.min(characters, line.length);
  let units = 0;
  for (const c of line) {
    if (characters-- <= 0) break;
    units += c.length;
  }
  return units;
}

/** What Vale offers in place of the words. An empty string means: take them out. */
export function fixes(alert: ValeAlert): string[] {
  const { Name, Params } = alert.Action ?? {};
  if (Name === "remove") return [""];
  if (Name === "replace") return (Params ?? []).filter((p) => p.trim()).slice(0, 3);
  return [];
}

/**
 * The stretch around `at` between two headings. Used while you type in a long
 * note, where reading all of it each time would take seconds.
 */
export function sectionAround(text: string, at: number): { from: number; to: number } {
  let from = 0;
  let pos = 0;
  let fence = "";
  for (const line of text.split("\n")) {
    const mark = /^\s*(```+|~~~+)/.exec(line)?.[1];
    if (mark) {
      if (!fence) fence = mark;
      else if (mark[0] === fence[0] && mark.length >= fence.length) fence = "";
    } else if (!fence && /^#{1,6}\s/.test(line) && pos > 0) {
      if (pos > at) return { from, to: pos };
      from = pos;
    }
    pos += line.length + 1;
  }
  return { from, to: text.length };
}

/** The number of lines that the properties at the top of a note take up. */
export function propertyLines(text: string): number {
  if (!/^---[ \t]*\n/.test(text)) return 0;
  const end = /\n(?:---|\.\.\.)[ \t]*(?:\n|$)/.exec(text.slice(3));
  return end ? text.slice(0, 3 + end.index + 1).split("\n").length : 0;
}

/** Some rules judge the whole note, such as a reading grade. They point at nothing. */
export const isAboutNote = (a: ValeAlert): boolean => a.Line === 1 && !a.Match && a.Span?.[0] === 1 && a.Span[1] === 1;
