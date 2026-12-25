/**
 * What an email on a person's channel needs before it can be asked for or
 * sent: from which of the owner's mailboxes, to which address of the person,
 * with which subject. Read when it is filed (the request shows all three) and
 * again when it is approved: what goes out is what was shown, or nothing does.
 *
 * Nothing here sends or picks: two mailboxes or two addresses wait for the
 * person, a changed address asks again.
 */
import { db, and, eq, isNull, inArray } from "@synap/database";
import { entities, messagingAccounts } from "@synap/database/schema";
import { createLogger } from "@synap-core/core";
import type { FailureErrorClass } from "@synap-core/types/failures";
import {
  chooseAccountToSendFrom,
  heldSend,
  noAccountToSendFrom,
  type HeldSend,
} from "../services/channels/held-sends.js";
import {
  channelMeta,
  channelPersonId,
  type SendChannel,
} from "./channel-send.js";
import {
  GMAIL_PROVIDER,
  GoogleMail,
  isMailProvider,
  refreshGoogleMailboxes,
} from "./google-mail.js";
import { isMailAddress } from "./mail-mime.js";
import { entityReadVisibleWhere } from "../access/entity-read-floor.js";

const logger = createLogger({ module: "mail-send" });

export interface MailSend {
  /** The mailbox it goes out from (its connection), and its address. */
  accountId: string;
  from: string;
  key: string;
  to: string;
  subject: string;
}

export type MailRead =
  | { kind: "ready"; mail: MailSend }
  /**
   * An approved request that did not show all of this yet (it was kept while
   * no mailbox was connected): it shows it now and is approved again.
   */
  | { kind: "show"; mail: MailSend }
  /** Waits for the person: filed with its text, sendable later. */
  | { kind: "hold"; hold: HeldSend; known: Partial<MailSend> }
  /** Nothing is filed: the caller fixes it, or the read failed. */
  | { kind: "refused"; error: string; errorClass: FailureErrorClass };

/** The addresses on a record's email field, as written, each once. */
export function addressesOf(properties: unknown): string[] {
  const p = (properties ?? {}) as Record<string, unknown>;
  const all = [p.email, p.emails].flat().filter((v) => typeof v === "string");
  const seen = new Map<string, string>();
  for (const part of all.join(",").split(/[,;\s]+/)) {
    const address = part.replace(/^mailto:/i, "");
    if (isMailAddress(address) && !seen.has(address.toLowerCase()))
      seen.set(address.toLowerCase(), address);
  }
  return [...seen.values()];
}

const waits = (reason: string, errorClass: HeldSend["errorClass"]) =>
  ({
    ...heldSend(reason, new Date(), "no_connection"),
    errorClass,
  }) as HeldSend;

/**
 * A read that failed just now, in our words: the fault itself goes to the log,
 * never into an answer (it can carry a query, an address). An approved request
 * is still there.
 */
function notRead(what: string, approved: boolean, err: unknown): MailRead {
  logger.warn({ err, what }, "a mail was not sent: a read failed");
  return {
    kind: "refused",
    errorClass: "transient",
    error: approved
      ? `Nothing was sent: ${what} could not be read just now. The request is kept: approve it again in a moment.`
      : `Nothing was sent or kept: ${what} could not be read just now. Run it again in a moment.`,
  };
}

/**
 * Read a mail on this channel. Null when it is not one this module sends:
 * another tool's channel, or a mailbox connected another way.
 */
export async function readMailSend(args: {
  channel: SendChannel;
  accountId: string | null | undefined;
  toAddress: string | null | undefined;
  subject: string | null | undefined;
  /** The sender the request showed. */
  fromAddress: string | null | undefined;
  /** An approved request: only what it showed goes out. */
  approved: boolean;
}): Promise<MailRead | null> {
  const { channel } = args;
  const shown = args.approved && !!args.fromAddress && !!args.toAddress;
  if (!isMailProvider(channel.externalSource)) return null;
  try {
    await refreshGoogleMailboxes(channel.userId);
  } catch (err) {
    return notRead("your Google mailboxes", args.approved, err);
  }
  const connected = (
    await db
      .select({
        externalId: messagingAccounts.externalId,
        name: messagingAccounts.displayName,
        metadata: messagingAccounts.metadata,
      })
      .from(messagingAccounts)
      .where(
        and(
          eq(messagingAccounts.userId, channel.userId),
          inArray(messagingAccounts.provider, [GMAIL_PROVIDER, "email"]),
          eq(messagingAccounts.status, "connected")
        )
      )
  ).map((r) => ({
    ...r,
    meta: (r.metadata ?? {}) as Record<string, unknown>,
  }));
  const google = connected.filter((r) => r.meta.via === "google");
  const subject = args.subject?.trim() ?? "";
  // Only a Google mailbox can start a conversation with its subject.
  const needsGoogle = !channel.externalId && !!subject;
  const able = needsGoogle && google.length > 0 ? google : connected;
  const wanted = args.accountId || (channelMeta(channel).accountId as string);
  // A request that showed no sender yet is not tied to a mailbox that is gone,
  // nor to one that cannot send it.
  const named =
    args.approved && !shown && !able.some((r) => r.externalId === wanted)
      ? null
      : wanted;
  const chosen = named
    ? connected.find((r) => r.externalId === named)
    : able.length === 1
      ? able[0]
      : undefined;
  if (needsGoogle && chosen && chosen.meta.via !== "google") {
    return {
      kind: "hold",
      known: { accountId: chosen.externalId, subject },
      hold: waits(
        `${chosen.name || "This mailbox"} is connected in a way that cannot send a first email with its subject. It was not sent. Connect your Google account in Sources, then approve this.`,
        "no_subject"
      ),
    };
  }
  // A mailbox connected another way keeps its own connector.
  if (
    chosen
      ? chosen.meta.via !== "google"
      : connected.length > 0 && google.length === 0
  )
    return null;

  const known: Partial<MailSend> = {};
  if (!subject && !channel.externalId) {
    return {
      kind: "refused",
      errorClass: "validation",
      error:
        "Nothing was sent or kept: a first email needs a subject. Add one (`subject`) and send it again.",
    };
  }
  known.subject = subject;
  const to = await addressToWriteTo({ ...args, approved: shown });
  if ("error" in to)
    return { kind: "refused", errorClass: "validation", error: to.error };
  if ("address" in to) known.to = to.address;
  if (!chosen) {
    return {
      kind: "hold",
      known,
      hold:
        connected.length === 0
          ? waits(noAccountToSendFrom("email"), "no_connection")
          : waits(
              chooseAccountToSendFrom(
                "email",
                able.map((r) => r.name),
                !!named
              ),
              "choose_account"
            ),
    };
  }
  known.accountId = chosen.externalId;
  known.key =
    typeof chosen.meta.providerConfigKey === "string"
      ? chosen.meta.providerConfigKey
      : "google";

  // Nobody approves a mail without knowing where it goes out from.
  if (typeof chosen.meta.address !== "string") {
    return {
      kind: "hold",
      known,
      hold: waits(
        "Your Google account is connected, but it does not let the pod read its address, so the request cannot say where the mail goes out from. It was not sent. Connect it again in Sources and allow seeing the address, then approve this.",
        "no_sender"
      ),
    };
  }
  known.from = chosen.meta.address;
  if (chosen.meta.canSend === false) {
    return {
      kind: "hold",
      known,
      hold: waits(noRightToSend(chosen.name), "no_send_right"),
    };
  }

  if ("hold" in to) return { kind: "hold", known, hold: to.hold };

  if (!subject) {
    // A reply keeps its conversation's subject, shown on the request.
    try {
      const reply = await (
        await GoogleMail.for(channel.userId, known.key)
      ).readReply(chosen.externalId, channel.externalId!);
      const was = reply.subject?.trim() || "(no subject)";
      known.subject = /^re\s*:/i.test(was) ? was : `Re: ${was}`;
    } catch (err) {
      return notRead("the conversation", args.approved, err);
    }
  }
  // `known.subject` differs from what was given only for a reply that named
  // none: the request must show it too.
  const asShown =
    shown && known.from === args.fromAddress && known.subject === subject;
  return {
    kind: args.approved && !asShown ? "show" : "ready",
    mail: known as MailSend,
  };
}

/** Google is connected, but was not allowed to send mail. */
export const noRightToSend = (mailbox: string): string =>
  `The Google account ${mailbox} is connected, but it was not allowed to send mail, so it was not sent. Connect it again in Sources and allow sending mail, then approve this.`;

/** Did Google refuse a send for want of that right? */
export const refusedForRights = (error: string | undefined): boolean =>
  /insufficient (?:authentication scopes|permission)/i.test(error ?? "");

async function addressToWriteTo(args: {
  channel: SendChannel;
  toAddress: string | null | undefined;
  approved: boolean;
}): Promise<{ address: string } | { hold: HeldSend } | { error: string }> {
  const personId = channelPersonId(args.channel);
  const [person] = personId
    ? await db
        .select({ title: entities.title, properties: entities.properties })
        .from(entities)
        .where(
          and(
            eq(entities.id, personId),
            isNull(entities.deletedAt),
            // As the conversation's owner reads it: a record out of their
            // sight answers like one without an address.
            entityReadVisibleWhere(args.channel.userId)
          )
        )
        .limit(1)
    : [];
  const who = person?.title ?? "this person";
  const onRecord = addressesOf(person?.properties);
  const wanted = args.toAddress?.trim() || null;
  const match = wanted
    ? onRecord.find((a) => a.toLowerCase() === wanted.toLowerCase())
    : undefined;
  if (match) return { address: match };
  const list = onRecord.join(", ");
  if (args.approved) {
    return {
      hold: waits(
        `The request was for ${wanted}, which is no longer on ${who}'s record${list ? ` (now ${list})` : ""}, so it was not sent. Ask for it again.`,
        "choose_address"
      ),
    };
  }
  if (wanted) {
    return {
      error: `Nothing was sent or kept: ${wanted} is not on ${who}'s record${list ? `, which has ${list}` : ""}. Write to an address on their record, or have it added there first.`,
    };
  }
  if (onRecord.length === 1) return { address: onRecord[0]! };
  return {
    hold: waits(
      onRecord.length === 0
        ? `There is no email address on ${who}'s record, so it was not sent. Add one, then ask for it again.`
        : `${who} has several email addresses (${list}), so it was not sent. Say which one to write to.`,
      "choose_address"
    ),
  };
}
