/**
 * THE scope of the command bar's reads on a lensed page (wave 6f5b924c;
 * founder, 18 Dec 2026: "yes, like when on a space we show only for the
 * space"):
 *   - a space: what is of that space;
 *   - a project: a record filed in the project (`projectLensWhere`; with
 *     `recordsInSpacesOnly`, also of one of its spaces), and anything else
 *     of one of the project's spaces the caller reads.
 * An object of no space is in no scope (a project's record excepted: it is
 * filed in the project, whatever its space).
 *
 * ONE rule, two forms: a WHERE for a read that can take one (`find.things`'
 * object catalogs, `find-objects.ts`), so its candidates are drawn from the
 * scope; and a keep predicate over rows another store returned (the
 * index's hits, `project-search-hits.ts`), whose records are kept by the
 * same WHERE in one intersect.
 */

import type { SQL } from "drizzle-orm";
import type { AnyPgColumn } from "drizzle-orm/pg-core";
import { db, and, drizzleSql, inArray } from "@synap/database";
import { entities } from "@synap/database/schema";
import { isUuid } from "@synap-core/types/property-render";
import { projectLensWhere } from "../../utils/project-scope.js";

export interface ObjectScope {
  /** The spaces whose objects are in the scope (for a project: the ones the caller reads). */
  workspaceIds: readonly string[];
  /** A project: its records are the ones filed in it. */
  projectId?: string | null;
  /** A key bound to a space or granted some: records of those spaces only. */
  recordsInSpacesOnly?: boolean;
}

/** An object row in the scope, by its space column. */
export function objectInScopeWhere(
  scope: ObjectScope,
  workspaceIdColumn: AnyPgColumn
): SQL {
  return scope.workspaceIds.length > 0
    ? inArray(workspaceIdColumn, [...scope.workspaceIds])
    : drizzleSql`false`;
}

/** A record (an `entities` row) in the scope. */
export function recordInScopeWhere(scope: ObjectScope): SQL {
  const inSpaces = objectInScopeWhere(scope, entities.workspaceId);
  if (!scope.projectId) return inSpaces;
  const filed = projectLensWhere(entities.id, scope.projectId);
  return scope.recordsInSpacesOnly ? and(filed, inSpaces)! : filed;
}

/** One thing another store returned, as the scope sees it. */
export interface ObjectScopeItem {
  id: string;
  /** A record (an `entities` row). */
  isRecord: boolean;
  workspaceId: string | null;
}

/**
 * Which of `items` the scope keeps: a record by `recordInScopeWhere` (ONE
 * intersect over the records' ids), anything else by its space.
 */
export async function objectScopeOf(
  items: readonly ObjectScopeItem[],
  scope: ObjectScope
): Promise<(item: ObjectScopeItem) => boolean> {
  const spaces = new Set(scope.workspaceIds);
  const recordIds = [
    ...new Set(
      items
        .filter((item) => item.isRecord)
        .map((item) => item.id)
        .filter((id) => isUuid(id))
    ),
  ];
  const kept =
    recordIds.length === 0
      ? []
      : await db
          .select({ id: entities.id })
          .from(entities)
          .where(
            and(inArray(entities.id, recordIds), recordInScopeWhere(scope))
          );
  const records = new Set(kept.map((r) => r.id));
  return (item) =>
    item.isRecord
      ? records.has(item.id)
      : item.workspaceId !== null && spaces.has(item.workspaceId);
}
