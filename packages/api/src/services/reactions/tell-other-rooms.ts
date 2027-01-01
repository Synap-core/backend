/**
 * A thing or a document changed: every other room that names it gets a line.
 * The line carries its title only in a room where everybody may open it;
 * elsewhere it says what kind of thing changed.
 *
 * Each person is asked once per change, however many of the rooms they read.
 * Each line's id comes from the fact and the room, so a second run posts
 * nothing, and a retry posts only the lines that are missing.
 */
import {
  db,
  documents,
  entities,
  eq,
  insertChannelMessage,
} from "@synap/database";
import { MessageAuthorType, MessageRole } from "@synap/database/schema";
import { roomsNaming, type NamedItem } from "@synap/jobs/utils/rooms-naming.js";
import type { TellOtherRoomsJob } from "@synap/jobs/workers/tell-other-rooms.js";
import { peopleReadingChannel, readByAll } from "../../utils/read-by-all.js";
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

/** May everybody who reads a room open it? A room nobody reads: no. */
function openToRooms(item: NamedItem): (channelId: string) => Promise<boolean> {
  const opens = new Map<string, boolean>();
  return async (channelId) => {
    const readers = await peopleReadingChannel(channelId);
    if (readers.length === 0) return false;
    // Somebody already known not to open it: nobody else need be asked.
    if (readers.some((person) => opens.get(person) === false)) return false;
    for (const person of readers) {
      if (!opens.has(person)) {
        const open = await readByAll(
          item.subjectType,
          [item.subjectId],
          [person]
        );
        opens.set(person, open.has(item.subjectId));
      }
      if (!opens.get(person)) return false;
    }
    return true;
  };
}

/** How many lines were posted. */
export async function tellOtherRooms(job: TellOtherRoomsJob): Promise<number> {
  const rooms = await roomsNaming(job, job.sessionId);
  if (rooms.length === 0) return 0;
  const isOpenTo = openToRooms(job);
  const named = `The ${await nameOf(job)} was updated`;
  const unnamed =
    job.subjectType === "document" ? "A document changed" : "A record changed";
  let told = 0;
  for (const room of rooms) {
    const { inserted } = await insertChannelMessage({
      id: factMessageId(job.factId, room.channelId),
      channelId: room.channelId,
      userId: room.userId,
      role: MessageRole.SYSTEM,
      authorType: MessageAuthorType.BOT,
      content: `[Cross-channel update] ${
        (await isOpenTo(room.channelId)) ? named : unnamed
      } in another conversation.`,
      // A note for the room in the pod, never sent on to an outside tool.
      alreadyDelivered: true,
    });
    if (inserted) told++;
  }
  return told;
}
