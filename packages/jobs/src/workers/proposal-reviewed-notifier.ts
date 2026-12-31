/**
 * Proposal Reviewed Notifier Worker
 *
 * When a proposal is approved, rejected or withdrawn, posts a system message
 * to its session's room, so the session's record holds it, and to the channel
 * where the proposal originated (`threadId`, else its source message's
 * channel) when that is another one, so agents waiting there for approval can
 * continue their work. One line per channel. The standing Pod care session's
 * room gets none: there the proposal's card is the record.
 *
 * A personal request (`personal-proposal-targets.ts`, @synap/database) is its
 * person's alone, whatever its type: its line goes only to a room nobody
 * else reads.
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
  and,
  eq,
  inArray,
  users,
  personalRequestDataSql,
  personalRequestOwner,
} from "@synap/database";
import { listChannelAudienceUserIds } from "@synap/database/channel-visibility";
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

/** Is `userId` the only one who reads this channel? Their own agents read as them. */
async function readByOnly(channelId: string, userId: string): Promise<boolean> {
  const readers = await listChannelAudienceUserIds(db, channelId);
  if (!readers.includes(userId)) return false;
  const others = readers.filter((id) => id !== userId);
  if (others.length === 0) return true;
  const own = await db
    .select({ id: users.id })
    .from(users)
    .where(
      and(
        inArray(users.id, others),
        eq(users.userType, "agent"),
        eq(users.createdByUserId, userId)
      )
    );
  return own.length === others.length;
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
        subjectUserId: proposals.subjectUserId,
        workspaceId: proposals.workspaceId,
        data: personalRequestDataSql(),
      })
      .from(proposals)
      .where(eq(proposals.id, proposalId))
      .limit(1);

    if (!proposal) {
      logger.warn({ proposalId }, "Proposal not found — skipping notify");
      return;
    }

    // The origin channel: threadId IS the channelId, fall back to sourceMessageId lookup
    let originId: string | null = proposal.threadId ?? null;

    if (!originId && proposal.sourceMessageId) {
      const [msg] = await db
        .select({ channelId: messages.channelId })
        .from(messages)
        .where(eq(messages.id, proposal.sourceMessageId))
        .limit(1);
      originId = msg?.channelId ?? null;
    }

    let roomId: string | null = null;
    let podCareRoomId: string | null = null;

    if (proposal.sessionId) {
      const [session] = await db
        .select({
          channelId: focusSessions.channelId,
          metadata: focusSessions.metadata,
        })
        .from(focusSessions)
        .where(eq(focusSessions.id, proposal.sessionId))
        .limit(1);
      const standing = (session?.metadata as { standing?: unknown } | null)
        ?.standing;
      if (standing === "pod-care") podCareRoomId = session?.channelId ?? null;
      else roomId = session?.channelId ?? null;
    }

    const candidateIds = [...new Set([originId, roomId])].filter(
      (id): id is string => !!id && id !== podCareRoomId
    );

    const owner = personalRequestOwner(proposal);
    const channelIds: string[] = [];
    for (const id of candidateIds) {
      if (owner === undefined || (owner && (await readByOnly(id, owner))))
        channelIds.push(id);
    }

    if (channelIds.length === 0) {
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
    const metadata = { proposalDecision: { proposalId, outcome: status } };

    for (const [index, channelId] of channelIds.entries()) {
      // Keyed on the decision: a retry meets the primary key and writes nothing.
      // The first channel keeps the key of the decision alone, so a job run
      // again never repeats a line already written; a second one adds its own.
      const key = `proposal-reviewed:${proposalId}:${status}`;
      const messageId = deterministicUuidV5(
        index === 0 ? key : `${key}:${channelId}`
      );
      const hash = computeMessageHash(messageId, content);

      // One channel failing must not keep the line out of the other.
      try {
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
          continue;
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
        logger.warn(
          { err, proposalId, channelId },
          "proposal-reviewed-notifier failed (non-fatal)"
        );
      }
    }
  } catch (err) {
    // Swallow — fire-and-forget semantics
    logger.warn(
      { err, proposalId },
      "proposal-reviewed-notifier failed (non-fatal)"
    );
  }
}
