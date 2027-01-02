/**
 * May this person link that outside channel (Discord, Telegram, …) as they ask
 * (Hub `POST /channels`)? One yes or no: the refusal is one sentence, whatever
 * the reason, so it tells nothing of a channel or an item they cannot see.
 *
 *   the channel   a new one, or their own (`resolveOrCreateExternalChannel`
 *                 asks the same again as it writes). The pod's mailbox: a pod
 *                 admin's to add to (`mayRegisterConversation`);
 *   the spaces    the one it goes to and the one it is in: theirs to write in;
 *   its links     the item and the parent: theirs to read. An item that does
 *                 not exist yet may be linked: a new client's id, while its
 *                 approval waits.
 */
import { TRPCError } from "@trpc/server";
import { db } from "@synap/database";

import { contextTargetFor } from "../../routers/channels/context-rebind.js";
import { isUuid } from "@synap-core/types/property-render";
import { canUserSeeChannel } from "../../utils/channel-visibility.js";
import { assertWorkspaceWrite } from "../../utils/workspace-write-access.js";
import { resolveExternalChannel } from "../connectors/inbound-recorder.js";
import { mayRegisterConversation } from "../connectors/sees-conversation.js";

export const CHANNEL_LINK_REFUSED =
  "This channel cannot be linked here with your access.";

const mayWriteIn = async (
  userId: string,
  workspaceId: string
): Promise<boolean> => {
  try {
    await assertWorkspaceWrite(db, userId, { workspaceId });
    return true;
  } catch (err) {
    if (err instanceof TRPCError && err.code === "FORBIDDEN") return false;
    throw err;
  }
};

export async function mayLinkExternalChannel(input: {
  userId: string;
  agentUserId?: string | null;
  workspaceId: string;
  provider: string;
  externalId: string;
  context: { type: string; id: string } | null;
  parentChannelId: string | null;
}): Promise<boolean> {
  const { userId, workspaceId, context, parentChannelId } = input;
  if (!(await mayRegisterConversation(userId, input.provider))) return false;
  const existing = await resolveExternalChannel(input);
  if (existing && existing.userId !== userId) return false;
  const spaces = new Set([workspaceId, existing?.workspaceId ?? workspaceId]);
  for (const id of spaces) if (!(await mayWriteIn(userId, id))) return false;
  if (
    context &&
    (await contextTargetFor(context.type, context.id, input)) === "hidden"
  )
    return false;
  return (
    !parentChannelId ||
    (isUuid(parentChannelId) &&
      (await canUserSeeChannel(db, parentChannelId, userId)))
  );
}
