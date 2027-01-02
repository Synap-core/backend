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
import { replyAddressOf } from "../../connectors/ProtonConnector.js";
import { channelVisibilityWhere } from "../../utils/channel-visibility.js";
import { isPodAdmin } from "../../utils/workspace-role.js";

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

/**
 * The connector that sends from the pod's own mailbox, whoever asks. It is
 * the channel's `externalSource`, which is what picks the connector.
 */
export const POD_MAILBOX = "proton";

/** Said to a person who may not send from the pod's mailbox. */
export const POD_MAILBOX_MESSAGE =
  "This goes out from the pod's mailbox: a pod admin sends it. Nothing was sent.";

/** Said to a pod admin when the conversation keeps no address. */
export const NO_ADDRESS_MESSAGE =
  "This conversation has no address to answer to. Nothing was sent.";

/**
 * Why nothing goes out: they do not see it, they are not a pod admin, or the
 * conversation keeps no address.
 */
export type MailboxRefusal = "unseen" | "not_admin" | "no_address";

/** What a refusal says, to somebody who sees the conversation. */
export const mailboxRefusalMessage = (
  refusal: Exclude<MailboxRefusal, "unseen">
): string =>
  refusal === "not_admin" ? POD_MAILBOX_MESSAGE : NO_ADDRESS_MESSAGE;

/**
 * May `personId` send, or approve, a message that goes out from the pod's
 * mailbox? Only a pod admin who sees the conversation, and only where there is an
 * address to answer. Null when they may, and for every conversation that goes
 * out another way. `unseen` is answered as a conversation that is not there. A
 * failed read throws.
 *
 * Name the channel when the send has one. `source` is that channel's
 * `externalSource`, when the caller has read it.
 */
export async function mailboxSendRefusal(
  personId: string,
  to: { channelId: string; source?: string | null } | { threadId: string }
): Promise<MailboxRefusal | null> {
  if ("source" in to && to.source !== POD_MAILBOX) return null;
  const kept = await db
    .select({
      seen: drizzleSql<boolean>`coalesce((${channelVisibilityWhere(personId)}), false)`,
      externalId: channels.externalId,
      metadata: channels.metadata,
    })
    .from(channels)
    .where(
      and(
        eq(channels.channelType, ChannelType.EXTERNAL),
        eq(channels.externalSource, POD_MAILBOX),
        "threadId" in to
          ? eq(channels.externalId, to.threadId)
          : eq(channels.id, to.channelId)
      )
    );
  if (kept.length === 0) return null;
  if (!kept.every((row) => row.seen === true)) return "unseen";
  if (!(await isPodAdmin(personId))) return "not_admin";
  return kept.every((row) => replyAddressOf(row)) ? null : "no_address";
}

/**
 * May `personId` register a conversation of the pod's mailbox? A pod admin, or
 * their bridge (its key acts for them): what is registered says where a reply
 * goes. Anybody may for every other service. A failed read throws.
 */
export async function mayRegisterConversation(
  personId: string,
  provider: string
): Promise<boolean> {
  return provider !== POD_MAILBOX || (await isPodAdmin(personId));
}

/** Said to a person who may not register a conversation of the pod's mailbox. */
export const MAILBOX_REGISTER_MESSAGE =
  "Conversations of the pod's mailbox are added by a pod admin. Nothing was added.";
