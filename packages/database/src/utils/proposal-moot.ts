/**
 * THE `moot:<proposalId>` CONDITION (reconciler slice 3): has this proposal
 * nothing left to decide? One read, judged by the rules the event-driven retire
 * already uses, plus the one that is new here (the target is gone):
 *
 *   not_open       it is no longer undecided (a person decided it, or it ended)
 *   target_gone    an agent's update or move of an entity whose row is missing,
 *                  or was soft-deleted more than `TARGET_GONE_AFTER_DAYS` ago
 *                  (a soft delete is restorable, so a fresh one is not "gone")
 *
 * "Already holds the values" is NOT a reason here: the approval of an
 * `entity/update` writes the entity BEFORE it marks the proposal approved, so a
 * sweep in between would expire a request that is being applied. The
 * event-driven retire rule (`retire-satisfied-proposals`) covers that case
 * safely.
 *
 * Only the CONDITION: whether a moot proposal may be closed, and how, is the
 * `close_proposal` effect's (api `close-moot-proposal.ts`), which re-asserts
 * every safety rule in the write. An empty answer (`null`) and a failed read
 * are different facts: a failed read throws.
 */
import { and, eq, inArray, isNotNull, sql, type SQL } from "drizzle-orm";
import { DAY_MS } from "@synap-core/types/time";
import { db } from "../client-pg.js";
import { entities } from "../schema/entities.js";
import { proposals } from "../schema/proposals.js";
import { UNDECIDED_PROPOSAL_STATUSES } from "./proposal-transition.js";

type DbTx = Parameters<Parameters<typeof db.transaction>[0]>[0];
type Executor = typeof db | DbTx;

export const PROPOSAL_MOOT_REASONS = ["not_open", "target_gone"] as const;
export type ProposalMootReason = (typeof PROPOSAL_MOOT_REASONS)[number];

/** A soft-deleted target counts as gone only after this many days. */
export const TARGET_GONE_AFTER_DAYS = 7;

/**
 * SQL: the requests this condition can judge at all (an agent's update or move
 * of an entity). The one twin of the check in `proposalMootReason`, so the
 * coverage pass makes a Wait only for a request the condition can ever close.
 */
export function mootJudgeableSql(): SQL {
  return and(
    isNotNull(proposals.agentUserId),
    eq(proposals.targetType, "entity"),
    inArray(proposals.proposalType, ["update", "transition"])
  )!;
}

/** Why the proposal has nothing left to decide, or null while it has. */
export async function proposalMootReason(
  proposalId: string,
  executor: Executor = db,
  now: Date = new Date()
): Promise<ProposalMootReason | null> {
  const [row] = await executor
    .select({
      id: proposals.id,
      status: proposals.status,
      proposalType: proposals.proposalType,
      targetType: proposals.targetType,
      targetId: proposals.targetId,
      byAgent: sql<boolean>`${proposals.agentUserId} IS NOT NULL`,
    })
    .from(proposals)
    .where(eq(proposals.id, proposalId))
    .limit(1);
  if (!row) return "not_open";
  if (
    !(UNDECIDED_PROPOSAL_STATUSES as readonly string[]).includes(row.status)
  ) {
    return "not_open";
  }
  // Only an agent's update or move of an existing entity has a target to lose;
  // a create has none.
  if (
    !row.byAgent ||
    row.targetType !== "entity" ||
    (row.proposalType !== "update" && row.proposalType !== "transition")
  ) {
    return null;
  }
  const [target] = await executor
    .select({ deletedAt: entities.deletedAt })
    .from(entities)
    .where(eq(entities.id, row.targetId))
    .limit(1);
  if (!target) return "target_gone";
  if (
    target.deletedAt &&
    target.deletedAt.getTime() < now.getTime() - TARGET_GONE_AFTER_DAYS * DAY_MS
  ) {
    return "target_gone";
  }
  return null;
}
