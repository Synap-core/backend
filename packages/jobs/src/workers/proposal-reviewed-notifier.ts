/**
 * Proposal Reviewed Notifier Worker
 *
 * When a proposal is approved, rejected or withdrawn, posts a system message
 * back to the channel where the proposal originated (`threadId`, else its
 * source message's channel), else to its session's room, so the room records
 * it and agents waiting for approval can continue their work.
 */

import type PgBoss from "pg-boss";
import {
  db,
  proposals,
  messages,
  focusSessions,
  computeMessageHash,
  MessageRole,
  MessageAuthorType,
  MessageCategory,
  eq,
} from "@synap/database";
import { EventNames } from "@synap-core/types/events";
import { deterministicUuidV5 } from "../utils/deterministic-uuid.js";
import { createLogger } from "@synap-core/core";
import {
  resolveObjectNoun,
  resolveProposalKindLabel,
} from "@synap-core/types/vocabulary";

const logger = createLogger({ module: "proposal-reviewed-notifier" });

export const PROPOSAL_REVIEWED_NOTIFY_QUEUE = "proposal-reviewed-notify";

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

/**
 * The room line: "Deploy approved. You may continue your work." A withdrawal
 * lets nobody continue: "Deploy withdrawn".
 */
export function proposalReviewedLine(kind: string, status: string): string {
  if (status === "withdrawn") return `${kind} withdrawn`;
  return `${kind} ${status.replace(/_/g, " ")}. You may continue your work.`;
}

/** Fire-and-forget realtime emit via the bridge (as `proactive-post`). */
function emitRealtimeEvent(payload: {
  event: string;
  data: Record<string, unknown>;
  channelId: string;
  userId: string;
}): void {
  const realtimeUrl = process.env.REALTIME_URL || "http://localhost:4001";
  fetch(`${realtimeUrl}/bridge/emit`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(process.env.BRIDGE_SECRET
        ? { "X-Bridge-Secret": process.env.BRIDGE_SECRET }
        : {}),
    },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(5_000),
  })
    // empty-ok: only the live push is lost; the line is stored and the next read of the room shows it
    .catch(() => {});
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
        sessionId: proposals.sessionId,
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

    if (!channelId && proposal.sessionId) {
      const [session] = await db
        .select({ channelId: focusSessions.channelId })
        .from(focusSessions)
        .where(eq(focusSessions.id, proposal.sessionId))
        .limit(1);
      channelId = session?.channelId ?? null;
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
    // Keyed on the decision: a retry meets the primary key and writes nothing.
    const messageId = deterministicUuidV5(
      `proposal-reviewed:${proposalId}:${status}`
    );
    const hash = computeMessageHash(messageId, content);
    const metadata = { proposalDecision: { proposalId, outcome: status } };

    const inserted = await db
      .insert(messages)
      .values({
        id: messageId,
        channelId,
        role: MessageRole.SYSTEM,
        authorType: MessageAuthorType.BOT,
        messageCategory: MessageCategory.SYSTEM_NOTIFICATION,
        content,
        userId: actorUserId,
        previousHash: "",
        hash,
        metadata: metadata as (typeof messages.$inferInsert)["metadata"],
      })
      .onConflictDoNothing({ target: messages.id })
      .returning({ id: messages.id });

    if (inserted.length === 0) {
      logger.info(
        { proposalId, channelId },
        "Notification already sent — skipping"
      );
      return;
    }

    emitRealtimeEvent({
      event: EventNames.CHAT_MESSAGE,
      data: {
        threadId: channelId,
        message: {
          id: messageId,
          threadId: channelId,
          role: MessageRole.SYSTEM,
          authorType: MessageAuthorType.BOT,
          content,
          userId: actorUserId,
          timestamp: new Date(),
          previousHash: "",
          hash,
          metadata,
        },
        userId: actorUserId,
      },
      channelId,
      userId: actorUserId,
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
