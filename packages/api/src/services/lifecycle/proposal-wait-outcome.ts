/**
 * What a woken agent is told when the hold it set on a PROPOSAL resumes
 * (`until.moves` = `proposal:<id>`, plan 07f8a997 W1 part C): how the person
 * decided, and what approving landed (R2 W3, plan 7bf4b122 §3.4). An agent
 * that filed a space-pack install and held its session on it wakes knowing
 * the new space's id, so it goes on with its task IN that space; a declined
 * install wakes it knowing nothing was applied.
 *
 * What landed is read through THE landed reader (`proposalLanded`): the
 * apply's records and the approval tail's stamp (`stamp-landed.ts`), never a
 * second derivation. Pod-written words only (ids, statuses, kinds), so the
 * line joins the wake's trusted reason.
 */
import { db, eq, proposals } from "@synap/database";
import { createLogger } from "@synap-core/core";
import {
  parseHoldWaitRef,
  type RecordedHold,
} from "@synap-core/types/lifecycle";
import {
  isProposalApplied,
  proposalLanded,
  type ProposalLandedRow,
} from "@synap-core/types/proposals/landed";

const logger = createLogger({ module: "proposal-wait-outcome" });

/** Pure: the decided proposal, in one line for the woken agent. */
export function describeProposalWaitOutcome(
  proposalId: string,
  row: ProposalLandedRow | null
): string {
  if (!row) return `The proposal ${proposalId} can no longer be read.`;
  const status = (row.status ?? "").trim().toLowerCase() || "unknown";
  if (!isProposalApplied(row)) {
    return `The proposal ${proposalId} was ${status}: nothing was applied.`;
  }
  const landed = proposalLanded(row);
  if (landed.length === 0) return `The proposal ${proposalId} was approved.`;
  const what = landed
    .map((ref) => `${ref.kind} ${ref.id} (${ref.role})`)
    .join(", ");
  return `The proposal ${proposalId} was approved. It landed: ${what}.`;
}

/**
 * The line for a hold that waited on a proposal, null for any other hold. A
 * read that fails is logged and said as unread, never thrown: the resume has
 * happened and the wake still goes out.
 */
export async function proposalWaitOutcomeLine(
  hold: RecordedHold
): Promise<string | null> {
  const until = hold.until;
  if (!until || !("moves" in until)) return null;
  const ref = parseHoldWaitRef(until.moves);
  if (ref?.kind !== "proposal") return null;
  try {
    const [row] = await db
      .select({
        status: proposals.status,
        proposalType: proposals.proposalType,
        targetType: proposals.targetType,
        targetId: proposals.targetId,
        data: proposals.data,
      })
      .from(proposals)
      .where(eq(proposals.id, ref.proposalId))
      .limit(1);
    return describeProposalWaitOutcome(ref.proposalId, row ?? null);
  } catch (err) {
    logger.warn(
      { err, proposalId: ref.proposalId },
      "proposal wait outcome unread: the wake goes out without it"
    );
    return `The proposal ${ref.proposalId} was decided; its outcome could not be read.`;
  }
}
