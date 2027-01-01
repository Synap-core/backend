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
  isNotNull,
  entityFacets,
  podSharedFacetGrantWhere,
  drizzleSql,
} from "@synap/database";
import type { SQL } from "drizzle-orm";
import { grantReadClauseFor } from "@synap/database/grant-read-hook";
import {
  buildUnderEachOwnRole,
  everybodyReadsClause,
  readersOf,
} from "@synap/database/channel-visibility";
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

/** Who reads each place already asked: a space by its id, or `"pod"`. */
export type ReadersAsked = Map<string, Promise<string[]>>;

/**
 * WHO a run's records are read by, besides what its owner's own floor already
 * holds: the people every record it reads must be readable by.
 *
 *   space  (default) the space's people ({@link readersOf}), its owner's
 *          person left out: where the run looks already holds them. Null:
 *          nobody else, nothing narrows.
 *   pod    the pod's members AND the space's people, its owner's person
 *          always among them: people with a seat in the space only are no
 *          pod members, and a run never reads past them, nor past its
 *          owner. Never empty, never null.
 *
 * A run in no space: null, it reads as its owner.
 */
export async function runReaders(args: {
  workspaceId: string | null;
  ownerId?: string;
  readScope?: AutomationReadScope;
  /** Who reads each place, once for a caller that asks for many runs. */
  asked?: ReadersAsked;
}): Promise<string[] | null> {
  const { workspaceId, ownerId } = args;
  const asked: ReadersAsked = args.asked ?? new Map();
  const readersIn = (where: { space: string } | "pod") => {
    const key = where === "pod" ? where : where.space;
    const readers = asked.get(key) ?? readersOf(db, where);
    asked.set(key, readers);
    return readers;
  };
  if (workspaceId === null) return null;
  const person = ownerId
    ? ((await personOfOwner(db, ownerId)) ?? ownerId)
    : null;
  const space = await readersIn({ space: workspaceId });
  if (args.readScope === "pod") {
    return [
      ...new Set([
        ...(await readersIn("pod")),
        ...space,
        ...(person ? [person] : []),
      ]),
    ];
  }
  const others = space.filter((id) => id !== person);
  return others.length === 0 ? null : others;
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
 *          the API registers ({@link runReaders});
 *   pod    what the pod's members, the space's people and its owner all
 *          read, in any space: never a record kept for one person.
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
  const people = await runReaders(args);
  // The owner's own team roles (0597): the run reads as its owner, whoever else
  // reads it too.
  const ownerReads = ownerId
    ? grantReadClauseFor(entities.id, ownerId)
    : undefined;
  if (args.readScope === "pod" && workspaceId !== null) {
    // Never empty: the space and its owner are always asked. Nobody to ask
    // would be no answer, so it reads nothing.
    if (!people || people.length === 0) return drizzleSql`false`;
    const everyone = await everybodyReadsClause(
      db,
      "entity",
      entities.id,
      people
    );
    return podOnly
      ? and(isNull(entities.workspaceId), everyone, ownerReads)!
      : and(everyone, ownerReads)!;
  }
  return people
    ? and(
        looks,
        await everybodyReadsClause(db, "entity", entities.id, people),
        ownerReads
      )!
    : and(looks, ownerReads)!;
}

/**
 * The role rows of a record a run may show with it (`entity_read`): one kept
 * in a space shows within that space's lens; one kept in no space is its
 * owner's, and in a space with other people it shows only when every one of
 * them reads it too (its role shared with a space they sit in,
 * `podSharedFacetGrantWhere`).
 */
export async function runFacetReadWhere(args: {
  workspaceId: string | null;
  ownerId: string;
  readScope?: AutomationReadScope;
}): Promise<SQL> {
  const people = await runReaders(args);
  // Each reader's own team roles on the roles they read, built under theirs.
  const readers = await buildUnderEachOwnRole(db, people ?? [], (person) =>
    and(
      or(eq(entityFacets.userId, person), podSharedFacetGrantWhere(person)),
      grantReadClauseFor(entityFacets.id, person)
    )!
  );
  const podWide = and(
    isNull(entityFacets.workspaceId),
    eq(entityFacets.userId, args.ownerId),
    ...readers
  )!;
  // The owner's own team roles (0597) on the roles a run shows.
  return and(
    or(isNotNull(entityFacets.workspaceId), podWide),
    grantReadClauseFor(entityFacets.id, args.ownerId)
  )!;
}
