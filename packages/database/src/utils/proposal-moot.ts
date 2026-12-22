/**
 * THE `moot:<proposalId>` CONDITION (reconciler slice 3): has this proposal
 * nothing left to decide? One read, judged by the rules the event-driven retire
 * already uses, plus the one that is new here (the target is gone):
 *
 *   not_open       it is no longer undecided (a person decided it, or it ended)
 *   target_gone    an agent's update or move of an entity that no longer exists
 *   already_holds  an agent's `entity/update` whose every value the entity holds
 *
 * Only the CONDITION: whether a moot proposal may be closed, and how, is the
 * `close_proposal` effect's (api `close-moot-proposal.ts`), which re-asserts
 * every safety rule in the write. An empty answer (`null`) and a failed read
 * are different facts: a failed read throws.
 */
import { and, eq, isNull, sql } from "drizzle-orm";
import { db } from "../client-pg.js";
import { entities } from "../schema/entities.js";
import { proposals } from "../schema/proposals.js";
import { UNDECIDED_PROPOSAL_STATUSES } from "./proposal-transition.js";
import { entityUpdateAlreadyHeld } from "./retire-satisfied-proposals.js";

type DbTx = Parameters<Parameters<typeof db.transaction>[0]>[0];
type Executor = typeof db | DbTx;

export const PROPOSAL_MOOT_REASONS = [
  "not_open",
  "target_gone",
  "already_holds",
] as const;
export type ProposalMootReason = (typeof PROPOSAL_MOOT_REASONS)[number];

/** Why the proposal has nothing left to decide, or null while it has. */
export async function proposalMootReason(
  proposalId: string,
  executor: Executor = db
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
  // Only an agent's update or move of an existing entity has a target to lose
  // or to find already settled; a create has none.
  if (
    !row.byAgent ||
    row.targetType !== "entity" ||
    (row.proposalType !== "update" && row.proposalType !== "transition")
  ) {
    return null;
  }
  const [target] = await executor
    .select({ id: entities.id })
    .from(entities)
    .where(and(eq(entities.id, row.targetId), isNull(entities.deletedAt)))
    .limit(1);
  if (!target) return "target_gone";
  if (
    row.proposalType === "update" &&
    (await entityUpdateAlreadyHeld(
      { id: row.id, targetId: row.targetId },
      executor
    ))
  ) {
    return "already_holds";
  }
  return null;
}
