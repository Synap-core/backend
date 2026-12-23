/**
 * A DECISION THE AGENT RECORDS FROM THE PERSON'S OWN ANSWER (needs-you lane B,
 * slice B5). The write cites the answer (`fromAnswer.messageId`); verified,
 * it is filed through the decision door as the PERSON'S accepted decision, so
 * it is never asked again (`signals/proposed-decisions.ts` reads `proposed`
 * only). A decision that cites nothing is written as before.
 *
 * THE CITATION IS A SERVER-OWNED PROOF, never the agent's word. One of:
 *   - a message the person TYPED in the room: `authorType: human`, their
 *     `userId`, no agent attribution, and the `typedByPerson` stamp only the
 *     pod writes. `authorType: human` alone is not enough: the pod posts
 *     receipts, hand-offs and seeds into rooms as the owner.
 *   - a question in the room whose recorded answer is theirs
 *     (`roomPost.answer.answeredBy`): their tap, their reply, or a routine
 *     relay (`relaySessionAnswer`), which this trusts exactly as far as the
 *     relay door does.
 * And: the room is one of the person's sessions that this agent works in (or
 * the call's own session), readable under the key; the answer is at most
 * {@link DECISION_ANSWER_MAX_AGE_MS} old; and one answer files ONE decision.
 *
 * WHAT IS NOT PROVEN: that the words MEAN this decision. So they are kept
 * verbatim on the record (`relayQuote`, `answerMessageId`, `relayedBy`).
 */

import {
  and,
  arrayContains,
  db,
  desc,
  drizzleSql,
  entities,
  eq,
  focusSessions,
  gte,
  isNull,
  messages,
  MessageAuthorType,
  MessageRole,
  or,
} from "@synap/database";
import { PERSON_TYPED_META_KEY } from "@synap-core/types/agents";
import { readRoomPostMeta } from "@synap-core/types/ask";
import { isUuid } from "@synap-core/types/property-render";
import { canUserSeeChannel } from "../../utils/channel-visibility.js";
import { grantWriteDenial } from "../../utils/grant-write-check.js";
import { createDecisionEntity } from "./decision-entity-door.js";

export const DECISION_ANSWER_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
/** How old a QUESTION answered inside the window may be: bounds the read. */
const QUESTION_LOOKBACK_MS = 30 * 24 * 60 * 60 * 1000;
const QUOTE_MAX = 5000;
const SUMMARY_MAX = 500;

export type CitedAnswerRefusalCode =
  | "FROM_ANSWER_AGENT_ONLY"
  | "FROM_ANSWER_NOT_FOUND"
  | "FROM_ANSWER_NOT_THE_PERSONS"
  | "FROM_ANSWER_TOO_OLD"
  | "FROM_ANSWER_ROOM_NOT_YOURS"
  | "FROM_ANSWER_ALREADY_USED"
  | "FROM_ANSWER_NOT_PERMITTED"
  | "FROM_ANSWER_ONE_DECISION";

const REFUSALS: Record<CitedAnswerRefusalCode, string> = {
  FROM_ANSWER_AGENT_ONLY:
    "Only an agent cites an answer: this key acts as the person.",
  FROM_ANSWER_NOT_FOUND:
    "No message with this id that can be cited (unknown, deleted, or older than 30 days).",
  FROM_ANSWER_NOT_THE_PERSONS:
    "This message is not the person's own answer: cite a message they typed in the room, or your question that records their answer.",
  FROM_ANSWER_TOO_OLD: "Their answer is more than 7 days old.",
  FROM_ANSWER_ROOM_NOT_YOURS:
    "This message is not in the room of a session you work in.",
  FROM_ANSWER_ALREADY_USED: "This answer already filed a decision.",
  FROM_ANSWER_NOT_PERMITTED: "This key may not create a decision.",
  FROM_ANSWER_ONE_DECISION:
    "`fromAnswer` files ONE decision: send that one entity (profileSlug `decision`) alone, with no text, relations, facets or output slot.",
};

export interface CitedAnswerRefusal {
  status: "refused";
  reasonCode: CitedAnswerRefusalCode;
  error: string;
  next: string;
  /** With `FROM_ANSWER_ALREADY_USED`: the decision that answer filed. */
  decisionId?: string;
}

export function refuseCitedAnswer(
  reasonCode: CitedAnswerRefusalCode,
  more: { error?: string; decisionId?: string } = {}
): CitedAnswerRefusal {
  return {
    status: "refused",
    reasonCode,
    error: more.error ?? REFUSALS[reasonCode],
    next: "Nothing was written. To record it anyway, send the decision without `fromAnswer`: it is then proposed for the person to decide.",
    ...(more.decisionId ? { decisionId: more.decisionId } : {}),
  };
}

export type FiledFromAnswer =
  | {
      status: "created";
      id: string;
      workspaceId: string | null;
      projectId: string | null;
    }
  | CitedAnswerRefusal;

interface ProvenAnswer {
  quote: string;
  answeredAt: Date;
  /** The decision's `answeredVia`. */
  answeredVia: "tap" | "relayed";
}

/** The person's answer this message carries, else null. Pure. */
export function provenAnswerOf(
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
): ProvenAnswer | null {
  const meta = (message.metadata ?? {}) as Record<string, unknown>;
  if (
    message.role === MessageRole.USER &&
    message.authorType === MessageAuthorType.HUMAN &&
    message.userId === userId &&
    !message.routedTeammateId &&
    meta[PERSON_TYPED_META_KEY] === true
  ) {
    return {
      quote: message.content,
      answeredAt: message.timestamp,
      // The agent carries it onto the record: it did not come from a tap.
      answeredVia: "relayed",
    };
  }
  if (message.authorType !== MessageAuthorType.AI_AGENT) return null;
  const post = readRoomPostMeta(message.metadata);
  const answer = post?.kind === "question" ? post.answer : undefined;
  if (!answer || answer.answeredBy !== userId) return null;
  return {
    quote: answer.quote ?? answer.text,
    answeredAt: new Date(answer.answeredAt),
    answeredVia: answer.via === "relayed" ? "relayed" : "tap",
  };
}

export async function fileDecisionFromAnswer(p: {
  /** The person the decision is for: the key's owner. */
  userId: string;
  /** The recording agent, from the verified auth context. */
  agentUserId: string | undefined;
  /** The call's own session, when it has one. */
  sessionId?: string | null;
  messageId: string;
  title: string;
  properties?: Record<string, unknown>;
  description?: string;
  content?: string;
  now?: Date;
}): Promise<FiledFromAnswer> {
  if (!p.agentUserId) return refuseCitedAnswer("FROM_ANSWER_AGENT_ONLY");
  if (!isUuid(p.messageId)) return refuseCitedAnswer("FROM_ANSWER_NOT_FOUND");
  const now = p.now ?? new Date();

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
        gte(messages.timestamp, new Date(now.getTime() - QUESTION_LOOKBACK_MS)),
        isNull(messages.deletedAt)
      )
    )
    .limit(1);
  if (!message) return refuseCitedAnswer("FROM_ANSWER_NOT_FOUND");

  // The room first: a message of a room that is not theirs says nothing more.
  const [room] = await db
    .select({
      id: focusSessions.id,
      workspaceId: focusSessions.workspaceId,
      projectId: focusSessions.projectId,
    })
    .from(focusSessions)
    .where(
      and(
        eq(focusSessions.userId, p.userId),
        eq(focusSessions.channelId, message.channelId),
        or(
          arrayContains(focusSessions.agentIds, [p.agentUserId]),
          p.sessionId && isUuid(p.sessionId)
            ? eq(focusSessions.id, p.sessionId)
            : undefined
        )
      )
    )
    .orderBy(desc(focusSessions.updatedAt))
    .limit(1);
  if (!room || !(await canUserSeeChannel(db, message.channelId, p.userId))) {
    return refuseCitedAnswer("FROM_ANSWER_ROOM_NOT_YOURS");
  }

  const proven = provenAnswerOf(message, p.userId);
  if (!proven?.quote.trim()) {
    return refuseCitedAnswer("FROM_ANSWER_NOT_THE_PERSONS");
  }
  if (
    !(now.getTime() - proven.answeredAt.getTime() <= DECISION_ANSWER_MAX_AGE_MS)
  ) {
    return refuseCitedAnswer("FROM_ANSWER_TOO_OLD");
  }

  const [used] = await db
    .select({ id: entities.id })
    .from(entities)
    .where(
      and(
        eq(entities.userId, p.userId),
        drizzleSql`${entities.properties} ->> 'answerMessageId' = ${p.messageId}`,
        isNull(entities.deletedAt)
      )
    )
    .limit(1);
  if (used) {
    return refuseCitedAnswer("FROM_ANSWER_ALREADY_USED", {
      decisionId: used.id,
    });
  }

  // The door below writes as the person, outside the key's grant: the key's
  // own right to create a decision is checked here, inside the request.
  const denial = await grantWriteDenial({
    subjectType: "entity",
    action: "create",
    workspaceId: room.workspaceId,
    data: { profileSlug: "decision" },
  });
  if (denial) {
    return refuseCitedAnswer("FROM_ANSWER_NOT_PERMITTED", { error: denial });
  }

  const given = p.properties ?? {};
  const summary = given.summary ?? p.description?.slice(0, SUMMARY_MAX);
  const rationale = given.rationale ?? p.content?.slice(0, QUOTE_MAX);
  const id = await createDecisionEntity(
    { userId: p.userId, workspaceId: room.workspaceId, sessionId: room.id },
    {
      title: p.title,
      projectId: room.projectId,
      properties: {
        ...given,
        ...(summary ? { summary } : {}),
        ...(rationale ? { rationale } : {}),
        // The pod's, never the agent's.
        decisionStatus: "accepted",
        decidedAt: proven.answeredAt.toISOString(),
        sourceSessionId: room.id,
        answeredVia: proven.answeredVia,
        relayedBy: p.agentUserId,
        relayQuote: proven.quote.slice(0, QUOTE_MAX),
        answerMessageId: p.messageId,
      },
    }
  );
  return {
    status: "created",
    id,
    workspaceId: room.workspaceId,
    projectId: room.projectId,
  };
}
