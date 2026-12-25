/**
 * THE view read predicate — ONE definition, replacing the copies that lived in
 * the `views` VisibilityRule (access/registry.ts), `routers/views.ts`
 * (`viewVisibleWhere`) and `routers/resource-state.ts` (`viewVisibleWhere`).
 *
 * Three branches:
 *   1. workspace view → workspace membership, narrowed by the lens;
 *   2. pod-personal view (NULL workspace) → its owner;
 *   3. EXPOSED view (Sites W2) → any member (guest included) of the project the
 *      view is exposed to: `exposed_at IS NOT NULL` AND `project_id` is one of
 *      the caller's projects.
 *
 * `project_id` alone is NOT exposure: since 0166 a view with `project_id` set and
 * `exposed_at` NULL is a surface PINNED to a project, visible exactly as before.
 * Only the explicit `exposed_at` marker (0276, with a CHECK that it implies
 * `project_id`) shares a view. Exposure grants READ only — `assertViewAccess`
 * never admits a write through it. The one exception is drawing on a project's
 * OWN board (`project-board.ts`), decided by the board, not by exposure.
 */

import { and, eq, isNotNull, isNull, or } from "@synap/database";
import { sql as drizzleSql, type SQL } from "drizzle-orm";
import { views } from "@synap/database/schema";
import { workspaceLensWhere } from "./user-visible-where.js";
import { projectMembershipWhere } from "./project-scope.js";
import { lensMatchOnly } from "../access/project-visibility.js";
import type { Lens } from "../access/context.js";

/** Branch 3: views exposed to a project the caller is a member of. */
export function exposedViewMemberWhere(userId: string, lens: Lens): SQL {
  return and(
    isNotNull(views.exposedAt),
    isNotNull(views.projectId),
    projectMembershipWhere(views.projectId, userId),
    lensMatchOnly(views.workspaceId, lens)
  )!;
}

/** All three branches: every view `userId` may read under `lens`. */
export function viewReadableWhere(userId: string, lens: Lens): SQL {
  return or(
    and(
      isNotNull(views.workspaceId),
      workspaceLensWhere(views.workspaceId, userId, lens)
    ),
    and(isNull(views.workspaceId), eq(views.userId, userId)),
    exposedViewMemberWhere(userId, lens)
  )!;
}

/**
 * Leaves out the EMPTY boards the desktop app made by itself on first open
 * (`views.resolveScopedSurface`, `metadata.scopedSurface`): no blocks, no
 * canvas document, never edited since it was made (founder, 8 Dec 2026, Q3:
 * project Synap carried 3 such bentos that agents read as its "home"). The
 * row stays, so the desktop app's resolver finds it and makes no twin; no
 * list shows it. A whiteboard (it has a canvas document) is always listed.
 * ONE predicate: `surfacesForObject` and `views.adminList` (the Home picker)
 * both apply it.
 */
export const NOT_AN_EMPTY_AUTO_BOARD: SQL = drizzleSql`NOT (
  coalesce(${views.metadata}->>'scopedSurface', '') = 'true'
  AND ${views.documentId} IS NULL
  AND ${views.updatedAt} = ${views.createdAt}
  AND CASE WHEN jsonb_typeof(${views.config}->'blocks') = 'array'
    THEN jsonb_array_length(${views.config}->'blocks') = 0
    ELSE true END
)`;
