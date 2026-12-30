/**
 * A DECISION AN AGENT RECORDS FROM THE PERSON'S ANSWER (needs-you B5, founder
 * "one-tap confirm"). This module NEVER decides anything: the decision stays
 * `proposed`, carrying the person's words, and the decision-ask reactor asks
 * them for ONE tap (Accept / "Not what I said") with those words beside the
 * decision as the agent wrote it. A decision slot is tap-only
 * (`relayForcedToTap`), so no agent can answer it.
 *
 * WHERE THE WORDS COME FROM (`fromAnswer`):
 *   - `messageId`: a message in the room of a session the agent is on. The
 *     words are READ HERE, never taken from the agent, and re-read when the
 *     card is posed: the decision's stored copy earns no "your words" label.
 *   - `quote`: an answer given in the agent's own chat. The pod cannot check
 *     it, so the card says the agent relays it.
 */

import {
  and,
  arrayContains,
  db,
  eq,
  focusSessions,
  gte,
  isNull,
  messages,
  MessageAuthorType,
  MessageRole,
} from "@synap/database";
import type { SlotAsk } from "@synap/playbooks";
import { AskSchema, ASK_LIMITS, readRoomPostMeta } from "@synap-core/types/ask";
import { isUuid } from "@synap-core/types/property-render";
import { DAY_MS, WEEK_MS } from "@synap-core/types/time";
import { canUserSeeChannel } from "../../utils/channel-visibility.js";

/** How old an answer may be when the agent cites it. */
export const CITED_ANSWER_MAX_AGE_MS = WEEK_MS;
/** Bounds the message read (a question answered late, a card posed late). */
const READ_LOOKBACK_MS = 30 * DAY_MS;
const QUOTE_MAX = 5000;
const WHY_MAX = 500;

export interface PersonWords {
  words: string;
  /** An agent carried them: the pod did not see the person say them. */
  relayed: boolean;
  at: Date;
}

/**
 * The words of the person's this message holds, else null. Pure. Their own
 * post in a room, or the recorded answer on a question. NOT proof they typed
 * it (the pod posts some lines under the owner's name): the person reads the
 * words and taps, which is the proof.
 */
export function personWordsOf(
  message: {
    role: string;
    authorType: string;
    userId: string;
    content: string;
    metadata: unknown;
    routedTeammateId: string | null;
    timestamp: Date;
  },
  userId: string
): PersonWords | null {
  if (
    message.role === MessageRole.USER &&
    message.authorType === MessageAuthorType.HUMAN &&
    message.userId === userId &&
    !message.routedTeammateId
  ) {
    return {
      words: message.content,
      relayed: false,
      at: message.timestamp,
    };
  }
  if (message.authorType !== MessageAuthorType.AI_AGENT) return null;
  const post = readRoomPostMeta(message.metadata);
  const answer = post?.kind === "question" ? post.answer : undefined;
  if (!answer || answer.answeredBy !== userId) return null;
  return {
    words: answer.quote ?? answer.text,
    relayed: answer.via === "relayed",
    at: new Date(answer.answeredAt),
  };
}

export type CitedMessageRefusalCode =
  | "FROM_ANSWER_INVALID"
  | "FROM_ANSWER_NOT_FOUND"
  | "FROM_ANSWER_ROOM_NOT_YOURS"
  | "FROM_ANSWER_NOT_THE_PERSONS"
  | "FROM_ANSWER_TOO_OLD";

const REFUSALS: Record<CitedMessageRefusalCode, string> = {
  FROM_ANSWER_INVALID:
    "`fromAnswer` goes on ONE `decision` sent alone, with exactly one of `messageId` or `quote`.",
  FROM_ANSWER_NOT_FOUND:
    "No message with this id that can be cited (unknown, deleted, or older than 30 days).",
  FROM_ANSWER_ROOM_NOT_YOURS:
    "This message is not in the room of a session you are on.",
  FROM_ANSWER_NOT_THE_PERSONS:
    "This message holds no answer of the person's: cite their own message, or your question that records their answer.",
  FROM_ANSWER_TOO_OLD: "Their answer is more than 7 days old.",
};

export interface CitedAnswerRefusal {
  status: "refused";
  reasonCode: CitedMessageRefusalCode;
  error: string;
  next: string;
}

export function refuseCitedAnswer(
  reasonCode: CitedMessageRefusalCode
): CitedAnswerRefusal {
  return {
    status: "refused",
    reasonCode,
    error: REFUSALS[reasonCode],
    next: "Nothing was written. Fix `fromAnswer`, or send the decision without it.",
  };
}

/** The message, with the owner's session whose room holds it. */
async function readRoomMessage(p: {
  userId: string;
  messageId: string;
  /** Set on the write: the agent must be on that session. */
  agentUserId?: string;
  now: Date;
}) {
  if (!isUuid(p.messageId)) return "FROM_ANSWER_NOT_FOUND" as const;
  const [message] = await db
    .select({
      channelId: messages.channelId,
      role: messages.role,
      authorType: messages.authorType,
      userId: messages.userId,
      content: messages.content,
      metadata: messages.metadata,
      routedTeammateId: messages.routedTeammateId,
      timestamp: messages.timestamp,
    })
    .from(messages)
    .where(
      and(
        eq(messages.id, p.messageId),
        gte(messages.timestamp, new Date(p.now.getTime() - READ_LOOKBACK_MS)),
        isNull(messages.deletedAt)
      )
    )
    .limit(1);
  if (!message) return "FROM_ANSWER_NOT_FOUND" as const;
  const [room] = await db
    .select({ id: focusSessions.id })
    .from(focusSessions)
    .where(
      and(
        eq(focusSessions.userId, p.userId),
        eq(focusSessions.channelId, message.channelId),
        p.agentUserId
          ? arrayContains(focusSessions.agentIds, [p.agentUserId])
          : undefined
      )
    )
    .limit(1);
  if (!room) return "FROM_ANSWER_ROOM_NOT_YOURS" as const;
  return { message, sessionId: room.id };
}

/** What `fromAnswer` puts on the decision the agent is writing. */
export async function citedAnswerProperties(p: {
  userId: string;
  agentUserId: string | undefined;
  fromAnswer: { messageId?: string; quote?: string };
  now?: Date;
}): Promise<
  { status: "cited"; properties: Record<string, unknown> } | CitedAnswerRefusal
> {
  const messageId = p.fromAnswer.messageId?.trim();
  const quote = p.fromAnswer.quote?.trim();
  if (!messageId === !quote) return refuseCitedAnswer("FROM_ANSWER_INVALID");
  // Asked of the person, whatever the agent claimed.
  const asked = { decisionStatus: "proposed" };
  if (!messageId) {
    return {
      status: "cited",
      properties: { ...asked, answerQuote: quote!.slice(0, QUOTE_MAX) },
    };
  }
  if (!p.agentUserId) return refuseCitedAnswer("FROM_ANSWER_ROOM_NOT_YOURS");
  const now = p.now ?? new Date();
  const found = await readRoomMessage({
    userId: p.userId,
    agentUserId: p.agentUserId,
    messageId,
    now,
  });
  if (typeof found === "string") return refuseCitedAnswer(found);
  // Inside the request: the key's grant bounds which rooms it may quote.
  if (!(await canUserSeeChannel(db, found.message.channelId, p.userId))) {
    return refuseCitedAnswer("FROM_ANSWER_ROOM_NOT_YOURS");
  }
  const words = personWordsOf(found.message, p.userId);
  if (!words?.words.trim()) {
    return refuseCitedAnswer("FROM_ANSWER_NOT_THE_PERSONS");
  }
  if (!(now.getTime() - words.at.getTime() <= CITED_ANSWER_MAX_AGE_MS)) {
    return refuseCitedAnswer("FROM_ANSWER_TOO_OLD");
  }
  return {
    status: "cited",
    properties: {
      ...asked,
      answerMessageId: messageId,
      answerQuote: words.words.slice(0, QUOTE_MAX),
      sourceSessionId: found.sessionId,
    },
  };
}

/**
 * The words a proposed decision was recorded from, for its card. A message id
 * is re-read (the stored quote is anybody's property write); what cannot be
 * verified is shown as relayed by the agent.
 */
export async function citedWordsOfDecision(decision: {
  userId: string;
  properties: Record<string, unknown>;
}): Promise<{ words: string; relayed: boolean } | null> {
  const { answerMessageId, answerQuote } = decision.properties;
  if (typeof answerMessageId === "string") {
    const found = await readRoomMessage({
      userId: decision.userId,
      messageId: answerMessageId,
      now: new Date(),
    });
    if (typeof found !== "string") {
      const words = personWordsOf(found.message, decision.userId);
      if (words?.words.trim()) return words;
    }
  }
  return typeof answerQuote === "string" && answerQuote.trim()
    ? { words: answerQuote, relayed: true }
    : null;
}

function clip(s: string, max: number): string {
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}

/**
 * The one-tap card: the decision as the agent wrote it, the person's words
 * under it. A confirm, so a row draws both buttons (`LensRow.answers`). Pure.
 */
export function citedConfirm(
  title: string,
  summary: unknown,
  cited: { words: string; relayed: boolean }
): { ask: SlotAsk; why: string } {
  const said = typeof summary === "string" ? summary.trim() : "";
  const written = said && said !== title ? `${title}: ${said}` : title;
  const from = cited.relayed
    ? "Your words, as the agent relays them"
    : "From a room message under your name";
  return {
    ask: AskSchema.parse({
      mode: "confirm",
      // Closed: Accept / Reject IS the decision's status.
      allowOther: false,
      prompt: clip(written, ASK_LIMITS.promptMaxChars),
      yes: { label: "Accept", description: "Marks the decision accepted" },
      no: { label: "Not what I said", description: "Rejects the decision" },
    }) as SlotAsk,
    why: clip(`${from}: “${cited.words.trim()}”`, WHY_MAX),
  };
}
