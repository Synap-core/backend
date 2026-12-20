/**
 * HOME-SPACE VISIBILITY (founder decision 2026-10-22, pod issue 2a743336).
 *
 * A pod-scope kind (decision, knowledge, person, …) is filed pod-wide
 * (`workspace_id` NULL) even when written from a space — placement decisions
 * D1 / FX-B1 / D14, "pin ≠ exclusive". The owner floor then hid it from
 * everyone but its author, so a decision filed for a team was invisible to the
 * team, and a team document embedding it showed them a locked embed.
 *
 * The create doors now record the space the write came from in
 * `entities.home_workspace_id` (`resolveEntityHomeWorkspaceId`,
 * services/workspace-resolution-service.ts). These two builders are THE
 * predicate that turns it into read access for that space's MEMBERS (a
 * `workspace_members` row, or the space's owner — the same "belongs to" as
 * `grantedRoleIdsFor`). Composed by:
 *   - `accessScopeWhere` (packages/api utils/project-scope.ts) — the entity
 *     floor + workspace lens, and the document floor (a document follows its
 *     entity);
 *   - `entityQueryVisibilityWhere` (packages/jobs workers/entity-query-scope.ts).
 *
 * NARROW BY CONSTRUCTION, like `podSharedFacetWhere`:
 *   - pod-wide rows only (`workspace_id IS NULL`) — it can never admit a
 *     workspace row, so no workspace data is widened;
 *   - a row with no home matches nothing (`NULL IN (…)` is not TRUE), so an
 *     un-homed pod-wide entity stays owner-only;
 *   - it binds the CALLER's id only, never a row owner;
 *   - a caller in no space (a portal guest, by definition — `podGuestWhere`)
 *     matches nothing.
 *
 * READ ONLY. The entity WRITE floor (`entityWriteVisibleWhere`) and the
 * dedup / mutation existence gates never compose it: widening what a member
 * can SEE never widens what they can TARGET.
 */

import { type SQL, and, inArray, isNull, or } from "drizzle-orm";
import type { AnyPgColumn } from "drizzle-orm/pg-core";
import { memberWorkspaceIds, ownedWorkspaceIds } from "./user-visible-where.js";

/** `homeColumn` names a space `userId` belongs to (member or owner). */
function homeInCallerSpaces(homeColumn: AnyPgColumn, userId: string): SQL {
  return or(
    inArray(homeColumn, memberWorkspaceIds(userId)),
    inArray(homeColumn, ownedWorkspaceIds(userId))
  )!;
}

/**
 * FLOOR BRANCH — a pod-wide row homed in a space `userId` belongs to.
 */
export function homeSpaceSharedWhere(
  workspaceIdColumn: AnyPgColumn,
  homeWorkspaceIdColumn: AnyPgColumn,
  userId: string
): SQL {
  return and(
    isNull(workspaceIdColumn),
    homeInCallerSpaces(homeWorkspaceIdColumn, userId)
  )!;
}

/**
 * LENS COMPANION — a pod-wide row homed in one of the LENS space(s), so that
 * space's lists show what was filed for it. SELF-GATING (the
 * `facetInWorkspaceLensWhere` rule): the caller must belong to the home space
 * itself, so a forged lens id for a space they are not in surfaces nothing.
 */
export function homeSpaceInLensWhere(
  workspaceIdColumn: AnyPgColumn,
  homeWorkspaceIdColumn: AnyPgColumn,
  userId: string,
  lens: string | string[]
): SQL {
  const ids = Array.isArray(lens) ? lens : [lens];
  return and(
    isNull(workspaceIdColumn),
    inArray(homeWorkspaceIdColumn, ids),
    homeInCallerSpaces(homeWorkspaceIdColumn, userId)
  )!;
}

/**
 * KEY TWIN — a pod-wide row homed in one of `spaces`, for a KEY GRANT limited
 * to those spaces (api access/grant-read.ts `spaceReach`, founder decision
 * e1b59d38 "A", 2026-10-30): a key granted space S reads what a member of S
 * reads, and a member of S reads what was filed for S. Not self-gating: the
 * spaces are the grant's own, and the grant only ever NARROWS the person's
 * floor. Pod-wide rows only; an un-homed row matches nothing. READ ONLY, like
 * every builder here: no write door composes it.
 */
export function homeSpaceInSpacesWhere(
  workspaceIdColumn: AnyPgColumn,
  homeWorkspaceIdColumn: AnyPgColumn,
  spaces: readonly string[]
): SQL {
  return and(
    isNull(workspaceIdColumn),
    inArray(homeWorkspaceIdColumn, [...spaces])
  )!;
}

/**
 * THE SPACE AN ENTITY'S FACT NAMES (finding #2126): its read floor. Every
 * door that owes an entity fact (create, update, delete, restore, and a
 * status move) stamps its `events.workspace_id` with THIS, from the row as
 * the write leaves it:
 *   1. the row's space (`workspace_id`);
 *   2. else its HOME space (`home_workspace_id`): a pod-wide record filed for
 *      a space is read in that space (the lens companion above), so its
 *      facts are too. A space-scoped events read filters on the fact's
 *      space (`eventVisibleWhere`'s lens), never on the entity's;
 *   3. else NONE: an un-homed pod-wide record is owner-only (above), and so
 *      are its facts (a NULL-workspace event is its writer's). Never the
 *      caller's lens: that showed an owner-only record's facts to every
 *      member of the space it was written from. A door whose trigger hop
 *      routes on the lens carries it apart (`routeWorkspaceId` on the owed
 *      fact), never as this.
 * Before, each door chose its own (the caller's lens on create and update,
 * the row's space on delete and restore, the role's space then the lens on a
 * move), so one homed record's create named its space and its next update
 * named none: a space timeline showed half its history.
 */
export function entityFactWorkspaceId(
  row:
    | { workspaceId?: string | null; homeWorkspaceId?: string | null }
    | null
    | undefined
): string | null {
  return row?.workspaceId ?? row?.homeWorkspaceId ?? null;
}
