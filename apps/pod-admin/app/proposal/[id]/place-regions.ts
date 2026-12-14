/**
 * A document edit drawn on the WHOLE document (wave 7, design fe9803a4 §2.3):
 * the regions a request changes (`documentChanges`, the payload's `preview`)
 * placed inside the document as the viewer reads it now, so the reviewer sees
 * the document itself with the changes where they happen, not a list of cut
 * regions.
 *
 *   still to decide (and rejected, withdrawn…)  the live body is the BEFORE:
 *        each region's `before` is found in it and swapped for its `after`.
 *   applied                                     the live body is the AFTER:
 *        each region's `after` is found in it (what landed), its `before`
 *        put back to draw the change.
 *
 * A region that cannot be placed is never dropped:
 *   drifted  a line of the text it was asked against is no longer in the
 *            document: the document changed since it was asked;
 *   apart    every line is still there, but not as one run (or it overlaps
 *            another region): drawn on its own, with no drift claim.
 * An addition (nothing before: a new section) is placed at the end, where the
 * pod appends one. Pure; the page reads the live body and passes it in.
 */

import {
  hasChanges,
  textChanges,
  type DocumentChange,
  type TextChange,
} from "../../_lib/object/content/document-changes-model";

/** Which side of the change the live body is. */
export type RegionAnchor = "before" | "after";

export interface PlacedRegions {
  /** The whole document with every placed region marked in it. */
  whole: TextChange;
  /** How many regions are marked in `whole`. */
  placed: number;
  /** Regions whose text changed since the request was made. */
  drifted: DocumentChange[];
  /** Regions still there, but not placeable as one run: drawn on their own. */
  apart: DocumentChange[];
}

interface Edit {
  start: number;
  end: number;
  text: string;
}

/** Each non-blank line of `text` is somewhere in `body`. */
function linesPresent(text: string, body: string): boolean {
  const lines = new Set(body.split("\n").map((l) => l.trim()));
  return text
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l !== "")
    .every((l) => lines.has(l));
}

function overlaps(edits: readonly Edit[], start: number, end: number) {
  return edits.some((e) => start < e.end && e.start < end);
}

export function placeRegions(input: {
  live: string;
  regions: readonly DocumentChange[];
  anchor: RegionAnchor;
}): PlacedRegions {
  const { live, regions, anchor } = input;
  const edits: Edit[] = [];
  const drifted: DocumentChange[] = [];
  const apart: DocumentChange[] = [];
  let placed = 0;

  for (const region of regions) {
    const needle = (anchor === "before" ? region.before : region.after).trim();
    const other = (anchor === "before" ? region.after : region.before).trim();
    if (needle === "") {
      if (anchor === "before") {
        // An addition: the pod appends a new section at the end.
        edits.push({
          start: live.length,
          end: live.length,
          text: `${live.trim() === "" ? "" : "\n\n"}${other}\n`,
        });
        placed += 1;
      } else {
        // An applied removal: nothing left to find it by.
        apart.push(region);
      }
      continue;
    }
    const at = live.indexOf(needle);
    const end = at + needle.length;
    if (at === -1 || overlaps(edits, at, end)) {
      (linesPresent(needle, live) ? apart : drifted).push(region);
      continue;
    }
    edits.push({ start: at, end, text: other });
    placed += 1;
  }

  let otherSide = "";
  let cursor = 0;
  for (const e of [...edits].sort((a, b) => a.start - b.start)) {
    otherSide += live.slice(cursor, e.start) + e.text;
    cursor = e.end;
  }
  otherSide += live.slice(cursor);

  const before = anchor === "before" ? live : otherSide;
  const after = anchor === "before" ? otherSide : live;
  return {
    whole: { before, after, lines: textChanges(before, after) },
    placed,
    drifted,
    apart,
  };
}

/** True when the placed document marks at least one change. */
export function wholeHasChanges(placed: PlacedRegions): boolean {
  return placed.placed > 0 && hasChanges(placed.whole.lines);
}

/** The live document as the viewer could read it. */
export type LiveDocument =
  | { kind: "loading" }
  | {
      kind: "ready";
      content: string;
      type: string | null;
      /** Its `contentRevision`: what an edit's `baseRevision` names. */
      revision: number | null;
    }
  /** The pod would not show it to this viewer (NOT_FOUND, FORBIDDEN). */
  | { kind: "hidden" }
  /** The read failed for another reason: say so, offer to read again. */
  | { kind: "error" };

/**
 * A `documents.get` answer as the layer reads it. A refusal and a failure are
 * different facts: one is "you can't open this document", the other "it
 * could not be read, try again"; neither is "nothing changed".
 */
export function liveDocument(read: {
  isLoading: boolean;
  error: unknown;
  data: unknown;
}): LiveDocument {
  if (read.error) {
    const code = (read.error as { data?: { code?: unknown } | null }).data
      ?.code;
    return code === "NOT_FOUND" || code === "FORBIDDEN"
      ? { kind: "hidden" }
      : { kind: "error" };
  }
  if (read.isLoading) return { kind: "loading" };
  const data = read.data as
    | {
        document?: { type?: unknown; contentRevision?: unknown } | null;
        content?: unknown;
      }
    | null
    | undefined;
  if (!data || typeof data.content !== "string") return { kind: "error" };
  const type = data.document?.type;
  const revision = data.document?.contentRevision;
  return {
    kind: "ready",
    content: data.content,
    type: typeof type === "string" ? type : null,
    revision: typeof revision === "number" ? revision : null,
  };
}
