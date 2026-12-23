/**
 * THE PROPOSAL FACT DOOR: every new pending proposal OWES its
 * `proposal.created.completed` in the insert's transaction, so the proposal
 * and its fact commit together or not at all. The only caller is
 * `insertPendingProposal`; no filer emits the event itself.
 *
 * This package cannot import `@synap/events` (the fact's door is there), so
 * events registers `PROPOSAL_FACT_DOOR` at module load
 * ({@link registerProposalFactDoor}), as the message and Wait fact doors do.
 *
 * Not dispatched here: the insert often runs inside its caller's still-open
 * transaction. The outbox listener (or the sweeper) delivers it, and the
 * api's ordered notify door delivers it sooner.
 */
import { createLogger } from "@synap-core/core";
import { isUuid } from "@synap-core/types/property-render";
import type { db } from "../client-pg.js";
import type { proposals } from "../schema/proposals.js";

type ProposalFactTx =
  typeof db | Parameters<Parameters<typeof db.transaction>[0]>[0];

export interface ProposalCreatedFact {
  proposalId: string;
  /** Who the fact is by or for: the automation matcher reads it as producer. */
  userId: string;
  workspaceId: string | null;
  agentUserId: string | null;
  sessionId: string | null;
  data: Record<string, unknown>;
}

export interface ProposalFactDoor {
  owe(tx: ProposalFactTx, fact: ProposalCreatedFact): Promise<unknown>;
}

const logger = createLogger({ module: "proposal-fact-door" });

let door: ProposalFactDoor | null = null;
let warnedNoDoor = false;

/** Wired at module load by @synap/events (`owed-events.ts`). Last one wins. */
export function registerProposalFactDoor(next: ProposalFactDoor | null): void {
  door = next;
}

export function hasProposalFactDoor(): boolean {
  if (!door && !warnedNoDoor) {
    warnedNoDoor = true;
    logger.warn(
      "no proposal fact door registered (@synap/events never loaded): new proposals owe no proposal.created"
    );
  }
  return door !== null;
}

/**
 * Owe the `proposal.created` of a row this transaction just inserted.
 * `userId` names the fact's person when it is not the row's subject (an
 * automation write is by its agent). Throws when the owe fails: the proposal
 * rolls back with it.
 */
export async function oweProposalCreated(
  tx: ProposalFactTx,
  row: typeof proposals.$inferSelect,
  userId?: string | null
): Promise<void> {
  if (!door) return;
  // What the request named in its payload wins over what the door minted.
  const data = (row.data ?? {}) as Record<string, unknown>;
  const correlationId =
    typeof data.correlationId === "string"
      ? data.correlationId
      : row.correlationId;
  const requestedEventId =
    row.requestedEventId ??
    (typeof data.requestedEventId === "string" ? data.requestedEventId : null);
  await door.owe(tx, {
    proposalId: row.id,
    userId:
      userId ??
      row.subjectUserId ??
      row.createdBy ??
      row.proposedByUserId ??
      row.agentUserId ??
      "system",
    // The outbox column is a uuid; a malformed stored id must not fail a filing.
    workspaceId:
      row.workspaceId && isUuid(row.workspaceId) ? row.workspaceId : null,
    agentUserId: row.agentUserId ?? null,
    sessionId: row.sessionId && isUuid(row.sessionId) ? row.sessionId : null,
    data: {
      proposalStatus: "created",
      targetType: row.targetType,
      changeType: row.proposalType,
      ...(correlationId ? { correlationId } : {}),
      ...(requestedEventId ? { requestedEventId } : {}),
    },
  });
}
