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
 * What is kept (`projectScopeOf`, shared with `find.things`):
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

/** One thing a palette read narrows to a project, with its space. */
export interface ProjectScopeItem {
  id: string;
  /** A record (an `entities` row): filed in a project, or not. */
  isRecord: boolean;
  workspaceId: string | null;
}

export interface ProjectScope {
  projectId: string;
  /** The project's spaces the caller reads. */
  workspaceIds: readonly string[];
  /** A key bound to a space or granted some: records of those spaces only. */
  recordsInSpacesOnly: boolean;
}

/**
 * THE project scope of the command bar's reads on a project's page
 * (`search.records` hits and `find.things` objects, so the two cannot
 * drift): a record filed in the project (with `recordsInSpacesOnly`, also of
 * one of its spaces); anything else of one of `workspaceIds` (an object of
 * no space is not the project's). ONE intersect over the records' ids.
 */
export async function projectScopeOf(
  items: readonly ProjectScopeItem[],
  scope: ProjectScope
): Promise<(item: ProjectScopeItem) => boolean> {
  const spaces = new Set(scope.workspaceIds);
  const recordIds = [
    ...new Set(
      items
        .filter((item) => item.isRecord)
        .map((item) => item.id)
        .filter((id) => isUuid(id))
    ),
  ];
  const filed =
    recordIds.length === 0
      ? []
      : await db
          .select({ id: entities.id })
          .from(entities)
          .where(
            and(
              inArray(entities.id, recordIds),
              projectLensWhere(entities.id, scope.projectId)
            )
          );
  const inProject = new Set(filed.map((r) => r.id));
  return (item) => {
    const inSpaces = item.workspaceId !== null && spaces.has(item.workspaceId);
    if (!item.isRecord) return inSpaces;
    return inProject.has(item.id) && (!scope.recordsInSpacesOnly || inSpaces);
  };
}

/** A hit as the project scope sees it. */
function scopeItemOf(hit: HitLike): ProjectScopeItem {
  return {
    id: entityIdOf(hit),
    isRecord: hit.collection === "entities",
    workspaceId: spaceOf(hit),
  };
}

export async function withinProjectSearchHits<
  R extends { results: HitLike[]; found: number },
>(response: R, scope: ProjectScope): Promise<R> {
  const keep = await projectScopeOf(response.results.map(scopeItemOf), scope);
  const results = response.results.filter((hit) => keep(scopeItemOf(hit)));
  return { ...response, results, found: results.length };
}
