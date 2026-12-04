/**
 * A TEXT PAIR: an object whose one text IS the object (wave 7 slice 1b,
 * design fe9803a4). A rule or a skill is its instruction text: an edit to it
 * is drawn like a Markdown document's, the text itself in the proposed frame
 * with its changes inline. Unlike a document, both sides ride the request's
 * own row (`review.changes`, path `body`: `before` read by the pod while it is
 * to decide), so nothing is read live.
 *
 * The rules here are which field holds that text, how its front matter reads,
 * and what the frame's corner mark says. The line-by-line diff itself is each
 * surface's (`@synap-core/markdown-core/diff`): this package depends on
 * nothing, so it only counts the runs of a diff it is given. Pure. Moved from
 * pod admin (`document-layer-model.ts`) on 4 Dec 2026.
 */

import type { ObjectLayerOp } from "./object.js";

/** Which field holds the text that IS the object, per kind. */
const OBJECT_TEXT_PATH: Readonly<Record<string, string>> = {
  skill: "body",
};

/**
 * What runs, when a request carries it: a code skill or a card is its code,
 * read line by line first, and its `body` stays one field beside it.
 */
const RUNNABLE_PATHS: ReadonlySet<string> = new Set(["code", "rendererSource"]);

/**
 * The request's field that is the object's own text (an instruction skill's
 * or a rule's `body`), or null: another kind, or a request carrying code.
 */
export function objectTextPath(
  kind: string | null | undefined,
  changes: readonly { path: string }[] | undefined
): string | null {
  const path = kind ? OBJECT_TEXT_PATH[kind] : undefined;
  if (!path) return null;
  return (changes ?? []).some((c) => RUNNABLE_PATHS.has(c.path)) ? null : path;
}

/** The kind's text is the object: read whole, and before any other field. */
export function textIsObject(kind: string | null | undefined): boolean {
  return !!kind && kind in OBJECT_TEXT_PATH;
}

/**
 * A rule's YAML front matter (`---` … `---` opening the text) drawn as the
 * code it is: read as Markdown, its `---` became a rule line and a heading
 * and its globs turned bold.
 */
export function fenceFrontMatter(text: string): string {
  const m = /^\uFEFF?---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(
    text
  );
  if (!m) return text;
  const rest = text.slice(m[0].length).replace(/^\s*\n/, "");
  return `\`\`\`yaml\n${m[1]}\n\`\`\`\n${rest ? `\n${rest}` : ""}`;
}

/** How many places a text changes: each run of changed blocks is one. */
export function changeRuns(lines: readonly { op: string }[]): number {
  let runs = 0;
  let inRun = false;
  for (const line of lines) {
    const changed = line.op !== "same";
    if (changed && !inRun) runs += 1;
    inRun = changed;
  }
  return runs;
}

/**
 * The layer a record carrying its text is drawn as: a create's text is new,
 * an update with both sides is its changes, an update known only by its new
 * text is a new version. Null when the record carries no text.
 */
export function recordTextLayer(record: {
  op: "create" | "update" | "delete";
  body?: string;
  bodyChange?: { lines: readonly { op: string }[] };
}): ObjectLayerOp | null {
  if (record.bodyChange) {
    return { op: "update", changes: changeRuns(record.bodyChange.lines) };
  }
  if (record.body === undefined) return null;
  return record.op === "create" ? { op: "create" } : { op: "replace" };
}
