/**
 * THE ONE READ of the rooms that name a thing or a document
 * (`channel_context_items`). The reactions reactor asks whether there is any
 * before it queues a job; the rule's effect asks which
 * (api `tell-other-rooms-effect.ts`).
 */
import {
  and,
  channelContextItems,
  db,
  eq,
  focusSessions,
} from "@synap/database";

/** A thing or a document a room can name. */
export interface NamedItem {
  subjectType: "entity" | "document";
  subjectId: string;
}

/** Read from an event's subject; null when no room can name it. Pure. */
export function namedItemOf(s: {
  subjectType: string;
  subjectId: string;
}): NamedItem | null {
  return s.subjectType === "entity" || s.subjectType === "document"
    ? { subjectType: s.subjectType, subjectId: s.subjectId }
    : null;
}

const namesIt = (item: NamedItem) =>
  and(
    eq(channelContextItems.objectType, item.subjectType),
    eq(channelContextItems.objectId, item.subjectId)
  );

/**
 * Does any room name it? One probe of `channel_context_object_idx`
 * (object_type, object_id), run for every edit, so it stops at the first row.
 */
export async function isNamedInARoom(item: NamedItem): Promise<boolean> {
  const rows = await db
    .select({ id: channelContextItems.id })
    .from(channelContextItems)
    .where(namesIt(item))
    .limit(1);
  return rows.length > 0;
}

/**
 * The rooms that name it, each once, whoever named it there. `exceptSessionId`:
 * the session the edit was made in, whose own room already knows.
 */
export async function roomsNaming(
  item: NamedItem,
  exceptSessionId: string | null
): Promise<Array<{ channelId: string; userId: string }>> {
  const rows = await db
    .select({
      channelId: channelContextItems.channelId,
      userId: channelContextItems.userId,
    })
    .from(channelContextItems)
    .where(namesIt(item));
  const rooms = new Map(rows.map((r) => [r.channelId, r] as const));
  if (exceptSessionId && rooms.size > 0) {
    const [session] = await db
      .select({ channelId: focusSessions.channelId })
      .from(focusSessions)
      .where(eq(focusSessions.id, exceptSessionId))
      .limit(1);
    if (session?.channelId) rooms.delete(session.channelId);
  }
  return [...rooms.values()];
}
