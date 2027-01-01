/**
 * What the version column draws (`version-column.tsx`): which of a document's
 * versions stand as circles, and what kind of circle each is. Pure: the line
 * comes from `versionsModel`, oldest first.
 *
 * Up to `COLUMN_MARKS` versions all show. With more, the newest `COLUMN_MARKS`
 * show and "All N" opens the drawer that lists them all. The version the page
 * reads is never left behind that fold: it takes the oldest shown place.
 */

import type { LineMark } from "./versions-model";

/** Circles the column shows before the rest go behind "All N". */
export const COLUMN_MARKS = 5;

/** A version of the line (the gap that stands for unread rows is no circle). */
export type ColumnVersion = Exclude<LineMark, { kind: "gap" }>;

/**
 * Release: a filled circle. Agent: a small dot in the AI colour (an agent's
 * draft). Draft: a hollow circle (a person's, or the pod's checkpoint).
 */
export type ColumnTone = "release" | "agent" | "draft";

export function columnTone(mark: ColumnVersion): ColumnTone {
  if (mark.kind === "release") return "release";
  return mark.actor.kind === "agent" ? "agent" : "draft";
}

export interface ColumnMarks {
  shown: ColumnVersion[];
  /** Every version the line holds. */
  total: number;
  /** Some are behind "All N". */
  capped: boolean;
}

export function columnMarks(
  line: readonly LineMark[],
  readId: string | null
): ColumnMarks {
  const all = line.filter((m): m is ColumnVersion => m.kind !== "gap");
  if (all.length <= COLUMN_MARKS)
    return { shown: all, total: all.length, capped: false };
  const tail = all.slice(-COLUMN_MARKS);
  const read = readId === null ? undefined : all.find((m) => m.id === readId);
  const shown = read && !tail.includes(read) ? [read, ...tail.slice(1)] : tail;
  return { shown, total: all.length, capped: true };
}
