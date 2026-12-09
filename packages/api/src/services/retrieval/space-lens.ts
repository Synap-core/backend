/**
 * "In this space" for recall — the ONE predicate every entity lane of `ask`
 * (and the retrieval engine under it) applies when the caller passes an
 * explicit `workspaceId`.
 *
 * A space lens on recall is a FILTER (decision 756c740f): a question limited to
 * a space answers only from that space (report fd03bd6d: a Demo-scoped ask
 * cited a LinkedIn post, the founder's rules and personal-brand documents, all
 * pod-wide personal rows). "In the space" is exactly what the space's own
 * browse lens shows (`accessScopeWhere` with `workspaceLens` + `facetLens`,
 * the `entities.list` floor; the 2026-06-15 no-bleed rule):
 *  - rows stored in the space (`workspace_id = space`);
 *  - pod-wide rows wearing a live facet in the space (role-as-lens);
 *  - pod-wide rows filed FOR the space (home space, 0355).
 * NEVER the caller's other pod-wide rows (`workspace_id IS NULL`, owner-private):
 * `includeGlobalsInLens` stays off. The read floor is part of the predicate, so
 * it can only remove rows, never admit one the caller could not read.
 */

import {
  db,
  entities,
  and,
  inArray,
  listableEntityWhere,
  type SQL,
} from "@synap/database";
import { accessScopeWhere } from "../../utils/project-scope.js";

/**
 * The entity rows "in" `workspaceId`, for `userId` (floor included). A NARROW:
 * every door that ANDs it in carries the listing rule itself
 * (`listableEntityWhere` in `hybridRecall`'s floor intersect, `fetchOrdered`
 * and `structuredLookup`), with the project lens that is its demo toggle, so
 * the rule is not repeated here (a lens-less copy would hide a demo project's
 * rows from a project-lensed ask).
 */
export function inSpaceEntityWhere(userId: string, workspaceId: string): SQL {
  return accessScopeWhere({
    workspaceIdColumn: entities.workspaceId,
    entityIdColumn: entities.id,
    ownerColumn: entities.userId,
    userId,
    workspaceLens: workspaceId,
    facetLens: true,
  });
}

/**
 * Which of `ids` are entities in `workspaceId` (as `inSpaceEntityWhere`). For a
 * store that points at entities without being one (a remembered fact's source
 * entity). A LISTING door: what it admits answers a search, so it carries the
 * listing rule (probe and demo rows out; `projectId` is the demo toggle, as
 * everywhere). One query; an empty input reads nothing.
 */
export async function entityIdsInSpace(
  ids: readonly string[],
  userId: string,
  workspaceId: string,
  projectId?: string | null
): Promise<Set<string>> {
  const unique = [...new Set(ids)];
  if (unique.length === 0) return new Set();
  const rows = await db
    .select({ id: entities.id })
    .from(entities)
    .where(
      and(
        inArray(entities.id, unique),
        inSpaceEntityWhere(userId, workspaceId),
        listableEntityWhere({ projectLens: projectId ?? undefined })
      )
    );
  return new Set(rows.map((r) => r.id));
}
