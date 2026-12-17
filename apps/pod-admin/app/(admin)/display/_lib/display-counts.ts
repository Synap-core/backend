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
 * Every count is the SCOPE's Display was opened in (the whole pod, a space,
 * a project: `display-where.ts`), as its section lists it with no chip set:
 * the doors are asked for that place (`whereInput`), the lists the page
 * filters itself (Looks, Cells) are filtered by it (`whereMatches`).
 *
 * A count that could not be read is `failed`, drawn as such, never 0; one
 * still loading is `loading`, drawn as nothing. A project whose spaces are
 * not read yet keeps the counts it filters itself loading (failed when that
 * read failed).
 */
import { builtInCells } from "../blocks/cells/_lib/cells-model";
import {
  whereMatches,
  whereState,
  type DisplayWhere,
} from "./console/display-where";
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
  rows: readonly (Pick<KindLookRow, "look" | "chosenBy"> & {
    /** Where the kind lives (`KindLookRow.workspaceId`); null = pod-wide. */
    workspaceId?: string | null;
  })[];
  /** The scope's place (`scopeWhere`); none = the whole pod. */
  where?: DisplayWhere;
}): CountRead {
  const where = read.where ?? ALL;
  if (read.profiles.isError || read.pagesFailed) return { state: "failed" };
  if (whereState(where) === "failed") return { state: "failed" };
  if (read.profiles.data === undefined) return { state: "loading" };
  if (whereState(where) === "loading") return { state: "loading" };
  const rows = read.rows.filter((r) =>
    whereMatches(where, r.workspaceId ?? null)
  );
  if (rows.some((r) => r.look === null)) return { state: "loading" };
  // A kind whose look could not be read is listed (never folded into the
  // default), so it is counted: the sidebar and the list say one number.
  return { state: "counted", n: splitLooks(rows).listed.length };
}

const ALL: DisplayWhere = { kind: "all" };

/**
 * How many cells Cells lists in a place (none = the whole pod): the
 * built-ins (pod-wide) plus the custom rows living there.
 */
export function cellCount(
  data: unknown,
  where: DisplayWhere = ALL
): number | null {
  if (!Array.isArray(data)) return null;
  const builtIns = whereMatches(where, null) ? builtInCells().length : 0;
  const custom = data.filter((c) =>
    whereMatches(
      where,
      (c as { workspaceId?: string | null } | null)?.workspaceId ?? null
    )
  ).length;
  return builtIns + custom;
}

export function displayCounts(reads: {
  /** Read for the scope's place (`whereInput`). */
  views: QueryLike<unknown>;
  /** Read for the scope's place (`whereInput`). */
  pages: QueryLike<unknown>;
  /** Counted by `chosenLookCount`, in the scope's place. */
  looks: CountRead;
  cells: QueryLike<unknown>;
  /** The scope's place (`scopeWhere`); none = the whole pod. */
  where?: DisplayWhere;
}): Record<DisplayTabKey, CountRead> {
  const where = reads.where ?? ALL;
  const state = whereState(where);
  return {
    views: countOf(reads.views, totalOf),
    pages: countOf(reads.pages, totalOf),
    looks: reads.looks,
    blocks:
      state === "ready"
        ? countOf(reads.cells, (data) => cellCount(data, where))
        : { state },
  };
}
