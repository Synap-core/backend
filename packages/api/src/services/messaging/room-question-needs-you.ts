/**
 * An agent's QUESTION in a session room needs the session's owner
 * (`session.needs_you`). The fact is owed in the message's own insert
 * transaction, so the question and the person's push commit together.
 *
 * Two steps because the reads run on the pool and the owe in the transaction:
 * {@link planRoomQuestion} BEFORE it, {@link owePlannedRoomQuestion} inside it
 * (only when a NEW row landed), then `dispatchNeedsYou` after the post's
 * mentions.
 */
import type { OwedEvent, OweExecutor } from "@synap/events";
import { createLogger } from "@synap-core/core";
import {
  oweSessionNeedsYou,
  type SessionNeedsYouInput,
} from "../focus-sessions/needs-you-raised.js";
import { mentionedHumans } from "./notify-room-post.js";
import { resolveRoomSession } from "./room-session.js";
import type { RoomPostKind } from "./room-post-kind.js";

const logger = createLogger({ module: "room-question-needs-you" });

/**
 * The hand-off this post would raise, or null: not an agent's question, a
 * coordination post to another session, no session behind the room, or the
 * owner is @mentioned (told once, by the mention). A failed read is said and
 * gives null: it never costs the post.
 */
export async function planRoomQuestion(p: {
  channelId: string;
  content: string;
  /** The authenticated owner (for an agent key: its operator). */
  userId: string;
  agentUserId?: string | null;
  kind?: RoomPostKind;
  sessionPost?: boolean;
}): Promise<SessionNeedsYouInput | null> {
  if (!p.agentUserId || p.kind !== "question" || p.sessionPost) return null;
  try {
    const session = await resolveRoomSession(p.channelId);
    if (!session) return null;
    const { matched } = await mentionedHumans({
      channelId: p.channelId,
      content: p.content,
      senderUserId: p.userId,
      agentUserId: p.agentUserId,
    });
    if (matched.some((m) => m.memberId === session.userId)) return null;
    return {
      sessionId: session.id,
      byAgent: true,
      agentUserId: p.agentUserId,
      reason: { kind: "question", text: p.content, channelId: p.channelId },
    };
  } catch (err) {
    logger.warn(
      { err, channelId: p.channelId },
      "room question: who it needs could not be read, no push"
    );
    return null;
  }
}

/** Owe it in the message insert's transaction. */
export async function owePlannedRoomQuestion(
  tx: OweExecutor,
  plan: SessionNeedsYouInput | null
): Promise<OwedEvent | null> {
  return plan ? oweSessionNeedsYou(tx, plan) : null;
}
