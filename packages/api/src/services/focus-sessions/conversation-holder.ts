/**
 * WHO HOLDS AN OBJECT'S CONVERSATION, the reads. Kept apart from the door that
 * sets it (`object-hold.ts`): the answer door, the change feed and the wakes
 * read these, and the setting door loads the permission engine, which loads
 * them back (an import circle).
 *
 * The holder is named on the object's room (`channels.metadata.holder`); a
 * named session that is not `active` holds nothing.
 */
import {
  db,
  and,
  desc,
  eq,
  inArray,
  drizzleSql,
  uuidFromTextSql,
  channels,
  ChannelStatus,
  ChannelType,
  focusSessions,
  sessionRunners,
} from "@synap/database";
import {
  channelVisibilityWhere,
  isObjectRoomType,
  OBJECT_ROOM_CONTEXT_TYPES,
} from "../../utils/channel-visibility.js";

// Literal keys, not parameters: the text must match `channels_room_holder_idx`.
export const holderSessionId = drizzleSql<
  string | null
>`(${channels.metadata} -> 'holder' ->> 'sessionId')`;
export const isHeld = drizzleSql`(${channels.metadata} -> 'holder') IS NOT NULL`;

export interface ConversationHolder {
  sessionId: string;
  status: string;
  /** When its newest runner was last seen; null when none ever was. */
  lastSeenAt: string | null;
}

/**
 * The live holder of the room `channelId`, or null. FACTS ONLY, with NO reader
 * check: the caller checks who may see the room and the session before saying
 * anything about either.
 */
export async function conversationHolder(
  database: typeof db,
  channelId: string
): Promise<ConversationHolder | null> {
  const [row] = await database
    .select({ sessionId: focusSessions.id, status: focusSessions.status })
    .from(channels)
    .innerJoin(
      focusSessions,
      // The text is cast, never the key: the join walks the primary key.
      eq(focusSessions.id, uuidFromTextSql(holderSessionId))
    )
    .where(
      and(
        eq(channels.id, channelId),
        // Only an object's room has a holder: the same key on any other channel
        // (an imported conversation's own metadata) names nobody.
        eq(channels.channelType, ChannelType.GROUP),
        inArray(channels.contextObjectType, [...OBJECT_ROOM_CONTEXT_TYPES]),
        eq(channels.status, ChannelStatus.ACTIVE),
        eq(focusSessions.status, "active")
      )
    )
    .limit(1);
  if (!row) return null;
  const [runner] = await database
    .select({ lastSeenAt: sessionRunners.lastSeenAt })
    .from(sessionRunners)
    .where(eq(sessionRunners.sessionId, row.sessionId))
    .orderBy(desc(sessionRunners.lastSeenAt))
    .limit(1);
  return { ...row, lastSeenAt: runner?.lastSeenAt?.toISOString() ?? null };
}

/** The session in charge of an object's room, with its person. FACTS ONLY. */
export async function holderSessionOf(
  channelId: string
): Promise<{ id: string; userId: string } | null> {
  const holder = await conversationHolder(db, channelId);
  if (!holder) return null;
  const [session] = await db
    .select({ id: focusSessions.id, userId: focusSessions.userId })
    .from(focusSessions)
    .where(eq(focusSessions.id, holder.sessionId))
    .limit(1);
  return session ?? null;
}

/** The object rooms `sessionId` is named on that `userId` may still read. */
export async function heldRooms(sessionId: string, userId: string) {
  const named = [
    isHeld,
    eq(holderSessionId, sessionId),
    eq(channels.channelType, ChannelType.GROUP),
    eq(channels.status, ChannelStatus.ACTIVE),
  ];
  // Most sessions hold no room, and planning the reader check costs far more
  // than this read. It only answers "is there one": rows come from the checked
  // read below, never from here.
  const [held] = await db
    .select({ channelId: channels.id })
    .from(channels)
    .where(and(...named))
    .limit(1);
  if (!held) return [];
  const rows = await db
    .select({
      channelId: channels.id,
      type: channels.contextObjectType,
      id: channels.contextObjectId,
    })
    .from(channels)
    .where(and(...named, channelVisibilityWhere(userId)));
  return rows.flatMap((r) =>
    isObjectRoomType(r.type) && r.id
      ? [{ channelId: r.channelId, type: r.type, id: r.id }]
      : []
  );
}

/**
 * The object room each of `sessionIds` holds (session id → room id), for a
 * caller that already reads those sessions. FACTS ONLY, no reader check.
 */
export async function heldRoomIds(
  sessionIds: readonly string[]
): Promise<Map<string, string>> {
  if (sessionIds.length === 0) return new Map();
  const rows = await db
    .select({ sessionId: holderSessionId, channelId: channels.id })
    .from(channels)
    .where(
      and(
        isHeld,
        inArray(holderSessionId, [...sessionIds]),
        eq(channels.channelType, ChannelType.GROUP),
        inArray(channels.contextObjectType, [...OBJECT_ROOM_CONTEXT_TYPES]),
        eq(channels.status, ChannelStatus.ACTIVE)
      )
    );
  return new Map(
    rows.flatMap((r) => (r.sessionId ? [[r.sessionId, r.channelId]] : []))
  );
}
