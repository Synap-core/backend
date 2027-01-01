/**
 * Do not contact (founder, 2026-11-09): a flag ON THE PERSON, read by the send
 * door (`connectors/external-dispatch.ts` → `sendExternalMessage`), which
 * refuses any message to a flagged person, for every app and agent, before
 * anything is filed or sent, and again when an approved send replays (the flag
 * may have been set after it was filed).
 *
 * The flag is three properties the system `person` kind declares once
 * (`database/src/utils/ensure-system-profiles.ts`): `doNotContact` (boolean),
 * `doNotContactReason` (text), `doNotContactSince` (date). It is pod-scoped
 * (on the person, every role and space): a lead's stage can move to lost
 * separately, and does not set or clear it.
 *
 * The recipient is the person the conversation's channel is bound to
 * (`contextObjectType = 'entity'`, the one derivation `channelPersonId` uses).
 * A channel bound to nobody resolves no recipient and the door goes on as
 * before: this rule refuses a flagged person, it does not widen the door's
 * policy to refuse an unknown one.
 *
 * The SAME flag is read at the capability door for a verb whose intent
 * reaches a person (`PERSON_CONTACT_INTENTS`: `gmail_send`, a LinkedIn
 * invite), whose recipient is named in its parameters rather than by a
 * channel (`services/capabilities/send-recipient-consent.ts`). Both read it
 * through `readPersonDoNotContact`: one rule, two ways to name the person.
 *
 * EVERY MARK HOLDS FOR THE PERSON'S ADDRESSES. Several records may stand for
 * one person (each member keeps their own), and any of them may carry the
 * mark. A recipient is refused when a record marked do not contact, pod-wide,
 * whoever keeps it, carries one of the recipient's person addresses
 * (`PERSON_ADDRESS_TYPES`: email, phone, LinkedIn profile, provider ids,
 * handles; never a website or page, which a company and its people share),
 * read with the identity atoms' own extractor and normalizer. The recipient's
 * addresses come from the record it is named by (its own properties), from
 * the conversation (the participant's address or provider id it keeps), or
 * from the raw address a send names. `readMarkedRecordCarrying` is that one
 * read; it starts from the marked records.
 *
 * A SINGLE RECIPIENT. The mark refuses a send whose one recipient is the
 * marked person: a group conversation (`metadata.groupChat`) is not refused
 * by it.
 *
 * NAMING: the refusal names the marked person and their reason only to a
 * sender who may read that record (`doNotContactRefusalFor`).
 *
 * A failed READ is not "not flagged": it throws, and the send fails without
 * reaching the provider.
 */

import {
  and,
  db,
  drizzleSql,
  eq,
  extractIdentitySignals,
  isNull,
  normalizeIdentitySignal,
  providerExternalId,
  type IdentitySignal,
} from "@synap/database";
import { entities } from "@synap/database/schema";
import { resolveDoNotContactRefusal } from "@synap-core/types/vocabulary";
import type { ABSTRACT_INTENTS } from "@synap-core/types/capability-intents";

import {
  DO_NOT_CONTACT_PROPERTY,
  DO_NOT_CONTACT_REASON_PROPERTY,
  DO_NOT_CONTACT_SINCE_PROPERTY,
  isDoNotContactSet,
} from "./do-not-contact-fields.js";
import { readableRecipient } from "../capabilities/intent-recipient.js";

export {
  DO_NOT_CONTACT_FIELDS,
  DO_NOT_CONTACT_PROPERTY,
  DO_NOT_CONTACT_REASON_PROPERTY,
  DO_NOT_CONTACT_SINCE_PROPERTY,
  clearsDoNotContact,
  isDoNotContactSet,
  isDoNotContactSetWrite,
} from "./do-not-contact-fields.js";

/** The channel shape the recipient is read from. */
export interface RecipientChannel {
  contextObjectType: string | null;
  contextObjectId: string | null;
  /** The conversation's key: an address when it is one. */
  externalId?: string | null;
  /** The provider (`external_id` atoms are `<provider>:<id>`). */
  externalSource?: string | null;
  /** `participantExternalId` (the participant's address or provider id), `groupChat`. */
  metadata?: unknown;
}

/** A person marked do not contact. */
export interface DoNotContactFlag {
  personId: string;
  name: string | null;
  reason: string | null;
  since: string | null;
}

const text = (v: unknown): string | null =>
  typeof v === "string" && v.trim() ? v.trim() : null;

/** The atom types that name a PERSON (never a website or a page). */
export const PERSON_ADDRESS_TYPES: ReadonlySet<string> = new Set([
  "email",
  "phone",
  "telegram_phone",
  "linkedin_url",
  "external_id",
  "twitter_handle",
  "github_username",
]);

/** One atom as the identity door stores it: its type and canonical value. */
const atomKey = (s: IdentitySignal): string =>
  `${s.type}\u0000${normalizeIdentitySignal(s.type, s.value)}`;

/** The person addresses a record's own properties carry. */
export function personAddressesOf(properties: unknown): IdentitySignal[] {
  if (!properties || typeof properties !== "object") return [];
  return extractIdentitySignals(properties as Record<string, unknown>).filter(
    (s) => PERSON_ADDRESS_TYPES.has(s.type)
  );
}

const looksLikeEmail = (v: unknown): v is string =>
  typeof v === "string" && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v.trim());

/** What a conversation knows of its one participant's addresses. */
function participantAddressesOf(channel: RecipientChannel): IdentitySignal[] {
  const meta = (channel.metadata ?? {}) as Record<string, unknown>;
  const out: IdentitySignal[] = [];
  for (const v of [channel.externalId, meta.participantExternalId]) {
    if (looksLikeEmail(v)) out.push({ type: "email", value: v.trim() });
  }
  const pid = meta.participantExternalId;
  if (
    typeof pid === "string" &&
    pid.trim() &&
    !looksLikeEmail(pid) &&
    channel.externalSource
  ) {
    out.push({
      type: "external_id",
      value: providerExternalId(channel.externalSource, pid),
    });
  }
  return out;
}

function flagOf(row: {
  id: string;
  title: string | null;
  properties: unknown;
}): DoNotContactFlag {
  const props = (row.properties ?? {}) as Record<string, unknown>;
  return {
    personId: row.id,
    name: text(row.title),
    reason: text(props[DO_NOT_CONTACT_REASON_PROPERTY]),
    since: text(props[DO_NOT_CONTACT_SINCE_PROPERTY]),
  };
}

/**
 * The first record marked do not contact, pod-wide, whoever keeps it, whose
 * OWN properties carry one of these person addresses, or null. Starts from
 * the marked records (the few that carry the mark). It only ever refuses.
 */
export async function readMarkedRecordCarrying(
  addresses: readonly IdentitySignal[]
): Promise<DoNotContactFlag | null> {
  const wanted = new Set(
    addresses.filter((s) => PERSON_ADDRESS_TYPES.has(s.type)).map(atomKey)
  );
  if (wanted.size === 0) return null;
  const marked = await db
    .select({
      id: entities.id,
      title: entities.title,
      properties: entities.properties,
    })
    .from(entities)
    .where(
      and(
        isNull(entities.deletedAt),
        drizzleSql`trim(${entities.properties} ->> ${DO_NOT_CONTACT_PROPERTY}) = 'true'`
      )
    );
  for (const row of marked) {
    if (!isDoNotContactSet(row.properties)) continue;
    if (personAddressesOf(row.properties).some((s) => wanted.has(atomKey(s)))) {
      return flagOf(row);
    }
  }
  return null;
}

/**
 * The mark that holds for the conversation's one recipient, or null: a group
 * conversation, none, or nobody marked. Reads the person it is bound to
 * (`readPersonDoNotContact`), then what it keeps of the participant.
 */
export async function readRecipientDoNotContact(
  channel: RecipientChannel | null | undefined
): Promise<DoNotContactFlag | null> {
  if (!channel) return null;
  if ((channel.metadata as Record<string, unknown> | null)?.groupChat === true)
    return null;
  const personId =
    channel.contextObjectType === "entity"
      ? (channel.contextObjectId ?? null)
      : null;
  if (personId) {
    const flag = await readPersonDoNotContact(personId);
    if (flag) return flag;
  }
  return readMarkedRecordCarrying(participantAddressesOf(channel));
}

/**
 * The mark that holds for one person, by id, or null when the person is gone
 * or no record of their addresses is marked: their own mark first, then any
 * marked record carrying one of their person addresses. The ONE read of the
 * flag: the channel's recipient above and a capability's recipient
 * (`send-recipient-consent.ts`) both go through it.
 */
export async function readPersonDoNotContact(
  personId: string
): Promise<DoNotContactFlag | null> {
  const person = await db.query.entities.findFirst({
    where: and(eq(entities.id, personId), isNull(entities.deletedAt)),
    columns: { id: true, title: true, properties: true },
  });
  if (!person) return null;
  if (isDoNotContactSet(person.properties)) return flagOf(person);
  return readMarkedRecordCarrying(personAddressesOf(person.properties));
}

/**
 * The refusal sentence for a sender: the marked person and their reason
 * only when the sender may read that record (`readableRecipient`).
 */
export async function doNotContactRefusalFor(
  flag: DoNotContactFlag,
  sender: { userId: string; agentUserId?: string | null }
): Promise<string> {
  const readable = await readableRecipient(
    { userId: sender.userId, agentUserId: sender.agentUserId ?? null },
    flag.personId
  );
  return doNotContactRefusal(
    readable ? flag : { ...flag, name: null, reason: null }
  );
}

/**
 * The intents whose run delivers something TO A PERSON outside the pod: a
 * message, a connection request. A capability verb declaring one of them is
 * refused for a flagged recipient at the capability door. The verbs are never
 * listed: a verb joins by declaring its intent (`skills.intent`).
 */
export const PERSON_CONTACT_INTENTS = [
  "send_message",
  "request_connection",
] as const satisfies ReadonlyArray<(typeof ABSTRACT_INTENTS)[number]>;

const PERSON_CONTACT_INTENT_SET: ReadonlySet<string> = new Set(
  PERSON_CONTACT_INTENTS
);

/** Does a verb declaring this intent reach a person? */
export function isPersonContactIntent(intent: unknown): boolean {
  return typeof intent === "string" && PERSON_CONTACT_INTENT_SET.has(intent);
}

/** The send door's refusal sentence for a flagged person. */
export function doNotContactRefusal(flag: DoNotContactFlag): string {
  return resolveDoNotContactRefusal({ name: flag.name, reason: flag.reason });
}
