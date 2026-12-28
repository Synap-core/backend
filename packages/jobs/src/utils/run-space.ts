import { eq, or, isNull, entities } from "@synap/database";
import type { AnyColumn, SQL } from "drizzle-orm";
import { runEntityVisibilityWhere } from "../workers/entity-query-scope.js";

/**
 * A run's read floor on a `workspace_id` column: its space's rows and the ones
 * in no space. A run in no space (a scheduled all-spaces run, or one a no-space
 * thing started) reads only rows in no space, never every space.
 */
export function inRunSpace(column: AnyColumn, workspaceId: string | null): SQL {
  return workspaceId
    ? or(eq(column, workspaceId), isNull(column))!
    : isNull(column);
}

/**
 * {@link inRunSpace} for records: in no space they are a person's, so the run
 * reads only those its owner may (`runEntityVisibilityWhere`).
 */
export function entityInRunSpace(
  workspaceId: string | null,
  ownerId: string
): SQL {
  return workspaceId
    ? inRunSpace(entities.workspaceId, workspaceId)
    : runEntityVisibilityWhere(null, ownerId);
}
