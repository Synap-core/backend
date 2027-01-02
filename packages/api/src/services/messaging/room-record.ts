/**
 * WHICH RECORD IS A MESSAGE ABOUT, for `channel_message.created`: ids and flags
 * only, never words.
 *
 * Only a message in the record's SHARED room (where a ⌘K line lands) names it:
 * everybody who reads the record reads that room. A private thread about a
 * record, or a space's own room on it, names nothing.
 */
import { and, db, eq, isNull } from "@synap/database";
import { channels, ChannelType, entities } from "@synap/database/schema";
import { OBJECT_ROOM_LENS_KEY } from "@synap/database/channel-visibility";
import { entityReadVisibleWhere } from "../../access/entity-read-floor.js";
import { conversationHolder } from "../focus-sessions/conversation-holder.js";

export interface RoomRecord {
  entityId: string;
  profileSlug: string;
  /** The record's own space; null when it lives in none. */
  entityWorkspaceId: string | null;
  /** A session is in charge of the record's conversation. */
  sessionInCharge: boolean;
}

/**
 * Null when the room is no record's, or the sender does not read the record.
 * A failed read throws.
 */
export async function readRoomRecord(
  channel: Pick<
    typeof channels.$inferSelect,
    "id" | "channelType" | "contextObjectType" | "contextObjectId" | "metadata"
  >,
  userId: string
): Promise<RoomRecord | null> {
  const lens = (channel.metadata as Record<string, unknown> | null)?.[
    OBJECT_ROOM_LENS_KEY
  ];
  if (
    channel.channelType !== ChannelType.GROUP ||
    channel.contextObjectType !== "entity" ||
    !channel.contextObjectId ||
    lens != null
  ) {
    return null;
  }
  const [record] = await db
    .select({
      id: entities.id,
      type: entities.type,
      workspaceId: entities.workspaceId,
    })
    .from(entities)
    .where(
      and(
        eq(entities.id, channel.contextObjectId),
        isNull(entities.deletedAt),
        entityReadVisibleWhere(userId)
      )
    )
    .limit(1);
  if (!record) return null;
  return {
    entityId: record.id,
    profileSlug: record.type,
    entityWorkspaceId: record.workspaceId,
    sessionInCharge: (await conversationHolder(db, channel.id)) !== null,
  };
}
