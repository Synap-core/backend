/**
 * RAW search hits narrowed to ONE project (the command bar on a project's
 * page, frame `search.records` under a project lens, wave 6f5b924c).
 *
 * The index knows no project: a record is filed into one by a
 * `belongs_to_project` relation, with no reindex. So, as the listing rule
 * does (`withoutUnlistableEntityHits`), the hits are kept by THE scope of
 * the bar's lensed reads (`objectScopeOf`, `object-scope.ts`, the one
 * `find.things` draws its objects from):
 *   - a record (`entities` hit): filed in the project; with
 *     `recordsInSpacesOnly`, also of one of `workspaceIds`;
 *   - any other hit (a document, a view, a channel: they are filed in no
 *     project): of one of `workspaceIds`, the project's spaces the caller
 *     reads.
 * Everything else is dropped, never shown under the project's heading.
 *
 * `found` becomes the number of hits kept: the index's total counts the whole
 * floor, which is not the project's.
 *
 * A failed intersect THROWS: hiding every record on a read failure would
 * render as "no results" (empty is not failed).
 */

import {
  objectScopeOf,
  type ObjectScope,
  type ObjectScopeItem,
} from "./object-scope.js";

interface HitLike {
  id: string;
  collection: string;
  document?: unknown;
}

/** A hit as the scope sees it. */
function scopeItemOf(hit: HitLike): ObjectScopeItem {
  const doc = hit.document as
    { id?: unknown; workspaceId?: unknown } | null | undefined;
  return {
    id: typeof doc?.id === "string" ? doc.id : hit.id,
    isRecord: hit.collection === "entities",
    workspaceId: typeof doc?.workspaceId === "string" ? doc.workspaceId : null,
  };
}

export async function withinProjectSearchHits<
  R extends { results: HitLike[]; found: number },
>(response: R, scope: ObjectScope & { projectId: string }): Promise<R> {
  const keep = await objectScopeOf(response.results.map(scopeItemOf), scope);
  const results = response.results.filter((hit) => keep(scopeItemOf(hit)));
  return { ...response, results, found: results.length };
}
