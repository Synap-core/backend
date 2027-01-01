/**
 * A SESSION'S ROOM IS ITS OWN. The conversation of a record, a document or a
 * goal (an object room) is read by everyone who can open that object, and the
 * pod writes a session's own content into its room: an object room is never one.
 *
 * A start asked from such a conversation keeps where it was asked
 * (`metadata.originChannelId`), so the next turn there finds the same session;
 * an update that names one as the room is refused.
 */
import { and, db, drizzleSql, eq, or } from "@synap/database";
import { channels, ChannelType, focusSessions } from "@synap/database/schema";
import {
  isObjectRoomType,
  type ObjectRoomType,
} from "@synap/database/channel-visibility";
import { ORIGIN_CHANNEL_META_KEY } from "./session-metadata.js";

/** The object whose conversation `channelId` is, or null for any other channel. */
export async function objectRoomOf(
  database: Pick<typeof db, "select">,
  channelId: string
): Promise<ObjectRoomType | null> {
  const [room] = await database
    .select({
      channelType: channels.channelType,
      contextObjectType: channels.contextObjectType,
    })
    .from(channels)
    .where(eq(channels.id, channelId))
    .limit(1);
  return room?.channelType === ChannelType.GROUP &&
    isObjectRoomType(room.contextObjectType)
    ? room.contextObjectType
    : null;
}

/** What a start says when it was asked from an object's conversation. */
export function ownRoomNote(type: ObjectRoomType): string {
  return type === "track"
    ? "This conversation belongs to the goal, so the session has its own room. To take charge of the goal, use synap_update_session holds."
    : `This conversation belongs to the ${type === "document" ? "document" : type === "view" ? "view" : "record"}, so the session has its own room.`;
}

/** Why an update may not name an object's conversation as the room. */
export function roomRefusal(type: ObjectRoomType): string {
  if (type === "track") {
    return "A goal's conversation is not a session's room: leave channelId out, then take charge with synap_update_session holds.";
  }
  if (type === "view") {
    return "A view's conversation is not a session's room: leave channelId out so the session keeps its own room.";
  }
  return type === "document"
    ? "A document's conversation is not a session's room: leave channelId out so the session keeps its own room."
    : "A record's conversation is not a session's room: leave channelId out, and to work on the record pass it as subjectEntityId.";
}

/**
 * The sessions a turn in `channelId` belongs to: those whose room it is, and
 * `userId`'s own that were started from it.
 */
export function conversationSessionWhere(channelId: string, userId: string) {
  return or(
    eq(focusSessions.channelId, channelId),
    and(
      eq(focusSessions.userId, userId),
      drizzleSql`${focusSessions.metadata} ->> ${ORIGIN_CHANNEL_META_KEY} = ${channelId}`
    )
  )!;
}
