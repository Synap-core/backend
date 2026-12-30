/**
 * The strict reading every hand-edited structure goes through (a deck, a
 * page): what it does not know is a problem, never dropped, and what comes
 * back holds only declared fields.
 */

import { safeHref } from "../made-page/escape.js";
import {
  LINE_KINDS,
  TEXT_ALIGNS,
  TEXT_MARKS,
  type TableText,
  type TextLine,
  type TextRun,
  type TextSource,
} from "./text.js";

export const FAR = 10_000;
export const MAX_LINES = 500;
export const MAX_RUNS = 500;
export const MAX_CELLS = 40;

/** What was read is not what it says it is. */
export class Problem extends Error {}
export const fail = (problem: string): never => {
  throw new Problem(problem);
};

export type Raw = Record<string, unknown>;

export function record(
  value: unknown,
  what: string,
  fields: readonly string[]
): Raw {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    return fail(`${what} is not an object.`);
  const unknown = Object.keys(value).find((k) => !fields.includes(k));
  if (unknown !== undefined) return fail(`${what} has no field "${unknown}".`);
  return value as Raw;
}

export function list(value: unknown, what: string, max: number): unknown[] {
  if (!Array.isArray(value)) return fail(`${what} is not a list.`);
  if (value.length > max) return fail(`${what} holds more than ${max}.`);
  return value;
}

export function words(value: unknown, what: string, max: number): string {
  if (typeof value !== "string") return fail(`${what} is not text.`);
  if (value.length > max) return fail(`${what} is too long.`);
  // Controls have no place on a slide; a break and a tab do.
  return [...value]
    .filter((c) => c >= " " || c === "\n" || c === "\t")
    .join("");
}

export function number(
  value: unknown,
  what: string,
  min: number,
  max: number
): number {
  if (typeof value !== "number" || !Number.isFinite(value))
    return fail(`${what} is not a number.`);
  if (value < min || value > max)
    return fail(`${what} is not between ${min} and ${max}.`);
  return Math.round(value * 10) / 10;
}

export function oneOf<T extends string>(
  value: unknown,
  what: string,
  options: readonly T[]
): T {
  return options.includes(value as T)
    ? (value as T)
    : fail(`${what} is none of ${options.join(", ")}.`);
}

/** What a slide or an object may be called. */
export const isId = (value: string): boolean =>
  /^[A-Za-z0-9_-]{1,64}$/.test(value);

export function id(value: unknown, what: string, taken: Set<string>): string {
  if (typeof value !== "string" || !isId(value))
    return fail(`${what} has no usable id.`);
  if (taken.has(value)) return fail(`Two things have the id "${value}".`);
  taken.add(value);
  return value;
}

export function readRuns(value: unknown, what: string): TextRun[] {
  return list(value, what, MAX_RUNS).map((raw) => {
    const r = record(raw, what, ["text", "href", ...TEXT_MARKS]);
    const run: TextRun = { text: words(r.text, what, 50_000) };
    for (const mark of TEXT_MARKS) if (r[mark] === true) run[mark] = true;
    if (r.href !== undefined) {
      // A refused address loses the link, never the words.
      const href = safeHref(words(r.href, what, 4_000));
      if (href !== null) run.href = href;
    }
    return run;
  });
}

export function readLine(raw: unknown): TextLine {
  const l = record(raw, "A line", ["kind", "runs", "level", "bare", "number"]);
  const line: TextLine = {
    kind: oneOf(l.kind, "A line's kind", LINE_KINDS),
    runs: readRuns(l.runs, "A line"),
  };
  if (line.kind === "ul" || line.kind === "ol") {
    if (l.level !== undefined)
      line.level = Math.round(number(l.level, "A line's level", 0, 3));
    if (l.bare === true) line.bare = true;
    if (line.kind === "ol" && l.number !== undefined)
      line.number = Math.round(number(l.number, "A line's number", -FAR, 1e9));
  }
  return line;
}

export function readSource(raw: unknown): TextSource {
  const s = record(raw, "A source", ["section", "part", "index", "edited"]);
  return {
    section: words(s.section, "A source", 300),
    part: oneOf(s.part, "A source's part", ["title", "body"] as const),
    index: Math.round(number(s.index, "A source's index", 0, 1_000)),
    ...(s.edited === true ? { edited: true as const } : {}),
  };
}

/** A table's words; `align` has one side per column. */
export function readTable(o: Raw): TableText {
  return {
    align: list(o.align, "A table's columns", MAX_CELLS).map((a) =>
      a === null ? null : oneOf(a, "A column's side", TEXT_ALIGNS)
    ),
    rows: list(o.rows, "A table", MAX_LINES).map((row) =>
      list(row, "A row", MAX_CELLS).map((cell) => readRuns(cell, "A cell"))
    ),
  };
}
