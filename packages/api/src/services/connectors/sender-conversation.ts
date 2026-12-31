/**
 * Which conversation an email sender's message lands in, for the inbound
 * doors that key a conversation by its sender (`landInboundMessage`, the
 * Mailgun route).
 *
 * A NEW conversation is keyed by the record the sender's address matches
 * (one conversation per client, bound to them), else by the address itself.
 * The match can change between two messages (a sender first unknown becomes
 * a known record), and an EXISTING conversation must go on by its own thread
 * whatever the match says now. So it is looked for first, in this account
 * (`userId`) and provider, under every key an earlier delivery may have
 * used: the address, and the record that holds it.
 */
import {
  and,
  asc,
  channels,
  ChannelType,
  db,
  eq,
  inArray,
  NoEntityReadFloorError,
  resolveIdentity,
} from "@synap/database";
import { createLogger } from "@synap-core/core";

const logger = createLogger({ module: "sender-conversation" });

export interface SenderConversation {
  /** The conversation's key: an existing one's own, else a new one's. */
  externalId: string;
  /** The record the address matches: a NEW conversation binds to it. */
  contextEntityId: string | null;
}

/**
 * The record the sender's address matches, or null. `bind`: the match as the
 * person may see it (a new conversation is bound to it). `key`: the record
 * holding the address, whoever may read it, only to find the account's OWN
 * conversation an earlier delivery keyed by it; it is never returned, bound
 * or named.
 */
async function addressMatch(
  userId: string,
  email: string,
  use: "bind" | "key"
): Promise<string | null> {
  try {
    const resolution = await resolveIdentity(db, {
      userId,
      signals: [{ type: "email", value: email }],
      ...(use === "key"
        ? {
            podWideBecause:
              "finds the asker's own existing conversation by the key an earlier delivery used; never returned, bound or named",
          }
        : {}),
    });
    return resolution.match === "strong" && resolution.entity
      ? resolution.entity.id
      : null;
  } catch (err) {
    // No floor to judge by is never answered by the address: it fails loudly.
    if (err instanceof NoEntityReadFloorError) throw err;
    logger.warn(
      { err },
      "sender-conversation: identity resolution failed — keying by the address"
    );
    return null;
  }
}

export async function senderConversation(args: {
  provider: string;
  userId: string;
  email: string;
}): Promise<SenderConversation> {
  const matched = await addressMatch(args.userId, args.email, "bind");
  const keyedBy = await addressMatch(args.userId, args.email, "key");
  const keys = [
    ...new Set(
      [args.email, args.email.trim().toLowerCase(), matched, keyedBy].filter(
        (k): k is string => !!k
      )
    ),
  ];
  const existing = await db.query.channels.findFirst({
    where: and(
      eq(channels.channelType, ChannelType.EXTERNAL),
      eq(channels.externalSource, args.provider),
      eq(channels.userId, args.userId),
      inArray(channels.externalId, keys)
    ),
    columns: { externalId: true },
    orderBy: [asc(channels.createdAt)],
  });
  return {
    externalId: existing?.externalId ?? matched ?? args.email,
    contextEntityId: matched,
  };
}
