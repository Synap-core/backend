/**
 * ONE approve-side path for an entity merge, shared by the `entity/merge`
 * proposal executor and the cleanup pack's `merge_entities` handler.
 *
 * `mergeEntities` / `unmergeEntities` (`@synap/database`) are the data-plane
 * door and leave search, vectors, realtime and automations to their caller;
 * this module is that caller's half: the invertibility stamp and full
 * pre-merge snapshots `unmergeEntities` needs, and the facts of a merge and
 * of its undo, owed in the same transaction as their write. Both always run as the DATA OWNER (the door asserts
 * `entity.userId === userId`), never as the reviewer.
 */

import { TRPCError } from "@trpc/server";
import {
  db,
  eq,
  inArray,
  entities,
  profiles,
  mergeEntities,
  unmergeEntities,
  type MergeMaterializedStamp,
} from "@synap/database";
import { dispatchOwed, oweEvent, type OwedEvent } from "@synap/events";
import { assertWorkspaceWrite } from "../../utils/workspace-write-access.js";
import { commitEntityWrite } from "./entity-fact.js";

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
 * Whoever decides a merge, or its undo, could change BOTH records themselves:
 * a writer of their space; a record in no space is its person's alone. A merge
 * carries what one record holds to where the other is read, so nobody makes
 * one they could not make by hand. Returns the pair's owner, as stored.
 */
export async function assertMayDecideMerge(
  personId: string,
  pair: { winnerId: string; loserId: string }
): Promise<string> {
  const rows = await db
    .select({
      id: entities.id,
      userId: entities.userId,
      workspaceId: entities.workspaceId,
    })
    .from(entities)
    .where(inArray(entities.id, [pair.winnerId, pair.loserId]));
  const winner = rows.find((r) => r.id === pair.winnerId);
  const loser = rows.find((r) => r.id === pair.loserId);
  if (!winner || !loser) {
    throw new TRPCError({
      code: "NOT_FOUND",
      message: "One of these records is gone. Nothing was changed.",
    });
  }
  for (const row of [winner, loser]) {
    try {
      await assertWorkspaceWrite(db, personId, {
        workspaceId: row.workspaceId,
        ownerId: row.userId,
      });
    } catch (err) {
      if (!(err instanceof TRPCError && err.code === "FORBIDDEN")) throw err;
      throw new TRPCError({
        code: "FORBIDDEN",
        message:
          "Only somebody who may change both records decides this. Nothing was changed.",
      });
    }
  }
  return winner.userId;
}

/**
 * Merge `loserId` into `winnerId` as `ownerUserId`, on the decision of
 * `decidedBy` ({@link assertMayDecideMerge}), and return what an undo
 * needs. The winner's update and the loser's delete are owed in the merge's
 * transaction and delivered once it committed. Throws the door's error
 * unchanged (nothing is merged, nothing owed).
 */
export async function applyEntityMerge(input: {
  winnerId: string;
  loserId: string;
  ownerUserId: string;
  /** The person whose yes this is. */
  decidedBy: string;
  /** The space the facts name, when it is not the pair's own. */
  factWorkspaceId?: string | null;
}): Promise<AppliedEntityMerge> {
  await assertMayDecideMerge(input.decidedBy, input);
  const [kind] = await db
    .select({ slug: profiles.slug, workspaceId: entities.workspaceId })
    .from(entities)
    .leftJoin(profiles, eq(profiles.id, entities.profileId))
    .where(eq(entities.id, input.winnerId));
  const profileSlug = kind?.slug ?? null;
  const workspaceId = kind?.workspaceId ?? null;
  // The moved roles are announced by the merge door itself: held until the
  // commit, like every notice of an entity write (`commitEntityWrite`).
  const { result: committed, afterCommit } = await commitEntityWrite(
    db,
    async (tx) => {
      const result = await mergeEntities(tx as unknown as typeof db, {
        winnerId: input.winnerId,
        loserId: input.loserId,
        userId: input.ownerUserId,
      });
      const base = {
        userId: input.ownerUserId,
        workspaceId:
          input.factWorkspaceId === undefined
            ? workspaceId
            : input.factWorkspaceId,
        delivery: "full" as const,
      };
      const owed: OwedEvent[] = [
        await oweEvent(tx, {
          ...base,
          subjectType: "entity",
          action: "update",
          subjectId: input.winnerId,
          data: {
            reason: "entity.merge",
            loserId: input.loserId,
            profileSlug,
          },
        }),
        await oweEvent(tx, {
          ...base,
          subjectType: "entity",
          action: "delete",
          subjectId: input.loserId,
          data: {
            reason: "entity.merge",
            winnerId: input.winnerId,
            profileSlug,
          },
        }),
      ];
      return { result, owed };
    }
  );
  await afterCommit();
  await dispatchOwed(committed.owed);
  const { result } = committed;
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
    profileSlug,
    workspaceId,
    stamp,
    previousWinnerSnapshot: snapshotOf(result.previousWinnerSnapshot),
    previousLoserSnapshot: snapshotOf(result.previousLoserSnapshot),
  };
}

/**
 * Undo a merge {@link applyEntityMerge} recorded, as `ownerUserId`: the
 * winner's update and the loser's restore are owed in the undo's transaction
 * (what `proposals.revert` owes for an unmerge). Throws the door's error
 * unchanged.
 */
export async function revertEntityMerge(
  merge: AppliedEntityMerge,
  ctx: { ownerUserId: string; actorUserId: string }
): Promise<void> {
  await assertMayDecideMerge(ctx.actorUserId, merge);
  const { alsoOwed } = await unmergeEntities(db, {
    winnerId: merge.winnerId,
    loserId: merge.loserId,
    userId: ctx.ownerUserId,
    previousWinnerSnapshot: merge.previousWinnerSnapshot,
    previousLoserSnapshot: merge.previousLoserSnapshot,
    materialized: merge.stamp,
    alsoOwe: async (tx): Promise<OwedEvent[]> => [
      await oweEvent(tx, {
        subjectType: "entity",
        action: "update",
        subjectId: merge.winnerId,
        userId: ctx.ownerUserId,
        workspaceId: merge.workspaceId,
        data: {
          reason: "entity.unmerge",
          loserId: merge.loserId,
          profileSlug: merge.profileSlug,
        },
        delivery: "full",
      }),
      await oweEvent(tx, {
        subjectType: "entity",
        action: "restore",
        subjectId: merge.loserId,
        userId: ctx.actorUserId,
        workspaceId: merge.workspaceId,
        data: {
          reason: "entity.unmerge",
          winnerId: merge.winnerId,
          profileSlug: merge.profileSlug,
        },
        delivery: "full",
      }),
    ],
  });
  await dispatchOwed((alsoOwed as OwedEvent[] | undefined) ?? []);
}
