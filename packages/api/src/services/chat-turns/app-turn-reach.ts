/**
 * Which conversations an app's chat turn may run in (`POST /api/hub/chat/turns`
 * and its events and cancel doors): only the person's own AI conversations, a
 * personal or a thread channel. A group or session room would wake other
 * agents, whose turns are not signed under the person's Synap AI ceiling.
 */
import { and, db, eq } from "@synap/database";
import { channels, ChannelType } from "@synap/database/schema";

export interface OwnAiConversation {
  /** null = pod-wide (the person's own AI thread has no workspace). */
  workspaceId: string | null;
}

/** The channel, when it is one of `userId`'s own AI conversations; else undefined. */
export async function readOwnAiConversation(
  channelId: string,
  userId: string
): Promise<OwnAiConversation | undefined> {
  const row = await db.query.channels.findFirst({
    where: and(eq(channels.id, channelId), eq(channels.userId, userId)),
    columns: { channelType: true, workspaceId: true },
  });
  if (
    !row ||
    (row.channelType !== ChannelType.PERSONAL &&
      row.channelType !== ChannelType.THREAD)
  ) {
    return undefined;
  }
  return { workspaceId: row.workspaceId };
}
