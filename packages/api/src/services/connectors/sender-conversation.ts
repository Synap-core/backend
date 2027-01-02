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
import { createHash } from "node:crypto";
import {
  and,
  asc,
  channels,
  ChannelType,
  db,
  eq,
  inArray,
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

const digest = (value: string) =>
  createHash("sha256").update(value).digest("hex");

/** What every fingerprint begins with. No address is read out of such a key. */
export const FINGERPRINT_PREFIX = "unaddressed:";

const fingerprintsOf = (userId: string) =>
  `${FINGERPRINT_PREFIX}${digest(userId).slice(0, 16)}:`;

/** Is `key` a fingerprint of this person's: their prefix, then a digest? */
export function isOwnFingerprint(userId: string, key: string): boolean {
  const theirs = fingerprintsOf(userId);
  return (
    key.startsWith(theirs) && /^[0-9a-f]{64}$/.test(key.slice(theirs.length))
  );
}

/**
 * The key of a conversation that is its person's own in the pod's mailbox
 * (`resolveOrCreateExternalChannel`): a fingerprint of the person and of the
 * key they named, whatever it is. It gives no address to answer and holds
 * nobody else's key. A key that is one of theirs already is kept.
 */
export function ownFingerprint(userId: string, key: string): string {
  if (isOwnFingerprint(userId, key)) return key;
  const named = key.includes("@") ? key.trim().toLowerCase() : key;
  return `${fingerprintsOf(userId)}${digest(named)}`;
}

/** The record the sender's address matches, or null. */
async function addressMatch(
  userId: string,
  email: string
): Promise<string | null> {
  try {
    const resolution = await resolveIdentity(db, {
      userId,
      signals: [{ type: "email", value: email }],
    });
    return resolution.match === "strong" && resolution.entity
      ? resolution.entity.id
      : null;
  } catch (err) {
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
  const matched = await addressMatch(args.userId, args.email);
  const named = [args.email, args.email.trim().toLowerCase(), matched].filter(
    (k): k is string => !!k
  );
  const keys = [
    ...new Set([...named, ...named.map((k) => ownFingerprint(args.userId, k))]),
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
