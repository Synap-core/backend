/**
 * Proposal Reviewed Notifier Worker
 *
 * When a proposal is approved or rejected, posts a system message back to
 * the channel where the proposal originated so agents waiting for approval
 * can continue their work.
 */

import type PgBoss from "pg-boss";
import { db, proposals, messages, eq } from "@synap/database";
import { MessageRole } from "@synap/database/schema";
import { randomUUID, createHash } from "crypto";
import { createLogger } from "@synap-core/core";
import {
  resolveObjectNoun,
  resolveProposalKindLabel,
} from "@synap-core/types/vocabulary";

const logger = createLogger({ module: "proposal-reviewed-notifier" });

export const PROPOSAL_REVIEWED_NOTIFY_QUEUE = "proposal-reviewed-notify";

function computeDedupKey(
  proposalId: string,
  channelId: string,
  status: string
): string {
  return createHash("sha256")
    .update(JSON.stringify({ proposalId, channelId, status }))
    .digest("hex");
}

/**
 * Proposals whose own kind has a plain word of its own: the dev-loop gates
 * and the hand-off of work between agents. Keyed by `proposalType`.
 */
const PLAIN_KIND: Readonly<Record<string, string>> = {
  "dev.deploy_approval": "Deploy",
  "dev.plan_approval": "Plan",
  assign_agent: "Hand-off",
  remove_agent: "Agent removal",
};

/**
 * The proposal's OWN kind in plain words, for the room ("Deploy approved",
 * "Hand-off approved", "Run Process approved"): never the raw target type
 * (`focus_session`) the line used to print. A dotted type (`capability.install`)
 * names itself; a bare verb (`create`, `run`) reads with the thing it acts on.
 */
export function reviewedProposalKind(p: {
  proposalType: string | null | undefined;
  targetType: string | null | undefined;
}): string {
  const type = p.proposalType?.trim() ?? "";
  const plain = PLAIN_KIND[type];
  if (plain) return plain;
  const noun = resolveObjectNoun(p.targetType);
  if (!type) return noun || "Change";
  const kind = resolveProposalKindLabel(type);
  if (type.includes(".") || !noun) return kind || "Change";
  return `${kind} ${noun}`;
}

/** The room line: "Deploy approved. You may continue your work." */
export function proposalReviewedLine(kind: string, status: string): string {
  return `${kind} ${status.replace(/_/g, " ")}. You may continue your work.`;
}

export async function handleProposalReviewedNotify(
  job: PgBoss.Job<{ proposalId: string; status: string }>
): Promise<void> {
  const { proposalId, status } = job.data;

  try {
    // Fetch the proposal row
    const [proposal] = await db
      .select({
        sourceMessageId: proposals.sourceMessageId,
        threadId: proposals.threadId,
        createdBy: proposals.createdBy,
        agentUserId: proposals.agentUserId,
        targetType: proposals.targetType,
        targetId: proposals.targetId,
        proposalType: proposals.proposalType,
      })
      .from(proposals)
      .where(eq(proposals.id, proposalId))
      .limit(1);

    if (!proposal) {
      logger.warn({ proposalId }, "Proposal not found — skipping notify");
      return;
    }

    // Resolve channelId: threadId IS the channelId, fall back to sourceMessageId lookup
    let channelId: string | null = proposal.threadId ?? null;

    if (!channelId && proposal.sourceMessageId) {
      const [msg] = await db
        .select({ channelId: messages.channelId })
        .from(messages)
        .where(eq(messages.id, proposal.sourceMessageId))
        .limit(1);
      channelId = msg?.channelId ?? null;
    }

    if (!channelId) {
      logger.info(
        { proposalId },
        "No channelId resolved for proposal — skipping notify"
      );
      return;
    }

    const content = proposalReviewedLine(
      reviewedProposalKind(proposal),
      status
    );
    const actorUserId = proposal.createdBy ?? proposal.agentUserId ?? "system";
    const hash = computeDedupKey(proposalId, channelId, status);

    // Dedup: pg-boss may retry; skip if already notified
    const [existing] = await db
      .select({ id: messages.id })
      .from(messages)
      .where(eq(messages.hash, hash))
      .limit(1);

    if (existing) {
      logger.info(
        { proposalId, channelId },
        "Notification already sent — skipping"
      );
      return;
    }

    await db.insert(messages).values({
      id: randomUUID(),
      channelId,
      role: MessageRole.SYSTEM,
      content,
      userId: actorUserId,
      hash,
    });

    logger.info(
      { proposalId, channelId, status },
      "Proposal reviewed notification posted to channel"
    );
  } catch (err) {
    // Swallow — fire-and-forget semantics
    logger.warn(
      { err, proposalId },
      "proposal-reviewed-notifier failed (non-fatal)"
    );
  }
}
