/**
 * ONE approve-side path for an entity merge, shared by the `entity/merge`
 * proposal executor and the cleanup pack's `merge_entities` handler.
 *
 * `mergeEntities` / `unmergeEntities` (`@synap/database`) are the data-plane
 * door and leave search, vectors, realtime and automations to their caller;
 * this module is that caller's half: the invertibility stamp and full
 * pre-merge snapshots `unmergeEntities` needs, and the side effects of a
 * merge and of its undo. Both always run as the DATA OWNER (the door asserts
 * `entity.userId === userId`), never as the reviewer.
 */

import {
  db,
  eq,
  entities,
  profiles,
  mergeEntities,
  unmergeEntities,
  type MergeMaterializedStamp,
} from "@synap/database";
import { assertRoleMayRemove } from "../../utils/record-delete-answer.js";
import { emitSideEffects } from "@synap/events";

/** The projection fields `unmergeEntities` restores, as stored for undo. */
export interface EntityMergeSnapshot {
  title: string | null;
  preview: string | null;
  properties: Record<string, unknown>;
  documentId: string | null;
  systemData: Record<string, unknown>;
}

/** The stamp as stored (mirrors `ProposalMaterializedRecord["merge"]`). */
export type EntityMergeStamp = MergeMaterializedStamp & {
  winnerId: string;
  loserId: string;
  /** Bare ids, for older clients that still read them. */
  rewiredRelationIds: string[];
};

export interface AppliedEntityMerge {
  winnerId: string;
  loserId: string;
  /** The pair's kind, carried by every emit (a declared filter key). */
  profileSlug: string | null;
  /** The pair's space (the door refuses a cross-space pair); null = pod-wide. */
  workspaceId: string | null;
  stamp: EntityMergeStamp;
  previousWinnerSnapshot: EntityMergeSnapshot;
  previousLoserSnapshot: EntityMergeSnapshot;
}

function snapshotOf(s: EntityMergeSnapshot): EntityMergeSnapshot {
  return {
    title: s.title,
    preview: s.preview,
    properties: s.properties,
    documentId: s.documentId,
    systemData: s.systemData,
  };
}

/**
 * Merge `loserId` into `winnerId` as `ownerUserId` and return what an undo
 * needs. Throws the door's error unchanged. Emits nothing: call
 * {@link emitEntityMergeEffects} once the caller has recorded the merge.
 */
export async function applyEntityMerge(input: {
  winnerId: string;
  loserId: string;
  ownerUserId: string;
  /** The person who decides the merge: their role must not forbid deleting. */
  deciderId: string;
}): Promise<AppliedEntityMerge> {
  const [kind] = await db
    .select({ slug: profiles.slug, workspaceId: entities.workspaceId })
    .from(entities)
    .leftJoin(profiles, eq(profiles.id, entities.profileId))
    .where(eq(entities.id, input.winnerId));
  // A merge removes the loser: where the person's role may never delete, it
  // may not merge either (the door refuses a pair across two spaces).
  await assertRoleMayRemove(input.deciderId, [kind?.workspaceId ?? null]);
  const result = await mergeEntities(db, {
    winnerId: input.winnerId,
    loserId: input.loserId,
    userId: input.ownerUserId,
  });
  const m = result.materialized;
  const stamp: EntityMergeStamp = {
    winnerId: result.winnerId,
    loserId: result.loserId,
    movedSignalIds: m.movedSignalIds,
    movedExternalLinkIds: m.movedExternalLinkIds,
    movedFacetIds: m.movedFacetIds,
    rewiredRelations: m.rewiredRelations,
    documentMoved: m.documentMoved,
    rewiredRelationIds: m.rewiredRelations.map((r) => r.id),
  };
  if (m.winnerFacetIds?.length) stamp.winnerFacetIds = m.winnerFacetIds;
  if (m.rewiredMessageLinkIds?.length) {
    stamp.rewiredMessageLinkIds = m.rewiredMessageLinkIds;
  }
  if (m.rewiredLinkIds?.length) stamp.rewiredLinkIds = m.rewiredLinkIds;
  if (m.deletedRelationIds?.length) {
    stamp.deletedRelationIds = m.deletedRelationIds;
  }
  return {
    winnerId: result.winnerId,
    loserId: result.loserId,
    profileSlug: kind?.slug ?? null,
    workspaceId: kind?.workspaceId ?? null,
    stamp,
    previousWinnerSnapshot: snapshotOf(result.previousWinnerSnapshot),
    previousLoserSnapshot: snapshotOf(result.previousLoserSnapshot),
  };
}

/** Search, embeddings, realtime and automations of an applied merge. */
export function emitEntityMergeEffects(input: {
  winnerId: string;
  loserId: string;
  profileSlug: string | null;
  ownerUserId: string;
  workspaceId: string | null;
}): void {
  emitSideEffects({
    subjectType: "entity",
    action: "update",
    subjectId: input.winnerId,
    userId: input.ownerUserId,
    workspaceId: input.workspaceId,
    data: {
      reason: "entity.merge",
      loserId: input.loserId,
      profileSlug: input.profileSlug,
    },
  });
  emitSideEffects({
    subjectType: "entity",
    action: "delete",
    subjectId: input.loserId,
    userId: input.ownerUserId,
    workspaceId: input.workspaceId,
    data: {
      reason: "entity.merge",
      winnerId: input.winnerId,
      profileSlug: input.profileSlug,
    },
  });
}

/**
 * Undo a merge {@link applyEntityMerge} recorded, as `ownerUserId`, then emit
 * the winner's update and the loser's restore (what `proposals.revert`
 * emits for an unmerge). Throws the door's error unchanged.
 */
export async function revertEntityMerge(
  merge: AppliedEntityMerge,
  ctx: { ownerUserId: string; actorUserId: string }
): Promise<void> {
  await unmergeEntities(db, {
    winnerId: merge.winnerId,
    loserId: merge.loserId,
    userId: ctx.ownerUserId,
    previousWinnerSnapshot: merge.previousWinnerSnapshot,
    previousLoserSnapshot: merge.previousLoserSnapshot,
    materialized: merge.stamp,
  });
  emitSideEffects({
    subjectType: "entity",
    action: "update",
    subjectId: merge.winnerId,
    userId: ctx.ownerUserId,
    workspaceId: merge.workspaceId ?? undefined,
    data: {
      reason: "entity.unmerge",
      loserId: merge.loserId,
      profileSlug: merge.profileSlug,
    },
  });
  emitSideEffects({
    subjectType: "entity",
    action: "restore",
    subjectId: merge.loserId,
    userId: ctx.actorUserId,
    workspaceId: merge.workspaceId ?? undefined,
    data: {
      reason: "entity.unmerge",
      winnerId: merge.winnerId,
      profileSlug: merge.profileSlug,
    },
  });
}
