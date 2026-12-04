/**
 * SUCCESSIVE MOVES, ONE REQUEST (founder, 4 Dec 2026, request 4520800f): an
 * AI that asks to move a thing while its own earlier move of that thing still
 * waits for the person files ONE path request (Fixing → Fixed → Verified),
 * not a second request that can only fail once the first is approved.
 *
 * At filing (`moveStatus`, an attributed agent's move about to be governed):
 *  1. {@link findMergeablePendingMove} finds the agent's newest PENDING status
 *     move on the same thing (same entity, same role / facet) whose steps the
 *     new target extends forward, filed against the same status
 *     (`mergeMovePath`, `@synap-core/types/lifecycle`). The new request then
 *     carries `path` (every step, the last one its `to`).
 *  2. Once the new request is filed, {@link endMergedMove} ends the older one
 *     through the pod's ONE replace door (`endReplacedProposal`): withdrawn,
 *     `ended: superseded`, `data.supersededBy` = the new request (the link the
 *     apps follow), its bell rows actioned. Never deleted.
 *
 * Governance is untouched: the new request is classified and decided on its
 * own target, exactly as without a merge. Only a PROPOSED new request ends
 * the older one; a dedup hit (the same path filed again) or a move the gate
 * applied leaves it as it is.
 */
import {
  and,
  db,
  desc,
  drizzleSql,
  endReplacedProposal,
  eq,
  proposals,
  type StatusMoveTarget,
} from "@synap/database";
import { ProposalStatus } from "@synap/database/schema";
import { mergeMovePath, movePathOf } from "@synap-core/types/lifecycle";
import { settleSupersededProposals } from "../proposals/settle-superseded.js";

/** The stored status-move request: `proposals.data` (its request envelope). */
const STATUS_MOVE = { targetType: "entity", proposalType: "transition" };

/** The move payload inside a stored request (the envelope's `data`, else itself). */
function movePayload(data: unknown): Record<string, unknown> | null {
  if (!data || typeof data !== "object") return null;
  const raw = data as Record<string, unknown>;
  const inner =
    raw.data && typeof raw.data === "object" && !Array.isArray(raw.data)
      ? raw.data
      : raw;
  return inner as Record<string, unknown>;
}

const strOrNull = (v: unknown): string | null =>
  typeof v === "string" ? v : null;

export interface MergeablePendingMove {
  /** The older pending request the new one replaces. */
  olderId: string;
  /** Every step of the merged request, in order; the last is the new `to`. */
  path: string[];
}

/**
 * The agent's pending move on `target` that the move to `to` extends, as a
 * path; null when there is none (or none chains forward: they stay two).
 */
export async function findMergeablePendingMove(input: {
  agentUserId: string;
  target: StatusMoveTarget;
  to: string;
}): Promise<MergeablePendingMove | null> {
  const { agentUserId, target, to } = input;
  const rows = await db
    .select({
      id: proposals.id,
      // Only the move keys `movePayload` reads, never the whole payload
      // (read-patterns `proposal-data-whole`): the request envelope's `data`
      // when it has one, else the flat payload, as `movePayload` picks.
      data: drizzleSql<unknown>`(select jsonb_build_object('data', jsonb_build_object(
        'to', m -> 'to', 'facetId', m -> 'facetId', 'role', m -> 'role',
        'expectedFrom', m -> 'expectedFrom', 'path', m -> 'path'))
        from (select case when jsonb_typeof(${proposals.data} -> 'data') = 'object'
          then ${proposals.data} -> 'data' else ${proposals.data} end as m) as move)`,
    })
    .from(proposals)
    .where(
      and(
        eq(proposals.status, ProposalStatus.PENDING),
        eq(proposals.agentUserId, agentUserId),
        eq(proposals.targetType, STATUS_MOVE.targetType),
        eq(proposals.proposalType, STATUS_MOVE.proposalType),
        eq(proposals.targetId, target.entityId)
      )
    )
    .orderBy(desc(proposals.createdAt))
    .limit(20);
  for (const row of rows) {
    const move = movePayload(row.data);
    const olderTo = strOrNull(move?.to);
    if (!move || !olderTo) continue;
    // The same status: the same role (its facet), or the kind's own.
    if (strOrNull(move.facetId) !== target.facetId) continue;
    if (strOrNull(move.role) !== target.role) continue;
    const path = mergeMovePath(
      target.lifecycle,
      {
        filedFrom: strOrNull(move.expectedFrom),
        path: movePathOf({ to: olderTo, path: move.path }),
      },
      { filedFrom: target.current, to }
    );
    if (path) return { olderId: row.id, path };
  }
  return null;
}

/**
 * End the older request a merged one replaced (withdrawn, superseded, linked),
 * then its after-commit side effects. Only while it is still PENDING: one the
 * person decided meanwhile stays decided.
 */
export async function endMergedMove(input: {
  olderId: string;
  replacementId: string;
  entityId: string;
  /** The person the requests are filed for (the withdraw door's `userId`). */
  userId: string;
}): Promise<void> {
  const ended = await endReplacedProposal(db, {
    replacedId: input.olderId,
    replacement: {
      id: input.replacementId,
      proposalType: STATUS_MOVE.proposalType,
      targetType: STATUS_MOVE.targetType,
      targetId: input.entityId,
    },
    from: [ProposalStatus.PENDING],
  });
  await settleSupersededProposals(ended, input.userId);
}
