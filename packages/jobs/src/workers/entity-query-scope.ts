import {
  and,
  or,
  eq,
  isNull,
  inArray,
  entities,
  podSharedEntityIdsFor,
  homeSpaceSharedWhere,
  db,
  personOfOwner,
} from "@synap/database";
import type { SQL } from "drizzle-orm";
import { everybodyReadsWhere } from "@synap/database/channel-visibility";
import type { AutomationReadScope } from "@synap-core/types/automations";

/**
 * Visibility WHERE for an automation `query` node — the workspace-lens union:
 * this workspace's rows ∪ pod-wide (workspace_id NULL) rows, with the pod-wide
 * rows OWNER-floored so a run never surfaces another user's private pod-wide
 * entity.
 *
 * WHY this exists as a local predicate: this is the @synap/jobs-local MIRROR of
 * the canonical DATA-table resolver `accessScopeWhere`
 * (packages/api/src/utils/project-scope.ts — the SSOT). It is exactly
 * `accessScopeWhere({ workspaceLens: workspaceId, includeGlobalsInLens: true })`
 * reduced to its two profile-relevant FLOOR branches (podPersonal + the
 * workspace branch); the exposure/facet lens branches are intentionally omitted
 * — a `query` node is a direct profile enumeration, not an anchor-scoped read,
 * and pulling those in would WIDEN visibility beyond the requested profile.
 * `@synap/jobs` cannot import `@synap/api` (circular dep — see
 * utils/proactive-post.ts), so the predicate is duplicated here; keep it in
 * lockstep with the SSOT.
 *
 *   - `podPersonal` = `workspace_id IS NULL AND user_id = ownerId` — mirrors
 *     accessScopeWhere's `podPersonal` branch exactly (owner floor on the NULL
 *     rows), ORed with the Wave-2 `podShared` branch (a pod-wide entity carrying
 *     a live pod-wide facet, for a pod member). Pod-scoped kinds
 *     (company/person/bookmark…) live at
 *     `workspace_id IS NULL` (workspace-resolution-service K1: entityScope
 *     "pod" → null), so WITHOUT this branch a `query {profileSlug:'company'}`
 *     node returned ZERO rows — the bug that made every per-client daily loop
 *     fan out over nothing.
 *   - workspace branch = `workspace_id = workspaceId` — this workspace's shared
 *     rows (the run is already authorized for this workspace lens; not
 *     owner-floored, exactly like accessScopeWhere's workspace floor branch).
 *
 * SECURITY: the result matches ONLY (a) this workspace's rows and (b) pod-wide
 * rows owned by `ownerId`, explicitly shared to the pod via a pod-wide facet
 * (and only when `ownerId` is a pod member), or filed for a space `ownerId`
 * belongs to (`home_workspace_id`, 0355). It can never match another
 * workspace's rows (their
 * `workspace_id` is a different non-null id) nor another user's pod-wide rows
 * (the owner floor). Workspace-scoped kinds (deal/grant_submission…) always
 * carry a non-null `workspace_id`, so the pod branch matches none of them → the
 * union is a strict no-op for them (no cross-scope widening).
 *
 * `podOnly` (a `scope:"pod"` node) drops the workspace branch → ONLY pod-wide
 * owner-floored rows.
 *
 * When `ownerId` is unknown the pod-wide branch is dropped (fail closed to this
 * workspace's own rows) — a NULL-workspace read with no owner floor would leak
 * every user's private pod-wide entities.
 */
export function entityQueryVisibilityWhere(args: {
  /** Null: a run in no space, which has no space rows to read. */
  workspaceId: string | null;
  ownerId?: string;
  podOnly?: boolean;
}): SQL {
  const { workspaceId, ownerId } = args;
  const podOnly = args.podOnly === true;

  // Pod-wide rows the run owner may see: their OWN (owner floor), plus the
  // SHARED ones — a pod-wide entity carrying a LIVE pod-wide facet whose role is
  // granted to a space the owner belongs to, the owner not removed from the pod
  // (decision B). The SAME builder `podSharedFacetWhere` uses
  // (`podSharedEntityIdsFor`, @synap/database) — never a local copy.
  const podShared =
    ownerId !== undefined
      ? and(
          isNull(entities.workspaceId),
          inArray(entities.id, podSharedEntityIdsFor(ownerId))
        )
      : undefined;
  // …and the HOME-SPACE share (0355): a pod-wide row filed for a space the
  // owner belongs to. The SAME builder `accessScopeWhere` uses
  // (`homeSpaceSharedWhere`, @synap/database) — never a local copy.
  const homeShared =
    ownerId !== undefined
      ? homeSpaceSharedWhere(
          entities.workspaceId,
          entities.homeWorkspaceId,
          ownerId
        )
      : undefined;
  const podWide =
    ownerId !== undefined
      ? or(
          and(isNull(entities.workspaceId), eq(entities.userId, ownerId)),
          podShared,
          homeShared
        )
      : undefined;
  if (podOnly || workspaceId === null) {
    // Owner-gate the pod-wide rows (or pod-membership + an explicit pod-wide
    // facet) so this never returns another user's PRIVATE pod-wide entities.
    // Fail closed when the owner is unknown.
    if (!podWide) {
      throw new Error("query node: scope 'pod' requires an owner");
    }
    return podWide;
  }

  const workspaceOwn = eq(entities.workspaceId, workspaceId);

  // Default = the workspace-lens union. Fail closed to workspace-only when the
  // owner is unknown (never emit an un-floored NULL-workspace read).
  return podWide ? or(workspaceOwn, podWide)! : workspaceOwn;
}

/**
 * A run's entity floor: the records of its space and the owner's pod-wide
 * ones; a run in no space reads only the owner's pod-wide records. The one
 * floor a run's subject and its pinned records are read through (the
 * automation step and the `playbooks.run` door alike).
 */
export function runEntityVisibilityWhere(
  workspaceId: string | null,
  ownerId: string
): SQL {
  return entityQueryVisibilityWhere({ workspaceId, ownerId });
}

/**
 * WHAT A RUN READS: the records a `query`, `entity_read` or
 * `related_entities` step of an automation run may return. Its records land
 * where others read them (the step's output, the run's history, what it
 * writes), so a run in a space reads a record only when everybody in that
 * space may read it (founder, 31 Dec 2026; the record twin of decision
 * eff3f76e, which `messages_query` applies to conversations). One rule for a
 * run started by hand, by an event or on a schedule.
 *
 *   space  (default) where the run looks ({@link entityQueryVisibilityWhere})
 *          AND what everybody in its space reads, by the entity read floor
 *          the API registers (`everybodyReadsWhere`);
 *   pod    what everyone on the pod reads, in any space: never a record kept
 *          for one person.
 *
 * A run in no space reads as its owner, unchanged. Its owner alone in the
 * space: nothing narrows.
 */
export async function runReadWhere(args: {
  workspaceId: string | null;
  /** Unknown: the run looks only at its space's records. */
  ownerId?: string;
  readScope?: AutomationReadScope;
  podOnly?: boolean;
}): Promise<SQL> {
  const { workspaceId, ownerId, podOnly } = args;
  const looks = entityQueryVisibilityWhere({ workspaceId, ownerId, podOnly });
  if (workspaceId === null) return looks;
  if (args.readScope === "pod") {
    const everyone = await everybodyReadsWhere(db, "entity", entities.id, {
      readers: "pod",
      knownReader: null,
    });
    if (everyone) {
      return podOnly ? and(isNull(entities.workspaceId), everyone)! : everyone;
    }
  }
  const everybody = await everybodyReadsWhere(db, "entity", entities.id, {
    readers: { space: workspaceId },
    knownReader: ownerId
      ? ((await personOfOwner(db, ownerId)) ?? ownerId)
      : null,
  });
  return everybody ? and(looks, everybody)! : looks;
}
