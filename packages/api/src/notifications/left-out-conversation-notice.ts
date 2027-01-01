/**
 * "It left your conversation out", "it did not start on a message": the words
 * of the built-in rule `builtin:left-out-conversation-told`, sent by the
 * `notify` effect to the automation's PERSON (its owner, or whom its owner, an
 * agent, acts for) and to nobody else: that a conversation exists is theirs too.
 * No conversation is named.
 */
import { db, personOfOwner } from "@synap/database";
import { isReactionFact } from "@synap/jobs/utils/reactions.js";
import {
  leftOutGroupKey,
  notSharedWith,
} from "@synap/jobs/utils/left-out-conversations.js";
import { AutomationConversationLeftOutPayload } from "@synap-core/types/fact-catalog";
import type { ReactionNoticeBuilder } from "../services/reactions/notify-effect.js";

/** Lowercase name first: the producer allowlist scans for it. */
const notificationType = "automation.conversation_left_out" as const;
export const LEFT_OUT_NOTIFICATION_TYPE = notificationType;

export const leftOutConversationNotice: ReactionNoticeBuilder = async ({
  target,
  facts,
  transition,
}) => {
  if (target.subjectType !== "automation" || !isReactionFact(transition))
    return null;
  const fact = AutomationConversationLeftOutPayload.safeParse(transition.data);
  const to = await personOfOwner(db, facts.ownerUserId);
  if (!fact.success || !to) return null;
  const { what, inSpace } = fact.data;
  const name = facts.name ?? "An automation";
  if (what === "records") {
    return {
      to,
      sourceType: "automation",
      sourceId: target.subjectId,
      groupKey: leftOutGroupKey(target.subjectId, what),
      data: {
        title: `${name} left records out`,
        body: `Other people read what it writes, and some records it found are not readable by everybody ${inSpace ? "in this space" : "on this pod"}. It ran without them: the run says how many, to you only.`,
      },
    };
  }
  if (what === "record_start") {
    return {
      to,
      sourceType: "automation",
      sourceId: target.subjectId,
      groupKey: leftOutGroupKey(target.subjectId, what),
      data: {
        title: `${name} did not start on a record`,
        body: "It is set to read the whole pod, so everybody on this pod can read what it writes, and some of them cannot read that record. It stays off for records like this one. Set it to read its space only to have it start.",
      },
    };
  }
  const why = `Other people read what it writes, and your conversation is not shared ${notSharedWith(inSpace)}.`;
  return {
    to,
    sourceType: "automation",
    sourceId: target.subjectId,
    groupKey: leftOutGroupKey(target.subjectId, what),
    data:
      what === "read"
        ? {
            title: `${name} left conversations out`,
            body: `${why} It ran without them: the run says how many, to you only. The others see that it ran, not what its next steps did.`,
          }
        : {
            title: `${name} did not start on a message`,
            body:
              what === "start"
                ? `${why} It stays off for messages like this one.`
                : "The message does not say which conversation it is from, so nobody can tell who may read it.",
          },
  };
};
