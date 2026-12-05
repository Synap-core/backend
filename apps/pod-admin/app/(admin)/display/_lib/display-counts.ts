/**
 * The count beside each section of the Display sidebar, from the SAME reads
 * the sections list (each a cached query the section shares):
 *
 *   - Views and boards: `views.adminList` total (the census read, limit 1);
 *   - Pages: `documents.adminListPages` total (limit 1);
 *   - Looks: the kinds whose look is chosen here (`profiles.list`, roles
 *     left out, one per slug: what Each kind lists);
 *   - Building blocks: the cells this pod can draw (built-in + custom: what
 *     Cells lists).
 *
 * A section with parts counts the part it opens on (Looks: Each kind;
 * Building blocks: Cells). Single objects has no count door (its list is
 * paged by cursor, with no total) and Renderers is a status, not a list.
 *
 * A count that could not be read is `failed`, drawn as such, never 0; one
 * still loading is `loading`, drawn as nothing.
 */
import { builtInCells } from "../blocks/cells/_lib/cells-model";
import type { DisplayTabKey } from "./display-tabs";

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

/** How many kinds Each kind lists: profiles that are not roles, one per slug. */
export function kindCount(data: unknown): number | null {
  const profiles = (data as { profiles?: unknown } | null)?.profiles;
  if (!Array.isArray(profiles)) return null;
  const slugs = new Set<string>();
  type ProfileLike = { slug?: unknown; profileKind?: unknown };
  for (const p of profiles as ProfileLike[]) {
    if (p.profileKind === "role" || typeof p.slug !== "string") continue;
    slugs.add(p.slug);
  }
  return slugs.size;
}

/** How many cells Cells lists: the built-ins plus the custom rows. */
export function cellCount(data: unknown): number | null {
  if (!Array.isArray(data)) return null;
  return builtInCells().length + data.length;
}

export function displayCounts(reads: {
  views: QueryLike<unknown>;
  pages: QueryLike<unknown>;
  profiles: QueryLike<unknown>;
  cells: QueryLike<unknown>;
}): Record<DisplayTabKey, CountRead> {
  return {
    views: countOf(reads.views, totalOf),
    pages: countOf(reads.pages, totalOf),
    looks: countOf(reads.profiles, kindCount),
    blocks: countOf(reads.cells, cellCount),
  };
}
