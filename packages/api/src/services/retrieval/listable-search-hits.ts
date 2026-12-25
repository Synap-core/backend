/**
 * The listing rule for RAW search hits (FB1020 B5), over the hits the caller
 * may read (`withinReadFloor`, readable-search-hits.ts, applied here first).
 *
 * Typesense knows nothing of probe rows or sample (demo) projects: a project
 * is flagged, or a record filed into one, without any reindex. So every door
 * that hands raw `entities` hits to a person passes them through the SAME
 * predicate the database listing doors use (`listableEntityWhere`), as one
 * database intersect over the page's entity ids. View hits pass the rule of a
 * list of views (`extensions/hidden.ts`): one an extension that is off hides
 * is dropped. Every other hit passes through untouched.
 *
 * `found` is Typesense's total BEFORE this filter; it is reduced by the hits
 * dropped from this page, so it counts this page's drops and is approximate
 * beyond it — `hiddenFromListing` says how many this page dropped.
 *
 * A failed intersect THROWS: hiding every hit on a read failure would render
 * as "no results" (empty ≠ failed).
 */

import {
  db,
  and,
  inArray,
  listableEntityWhere,
  loadFacetSlugsBatch,
} from "@synap/database";
import { entities } from "@synap/database/schema";
import { hiddenViewIdsAmong } from "../extensions/hidden.js";
import { isUuid } from "@synap-core/types/property-render";
import type { Principal } from "../../access/door.js";
import { resolveFacetVisibilityScope } from "../../utils/workspace-membership.js";
import {
  rowIdOf,
  withinReadFloor,
  type HitLike,
} from "./readable-search-hits.js";

/**
 * Drop the hits `principal` does not read, then the ones no list shows: probe
 * and demo rows, and hidden views.
 */
export async function withoutUnlistableEntityHits<
  R extends { results: HitLike[]; found: number },
>(
  raw: R,
  principal: Principal,
  opts: {
    projectLens?: string | null;
    /** The roles the search was narrowed to. */
    facetSlugs?: string[];
  } = {}
): Promise<R & { hiddenFromListing?: number }> {
  const response = await wearingARoleTheySee(
    await withinReadFloor(raw, principal),
    principal,
    opts.facetSlugs
  );
  const entityIds = [
    ...new Set(
      response.results.filter((r) => r.collection === "entities").map(rowIdOf)
    ),
  ];
  const viewIds = [
    ...new Set(
      response.results.filter((r) => r.collection === "views").map(rowIdOf)
    ),
  ].filter((id) => isUuid(id));
  if (entityIds.length === 0 && viewIds.length === 0) return response;
  const hiddenViews = await hiddenViewIdsAmong(viewIds);

  // A hit whose id is not a uuid names no `entities` row: not listable (and
  // a non-uuid in the IN list would fail the whole read).
  const candidates = entityIds.filter((id) => isUuid(id));
  const listable =
    candidates.length === 0
      ? []
      : await db
          .select({ id: entities.id })
          .from(entities)
          .where(
            and(
              inArray(entities.id, candidates),
              listableEntityWhere({ projectLens: opts.projectLens })
            )
          );
  const keep = new Set(listable.map((r) => r.id));
  const results = response.results.filter(
    (r) =>
      (r.collection !== "entities" || keep.has(rowIdOf(r))) &&
      (r.collection !== "views" || !hiddenViews.has(rowIdOf(r)))
  );
  const hidden = response.results.length - results.length;
  if (hidden === 0) return response;
  return {
    ...response,
    results,
    found: Math.max(0, response.found - hidden),
    hiddenFromListing: hidden,
  };
}

/**
 * A search narrowed to roles keeps a record only for a role the reader sees on
 * it now: the index matches every role a record wore when it was indexed. When
 * a hit goes, the engine's total is not the reader's: `found` is this page's.
 */
async function wearingARoleTheySee<
  R extends { results: HitLike[]; found: number },
>(response: R, principal: Principal, facetSlugs?: string[]): Promise<R> {
  if (!facetSlugs?.length || !principal.userId) return response;
  const ids = response.results
    .filter((r) => r.collection === "entities")
    .map(rowIdOf);
  if (ids.length === 0) return response;
  const seen = await loadFacetSlugsBatch(
    db,
    ids,
    await resolveFacetVisibilityScope(principal.userId)
  );
  const results = response.results.filter(
    (r) =>
      r.collection !== "entities" ||
      seen.get(rowIdOf(r))?.some((slug) => facetSlugs.includes(slug))
  );
  return results.length === response.results.length
    ? response
    : { ...response, results, found: results.length };
}
