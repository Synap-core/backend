/**
 * The `tell_other_rooms` effect (`builtin:edited-thing-told-in-its-rooms`,
 * `builtin:moved-thing-told-in-its-rooms`): a thing or a document changed, so
 * every other room that names it gets a line.
 *
 * An act: each line's id comes from the fact and the room, so a second delivery
 * posts nothing, and a retry posts only the lines that are missing
 * (`insertChannelMessage`). A failure throws and the job retries.
 */
import {
  db,
  documents,
  entities,
  eq,
  insertChannelMessage,
} from "@synap/database";
import { MessageAuthorType, MessageRole } from "@synap/database/schema";
import type { ReactionEffect } from "@synap/jobs/utils/reaction-effects.js";
import type {
  PlannedAct,
  ReactionTrigger,
} from "@synap/jobs/utils/reactions.js";
import {
  isNamedInARoom,
  namedItemOf,
  roomsNaming,
  type NamedItem,
} from "@synap/jobs/utils/rooms-naming.js";
import { factMessageId } from "./fact-message-id.js";

/** What changed, as the line names it: `document "Q3 plan"`. */
async function nameOf(item: NamedItem): Promise<string> {
  if (item.subjectType === "document") {
    const [doc] = await db
      .select({ title: documents.title })
      .from(documents)
      .where(eq(documents.id, item.subjectId))
      .limit(1);
    return `document "${doc?.title || item.subjectId}"`;
  }
  const [entity] = await db
    .select({ title: entities.title, type: entities.type })
    .from(entities)
    .where(eq(entities.id, item.subjectId))
    .limit(1);
  return `${entity?.type || "entity"} "${entity?.title || item.subjectId}"`;
}

async function tellingOf(t: ReactionTrigger): Promise<PlannedAct[]> {
  const item = namedItemOf(t);
  // Read again: another rule may have queued this job.
  if (!item || !(await isNamedInARoom(item))) return [];
  return [
    {
      kind: "act",
      target: item,
      to: "tell_other_rooms",
      toCategory: "active",
      expectedFrom: null,
      ownerUserId: t.userId,
      detail: { factId: t.transitionId, sessionId: t.sessionId ?? null },
      say: {
        name: item.subjectType === "document" ? "a document" : "a thing",
        applied: "Told the other rooms that name it that it changed.",
      },
    },
  ];
}

export const tellOtherRoomsReactionEffect: ReactionEffect = {
  key: "tell_other_rooms",
  plan: tellingOf,
  planFact: tellingOf,
  async apply(write) {
    const item = namedItemOf(write.target);
    if (!item) return { status: "unchanged" };
    const rooms = await roomsNaming(
      item,
      write.detail.sessionId as string | null
    );
    if (rooms.length === 0) return { status: "unchanged" };
    const content = `[Cross-channel update] The ${await nameOf(item)} was updated in another conversation.`;
    let told = 0;
    for (const room of rooms) {
      const { inserted } = await insertChannelMessage({
        id: factMessageId(String(write.detail.factId), room.channelId),
        channelId: room.channelId,
        userId: room.userId,
        role: MessageRole.SYSTEM,
        authorType: MessageAuthorType.BOT,
        content,
        // A note for the room in the pod, never sent on to an outside tool.
        alreadyDelivered: true,
      });
      if (inserted) told++;
    }
    return told > 0
      ? { status: "applied", transitionIds: [] }
      : { status: "unchanged" };
  },
};
