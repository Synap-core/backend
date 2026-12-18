/**
 * RAW search hits narrowed to ONE project (the command bar on a project's
 * page, frame `search.records` under a project lens, wave 6f5b924c).
 *
 * The index knows no project: a record is filed into one by a
 * `belongs_to_project` relation, with no reindex. So, as the listing rule
 * does (`withoutUnlistableEntityHits`), the project is ONE database
 * intersect over the page's entity ids, through THE project lens predicate
 * (`projectLensWhere`), never a second one.
 *
 * What is kept:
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

import { db, and, inArray } from "@synap/database";
import { entities } from "@synap/database/schema";
import { isUuid } from "@synap-core/types/property-render";
import { projectLensWhere } from "../../utils/project-scope.js";

interface HitLike {
  id: string;
  collection: string;
  document?: unknown;
}

function entityIdOf(hit: HitLike): string {
  const doc = hit.document as { id?: unknown } | null | undefined;
  return typeof doc?.id === "string" ? doc.id : hit.id;
}

function spaceOf(hit: HitLike): string | null {
  const doc = hit.document as { workspaceId?: unknown } | null | undefined;
  return typeof doc?.workspaceId === "string" ? doc.workspaceId : null;
}

export async function withinProjectSearchHits<
  R extends { results: HitLike[]; found: number },
>(
  response: R,
  opts: {
    projectId: string;
    /** The project's spaces the caller reads. */
    workspaceIds: readonly string[];
    /** A key bound to a space or granted some: records of those spaces only. */
    recordsInSpacesOnly: boolean;
  }
): Promise<R> {
  const spaces = new Set(opts.workspaceIds);
  const entityIds = [
    ...new Set(
      response.results
        .filter((r) => r.collection === "entities")
        .map(entityIdOf)
        .filter((id) => isUuid(id))
    ),
  ];
  const filed =
    entityIds.length === 0
      ? []
      : await db
          .select({ id: entities.id })
          .from(entities)
          .where(
            and(
              inArray(entities.id, entityIds),
              projectLensWhere(entities.id, opts.projectId)
            )
          );
  const inProject = new Set(filed.map((r) => r.id));
  const results = response.results.filter((hit) => {
    const space = spaceOf(hit);
    if (hit.collection === "entities") {
      if (!inProject.has(entityIdOf(hit))) return false;
      return !opts.recordsInSpacesOnly || (space !== null && spaces.has(space));
    }
    return space !== null && spaces.has(space);
  });
  return { ...response, results, found: results.length };
}
