/**
 * MAY THEY WRITE IN THIS OUTSIDE CONVERSATION? The conversations the pod keeps
 * are read by the channel rule (`utils/channel-visibility.ts`); who reads one
 * may ask for a message in it, and answer for one.
 */
import {
  and,
  ChannelType,
  channels,
  db,
  drizzleSql,
  eq,
  or,
} from "@synap/database";
import { channelVisibilityWhere } from "../../utils/channel-visibility.js";

/**
 * Does `userId` see the conversation of this outside thread? Null when the pod
 * keeps none. Every one a send could pick (`externalId`) is theirs to see:
 * which one it picks is not the caller's to say. One brought in by hand has
 * its thread in `externalChannelId` only, as the inbox lists it: it counts
 * where no other is kept, so it opens, and closes, nobody else's.
 */
export async function seesConversation(
  userId: string,
  threadId: string
): Promise<boolean | null> {
  const kept = await db
    .select({
      externalId: channels.externalId,
      seen: drizzleSql<boolean>`coalesce((${channelVisibilityWhere(userId)}), false)`,
    })
    .from(channels)
    .where(
      and(
        eq(channels.channelType, ChannelType.EXTERNAL),
        or(
          eq(channels.externalId, threadId),
          eq(channels.externalChannelId, threadId)
        )
      )
    );
  if (kept.length === 0) return null;
  const sentOn = kept.filter((row) => row.externalId === threadId);
  return sentOn.length > 0
    ? sentOn.every((row) => row.seen === true)
    : kept.some((row) => row.seen === true);
}
