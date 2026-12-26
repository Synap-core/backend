/**
 * `merge_entities` (cleanup pack v3): the subject (the LOSER) merges into
 * `params.winnerId`, through the one entity merge door
 * (`services/entities/entity-merge.ts`, shared with the `entity/merge`
 * executor), as the records' owner.
 *
 *   inspect  both live, same kind, same space (or both pod-wide), not the
 *            same record, both the person's and writable by them; measures
 *            the likeness itself with the near-duplicate scan's own signals
 *            (title, email, handle or alias) plus the field conflicts the
 *            merge would leave. Nothing the filer claims is trusted.
 *   apply    merges and keeps the invertibility stamp and both full
 *            pre-merge snapshots as the item's `materialized`.
 *   revert   `unmergeEntities` from that stored state.
 */

import { TRPCError } from "@trpc/server";
import { db, inArray, entities, buildPropertyUnion } from "@synap/database";
import type { NearDupEntity } from "@synap/jobs/workers/pod-hygiene-near-dup.js";
import type { CleanupItemFact } from "@synap-core/types/pod-hygiene";
import { assertWorkspaceWrite } from "../../../utils/workspace-write-access.js";
import {
  applyEntityMerge,
  emitEntityMergeEffects,
  revertEntityMerge,
  type AppliedEntityMerge,
} from "../../entities/entity-merge.js";
import { registerCleanupAction } from "./registry.js";

const iso = (value: Date | string): string => new Date(value).toISOString();
const UNTITLED = "Untitled";

/**
 * The near-duplicate scan's own signals (`@synap/jobs`), loaded on first
 * measure: every process that loads the action registry stays free of the
 * jobs package until a merge is actually measured.
 */
type NearDup = typeof import("@synap/jobs/workers/pod-hygiene-near-dup.js");
let nearDup: Promise<NearDup> | null = null;
const loadNearDup = (): Promise<NearDup> =>
  (nearDup ??= import("@synap/jobs/workers/pod-hygiene-near-dup.js"));

/**
 * PURE: Sørensen–Dice similarity of two NORMALISED titles (the scan's
 * `normalizeTitle`) over character bigrams, 0..1 to two decimals; null when
 * either has none.
 */
export function titleSimilarity(
  x: string | null,
  y: string | null
): number | null {
  if (!x || !y) return null;
  if (x === y) return 1;
  const grams = (s: string) => {
    const out = new Map<string, number>();
    for (let i = 0; i < s.length - 1; i++) {
      const g = s.slice(i, i + 2);
      out.set(g, (out.get(g) ?? 0) + 1);
    }
    return out;
  };
  const gx = grams(x);
  const gy = grams(y);
  const total = x.length - 1 + (y.length - 1);
  if (total <= 0) return 0;
  let shared = 0;
  for (const [g, n] of gx) shared += Math.min(n, gy.get(g) ?? 0);
  return Math.round(((2 * shared) / total) * 100) / 100;
}

/** Whether `userId` may write a row of `workspaceId` owned by `ownerId`. */
async function canWrite(
  userId: string,
  row: { workspaceId: string | null; ownerId: string }
): Promise<boolean> {
  try {
    await assertWorkspaceWrite(db, userId, row);
    return true;
  } catch (err) {
    if (err instanceof TRPCError && err.code === "FORBIDDEN") return false;
    throw err;
  }
}

/** The likeness facts of a pair, from the near-duplicate scan's signals. */
export async function mergeFacts(
  winner: NearDupEntity,
  loser: NearDupEntity
): Promise<CleanupItemFact[]> {
  const {
    findNearDupPairs,
    normalizeEmail,
    normalizeTitle,
    resolveMethodAndConfidence,
  } = await loadNearDup();
  const [pair] = findNearDupPairs([winner, loser]);
  const channels = pair?.channels ?? new Set<string>();
  const wt = normalizeTitle(winner.title);
  const lt = normalizeTitle(loser.title);
  const we = normalizeEmail(winner.properties?.email);
  const le = normalizeEmail(loser.properties?.email);
  const { filled, conflicts } = buildPropertyUnion(
    winner.properties ?? {},
    loser.properties ?? {}
  );
  const facts: CleanupItemFact[] = [
    { key: "sameTitle", value: wt && lt ? (wt === lt ? 1 : 0) : null },
    { key: "titleSimilarity", value: titleSimilarity(wt, lt) },
    { key: "sameEmail", value: we && le ? (we === le ? 1 : 0) : null },
    { key: "sharedHandle", value: channels.has("handle_alias") ? 1 : 0 },
    {
      key: "matchConfidence",
      value: pair ? resolveMethodAndConfidence(pair).confidence : 0,
    },
    { key: "fieldsFilled", value: filled.length },
    { key: "fieldConflicts", value: conflicts.length },
  ];
  if (conflicts.length > 0) {
    facts.push({
      key: "conflictingFields",
      value: conflicts
        .map((c) => c.key)
        .sort()
        .join(", ")
        .slice(0, 200),
    });
  }
  return facts;
}

/** The stored undo state, or null when it is not one this handler wrote. */
function readMaterialized(value: unknown): AppliedEntityMerge | null {
  if (!value || typeof value !== "object") return null;
  const m = value as Partial<AppliedEntityMerge>;
  if (
    typeof m.winnerId !== "string" ||
    typeof m.loserId !== "string" ||
    !m.stamp ||
    typeof m.stamp !== "object" ||
    !m.previousWinnerSnapshot ||
    !m.previousLoserSnapshot
  ) {
    return null;
  }
  return {
    ...(m as AppliedEntityMerge),
    profileSlug: m.profileSlug ?? null,
    workspaceId: m.workspaceId ?? null,
  };
}

registerCleanupAction<"merge_entities">({
  action: "merge_entities",

  async inspect({ ownerUserId, subjectId, params }) {
    const winnerId = params?.winnerId;
    if (typeof winnerId !== "string" || winnerId === "") {
      return { ok: false, reason: "Name the record it merges into" };
    }
    if (winnerId === subjectId) {
      return { ok: false, reason: "A record cannot merge into itself" };
    }
    const rows = await db
      .select({
        id: entities.id,
        title: entities.title,
        type: entities.type,
        profileId: entities.profileId,
        userId: entities.userId,
        workspaceId: entities.workspaceId,
        properties: entities.properties,
        createdAt: entities.createdAt,
        updatedAt: entities.updatedAt,
        deletedAt: entities.deletedAt,
      })
      .from(entities)
      .where(inArray(entities.id, [subjectId, winnerId]));
    const loser = rows.find((r) => r.id === subjectId);
    const winner = rows.find((r) => r.id === winnerId);
    if (!loser || loser.deletedAt) {
      return { ok: false, reason: "No such live record" };
    }
    if (!winner || winner.deletedAt) {
      return { ok: false, reason: "The record it merges into is gone" };
    }
    if (winner.type !== loser.type || winner.profileId !== loser.profileId) {
      return { ok: false, reason: "Not the same kind" };
    }
    if ((winner.workspaceId ?? null) !== (loser.workspaceId ?? null)) {
      return { ok: false, reason: "Not in the same space" };
    }
    // The merge door runs as the records' owner and refuses any other.
    if (loser.userId !== ownerUserId || winner.userId !== ownerUserId) {
      return { ok: false, reason: "Not this person's records" };
    }
    const where = {
      workspaceId: loser.workspaceId ?? null,
      ownerId: ownerUserId,
    };
    if (!(await canWrite(ownerUserId, where))) {
      return { ok: false, reason: "This person cannot change these records" };
    }
    const asNearDup = (r: NonNullable<typeof loser>): NearDupEntity => ({
      id: r.id,
      title: r.title,
      type: r.type,
      properties: (r.properties ?? {}) as Record<string, unknown>,
      workspaceId: r.workspaceId ?? null,
      userId: r.userId,
      createdAt: new Date(r.createdAt),
    });
    return {
      ok: true,
      subjectName: loser.title?.trim() || UNTITLED,
      evidence: {
        createdAt: iso(loser.createdAt),
        lastActivityAt: iso(loser.updatedAt),
        facts: await mergeFacts(asNearDup(winner), asNearDup(loser)),
      },
      // The winner changing since filing moves the merge too.
      snapshot: {
        updatedAt: iso(loser.updatedAt),
        fingerprint: `winner@${iso(winner.updatedAt)}`,
      },
      params: { winnerId, winnerName: winner.title?.trim() || UNTITLED },
    };
  },

  async apply(item, ctx) {
    const applied = await applyEntityMerge({
      winnerId: item.params.winnerId,
      loserId: item.subject.id,
      ownerUserId: ctx.ownerUserId,
      deciderId: ctx.approverUserId,
    });
    emitEntityMergeEffects({
      winnerId: applied.winnerId,
      loserId: applied.loserId,
      profileSlug: applied.profileSlug,
      ownerUserId: ctx.ownerUserId,
      workspaceId: applied.workspaceId,
    });
    return { materialized: applied };
  },

  async revert(item, materialized, ctx) {
    const merge = readMaterialized(materialized);
    if (
      !merge ||
      merge.loserId !== item.subject.id ||
      merge.winnerId !== item.params.winnerId
    ) {
      throw new Error("Nothing was recorded to undo this merge");
    }
    await revertEntityMerge(merge, {
      ownerUserId: ctx.ownerUserId,
      actorUserId: ctx.approverUserId,
    });
  },
});
