/**
 * The count beside each section of the Display sidebar, from the SAME reads
 * the sections list (each a cached query the section shares):
 *
 *   - Views and boards: `views.adminList` total (the census read, limit 1);
 *   - Pages: `documents.adminListPages` total (limit 1);
 *   - Looks: the kinds with a look of their own (`profiles.list` and
 *     `profiles.kindLooks`, the reads the Looks list shares): what Looks
 *     lists, the kinds Synap's default draws left out (founder, 7 Dec 2026);
 *   - Building blocks: the cells this pod can draw (built-in + custom: what
 *     Cells lists).
 *
 * A section with parts counts the part it opens on (Building blocks: Cells). Single objects has no count door (its list is
 * paged by cursor, with no total) and Renderers is a status, not a list.
 *
 * A count that could not be read is `failed`, drawn as such, never 0; one
 * still loading is `loading`, drawn as nothing.
 */
import { builtInCells } from "../blocks/cells/_lib/cells-model";
import type { DisplayTabKey } from "./display-tabs";
import { splitLooks, type KindLookRow } from "./kind-looks/kind-looks-model";

export type CountRead =
  { state: "loading" } | { state: "failed" } | { state: "counted"; n: number };

/** The shape of a query this reads: its answer, or how it failed. */
export interface QueryLike<T> {
  data?: T;
  isLoading: boolean;
  isError: boolean;
}

function countOf<T>(
  q: QueryLike<T>,
  measure: (data: T) => number | null
): CountRead {
  if (q.isError) return { state: "failed" };
  if (q.data === undefined) return { state: "loading" };
  // An answer this cannot count (a shape it does not know) is not a zero.
  const n = measure(q.data);
  return n === null ? { state: "failed" } : { state: "counted", n };
}

function totalOf(data: unknown): number | null {
  const total = (data as { total?: unknown } | null)?.total;
  return typeof total === "number" && total >= 0 ? total : null;
}

/**
 * How many looks Looks lists: the kinds with a look of their own. A kind
 * whose look is still being read keeps the count loading; a failed read of
 * the kinds or of any page of looks is `failed`, never a smaller number.
 */
export function chosenLookCount(read: {
  profiles: QueryLike<unknown>;
  pagesFailed: boolean;
  rows: readonly Pick<KindLookRow, "look" | "chosenBy">[];
}): CountRead {
  if (read.profiles.isError || read.pagesFailed) return { state: "failed" };
  if (read.profiles.data === undefined) return { state: "loading" };
  if (read.rows.some((r) => r.look === null)) return { state: "loading" };
  // A kind whose look could not be read is listed (never folded into the
  // default), so it is counted: the sidebar and the list say one number.
  return { state: "counted", n: splitLooks(read.rows).listed.length };
}

/** How many cells Cells lists: the built-ins plus the custom rows. */
export function cellCount(data: unknown): number | null {
  if (!Array.isArray(data)) return null;
  return builtInCells().length + data.length;
}

export function displayCounts(reads: {
  views: QueryLike<unknown>;
  pages: QueryLike<unknown>;
  /** Counted by `chosenLookCount`. */
  looks: CountRead;
  cells: QueryLike<unknown>;
}): Record<DisplayTabKey, CountRead> {
  return {
    views: countOf(reads.views, totalOf),
    pages: countOf(reads.pages, totalOf),
    looks: reads.looks,
    blocks: countOf(reads.cells, cellCount),
  };
}
