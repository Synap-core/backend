/**
 * A message to a person that cannot go out YET (CRM Messages contract
 * b4f8c2cd, B: "a draft is never refused and never lost").
 *
 * A LinkedIn first message to someone who is not a 1st-degree connection
 * (or whose request still waits) is HELD: the `messaging.external.send`
 * proposal is filed (or stays) PENDING with `data.held = {errorClass,
 * reason, at}`. It is shown, it keeps its text, and it becomes sendable the
 * moment the person connects:
 *   - at filing (`sendExternalMessage`), instead of the S4a refusal;
 *   - at approval (`messaging.external.send` executor), instead of
 *     APPROVAL_FAILED: the approval re-reads the reach live every time;
 *   - released (`held` removed) when the pod records them `connected`
 *     (`recordLinkedinReach`: `relation.new`, the daily sweep, a send's own
 *     profile read).
 *
 * And a send the person made OUTSIDE the pod (straight from LinkedIn) closes
 * the drafts it replaces (`withdrawDraftsSentOutside`, contract E).
 *
 * Eight things hold:
 *   - `not_connected` (above). Every other refusal is what it was: a failed
 *     READ (LinkedIn down) files as before and is checked again at dispatch;
 *     an unknown reach is never "not connected".
 *   - `missing_field`: a LinkedIn first message to someone with no LinkedIn
 *     profile on file (no URL, public identifier or LinkedIn id; `missing:
 *     "profile"`), or whose profile on file gave no LinkedIn id (`missing:
 *     "provider_id"`). Only the person can fix their record (plan 8032a127
 *     D1: hold what only the person can unblock), so the draft is kept, never
 *     refused. Adding the profile does NOT release it: the person approves
 *     the message again, and that approval re-reads the reach live (it sends,
 *     or holds again, e.g. as `not_connected`). Recording them connected
 *     releases it (`releaseHeldSends`).
 *   - `no_connection`: no account is connected to send it from. The draft is
 *     kept; nothing releases it: once an account is connected the person
 *     approves it, and that approval looks for the account again.
 *   - `choose_account`: several accounts are connected and none was named, or
 *     the named one is gone. The person says which; asking again with that
 *     account replaces this request. An approval never picks one.
 *   - `choose_address` (email): none, several or a changed address on the
 *     person's record. Asking again with the address replaces this request.
 *   - `no_send_right` (email): the mailbox is connected but was not allowed to
 *     send mail. Once allowed, the person approves it.
 *   - `no_sender` (email): the mailbox's own address cannot be read, so the
 *     request cannot say where the mail goes out from.
 *   - `no_subject` (email): a first email from a mailbox that takes no subject.
 *     Once a Google mailbox is connected, the person approves it.
 *   - `linkedin_limit`: the sending LinkedIn account used today's limit, or
 *     LinkedIn paused it for the day (`linkedin-account-limits.ts`). Held
 *     until `until` (the next UTC midnight): from then it reads as not held
 *     and can be approved again; nothing has to release it. A connection
 *     request (a `capability.run` proposal) holds the same way.
 */

import { createLogger } from "@synap-core/core";
import { humanizeToken } from "@synap-core/types/vocabulary";
import {
  db,
  and,
  eq,
  isNull,
  isNotNull,
  lte,
  or,
  inArray,
  drizzleSql,
  transitionProposal,
} from "@synap/database";
import { proposals, ProposalStatus } from "@synap/database/schema";
import { CAPABILITY_RUN_PROPOSAL_TYPE } from "../proposals/proposal-class.js";
import { markProposalNotificationsActioned } from "../../notifications/mark-proposal-notifications-actioned.js";
import { discardProposalSourceBlob } from "../../utils/store-entity-source-blob.js";

const logger = createLogger({ module: "held-sends" });

/** The proposal type a message to a person is. */
const SEND_TYPE = "messaging.external.send";

/** Why a pending send cannot go out yet, on `proposals.data.held`. */
export interface HeldSend {
  errorClass:
    | "not_connected"
    | "missing_field"
    | "no_connection"
    | "choose_account"
    | "choose_address"
    | "no_send_right"
    | "no_sender"
    | "no_subject"
    | "linkedin_limit";
  /** `missing_field` only: what is missing (`ChannelSendRefusal.missing`). */
  missing?: "profile" | "provider_id";
  /** The sentence that names the next step ("Ask to connect first."). */
  reason: string;
  /** When the pod last found it unreachable (ISO). */
  at: string;
  /** `linkedin_limit`: when it can go (ISO); from then it is not held. */
  until?: string;
}

/** The `held` record for a reach refusal: not a connection, or no profile on file. */
export function heldSend(
  reason: string,
  now: Date = new Date(),
  errorClass:
    | "not_connected"
    | "missing_field"
    | "no_connection"
    | "choose_account" = "not_connected",
  missing?: "profile" | "provider_id"
): HeldSend {
  return {
    errorClass,
    ...(errorClass === "missing_field" && missing ? { missing } : {}),
    reason,
    at: now.toISOString(),
  };
}

/**
 * Why a message with no account to send it from did not go out, in the
 * person's words. It promises no send: once an account is connected, the
 * approval decides (some tools cannot start a conversation from the pod).
 */
export function noAccountToSendFrom(
  provider: string | null | undefined
): string {
  const tool = provider ? `${humanizeToken(provider)} ` : "";
  return `No ${tool}account is connected to send this from, so it was not sent. Accounts are connected in Sources.`;
}

/**
 * Why a message waits for the person to say which account it goes out from.
 * `gone` = the account it named is no longer connected.
 */
export function chooseAccountToSendFrom(
  provider: string | null | undefined,
  names: readonly string[],
  gone: boolean
): string {
  const tool = provider ? `${humanizeToken(provider)} ` : "";
  const list = names.join(", ");
  return gone
    ? `The ${tool}account this was to go out from is no longer connected, so it was not sent. Connected now: ${list}. Say which one to send it from.`
    : `Several ${tool}accounts are connected (${list}), so it was not sent. Say which one to send it from.`;
}

/** The holds that carry nothing but their sentence. */
export const KEPT_CLASSES = [
  "no_connection",
  "choose_account",
  "choose_address",
  "no_send_right",
  "no_sender",
  "no_subject",
] as const;

/**
 * The `held` record a proposal's data carries while it still holds, or null.
 * A `linkedin_limit` hold past its `until` no longer holds.
 */
export function readHeld(
  data: unknown,
  now: Date = new Date()
): HeldSend | null {
  if (!data || typeof data !== "object") return null;
  const held = (data as Record<string, unknown>).held;
  if (!held || typeof held !== "object") return null;
  const h = held as Record<string, unknown>;
  if (typeof h.reason !== "string" || typeof h.at !== "string") return null;
  if (h.errorClass !== "linkedin_limit") {
    if (h.errorClass === "missing_field") {
      return {
        errorClass: "missing_field",
        ...(h.missing === "profile" || h.missing === "provider_id"
          ? { missing: h.missing }
          : {}),
        reason: h.reason,
        at: h.at,
      };
    }
    return {
      errorClass:
        KEPT_CLASSES.find((k) => k === h.errorClass) ?? "not_connected",
      reason: h.reason,
      at: h.at,
    };
  }
  const until = typeof h.until === "string" ? Date.parse(h.until) : NaN;
  if (Number.isNaN(until) || until <= now.getTime()) return null;
  return {
    errorClass: "linkedin_limit",
    reason: h.reason,
    at: h.at,
    until: h.until as string,
  };
}

/** The proposals a hold may be written on: a message, or a connection request run. */
const HOLDABLE_TYPES = [SEND_TYPE, CAPABILITY_RUN_PROPOSAL_TYPE];

/**
 * Keep an approved-but-unreachable send PENDING with `held` (never
 * APPROVAL_FAILED). A pending row gets `held` written on its data; a row a
 * previous approval had marked failed is reopened as pending (its failure
 * dropped: the reason is now `held`). Anything else (approved meanwhile,
 * withdrawn, rejected) is left alone.
 */
export async function holdPendingSend(
  proposalId: string,
  held: HeldSend
): Promise<void> {
  const patch = JSON.stringify({ held });
  const typeFloor =
    held.errorClass === "linkedin_limit"
      ? inArray(proposals.proposalType, HOLDABLE_TYPES)
      : eq(proposals.proposalType, SEND_TYPE);
  await db
    .update(proposals)
    .set({
      data: drizzleSql`(COALESCE(${proposals.data}, '{}'::jsonb) - 'failure') || ${patch}::jsonb`,
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(proposals.id, proposalId),
        typeFloor,
        eq(proposals.status, ProposalStatus.PENDING)
      )
    );
  await transitionProposal(db, {
    to: ProposalStatus.PENDING,
    from: [ProposalStatus.APPROVAL_FAILED],
    set: {
      data: drizzleSql`(COALESCE(${proposals.data}, '{}'::jsonb) - 'failure') || ${patch}::jsonb`,
      rejectionReason: null,
      updatedAt: new Date(),
    },
    where: and(eq(proposals.id, proposalId), typeFloor),
  });
}

/**
 * A kept email can now say where it goes out from: the request shows it, is no
 * longer held, and waits for a yes given on what it shows. The change is a
 * revision, so a yes from a page that still shows the old request is refused.
 */
export async function showOnPendingSend(
  proposalId: string,
  fields: Record<string, string | null>
): Promise<void> {
  const patch = JSON.stringify(fields);
  await db
    .update(proposals)
    .set({
      data: drizzleSql`(COALESCE(${proposals.data}, '{}'::jsonb) - 'held' - 'failure') || ${patch}::jsonb`,
      revisionHistory: drizzleSql`COALESCE(${proposals.revisionHistory}, '[]'::jsonb) || ${JSON.stringify([{ at: new Date().toISOString(), by: null, before: {}, patch: fields }])}::jsonb`,
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(proposals.id, proposalId),
        eq(proposals.proposalType, SEND_TYPE),
        eq(proposals.status, ProposalStatus.PENDING)
      )
    );
}

/**
 * The person is now reachable: every pending send to them that was held is
 * sendable again (`held` removed), the ones held for no profile on file too
 * (a connection is read from their profile). Returns how many were released.
 */
export async function releaseHeldSends(entityId: string): Promise<number> {
  const rows = await db
    .update(proposals)
    .set({
      data: drizzleSql`${proposals.data} - 'held'`,
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(proposals.proposalType, SEND_TYPE),
        eq(proposals.status, ProposalStatus.PENDING),
        drizzleSql`${proposals.data} ->> 'entityId' = ${entityId}`,
        drizzleSql`${proposals.data} ? 'held'`,
        // A daily-limit hold ends with its day, not with the connection.
        drizzleSql`COALESCE(${proposals.data} -> 'held' ->> 'errorClass', 'not_connected') IN ('not_connected', 'missing_field')`
      )
    )
    .returning({ id: proposals.id });
  if (rows.length > 0) {
    logger.info(
      { entityId, released: rows.length },
      "held sends released: the person is now connected"
    );
  }
  return rows.length;
}

/**
 * The person sent a message in this conversation from the provider itself
 * (LinkedIn's own app): the drafts it replaces are done, not left waiting.
 * Withdraws the channel's PENDING sends filed at or before that message.
 *
 * THE ECHO GUARD: the provider also echoes a send the POD made, and that
 * echo must never withdraw anything (neither the send in flight nor the
 * channel's other drafts). A pod send holds its at-most-once claim
 * (`external_dispatched_at`, set BEFORE the provider call,
 * `dispatchExternalOnce`) while it is in flight, and once delivered its
 * approved row names the provider's message id (`sentResult`). So when the
 * channel has a send in flight, or a sent one with this message id, the
 * message is (or may be) the echo: nothing is withdrawn. A row with the
 * claim set is never withdrawn either. The caller passes only a NEW outbound
 * row (an echo of a send already recorded is a duplicate and records
 * nothing).
 */
export async function withdrawDraftsSentOutside(args: {
  channelId: string;
  /** When the outside message was sent: a draft filed after it stays. */
  sentAt: Date;
  /** The recorded outbound message, for the withdrawal's trace. */
  messageId: string;
  /** The provider's id of that message, when it gave one. */
  externalMessageId: string | null;
  provider: string;
}): Promise<string[]> {
  const onChannel = drizzleSql`${proposals.data} ->> 'channelId' = ${args.channelId}`;
  const [podSend] = await db
    .select({ id: proposals.id })
    .from(proposals)
    .where(
      and(
        eq(proposals.proposalType, SEND_TYPE),
        onChannel,
        or(
          and(
            eq(proposals.status, ProposalStatus.PENDING),
            isNotNull(proposals.externalDispatchedAt)
          ),
          args.externalMessageId
            ? drizzleSql`${proposals.data} -> 'sentResult' ->> 'externalMessageId' = ${args.externalMessageId}`
            : drizzleSql`false`
        )
      )
    )
    .limit(1);
  if (podSend) {
    logger.debug(
      { channelId: args.channelId, proposalId: podSend.id },
      "outbound message is (or may be) the echo of a pod send: no draft withdrawn"
    );
    return [];
  }
  // Why it ended is `sent_outside` (the end line says it); never a sentence
  // stored as `withdrawReason`, which reads as its author's own words.
  const rows = await transitionProposal(db, {
    to: ProposalStatus.WITHDRAWN,
    from: [ProposalStatus.PENDING],
    ended: { reason: "sent_outside" },
    set: {
      updatedAt: new Date(),
      data: drizzleSql`COALESCE(${proposals.data}, '{}'::jsonb) || jsonb_build_object('closedByMessageId', ${args.messageId}::text)`,
    },
    where: and(
      eq(proposals.proposalType, SEND_TYPE),
      onChannel,
      isNull(proposals.externalDispatchedAt),
      lte(proposals.createdAt, args.sentAt)
    ),
  }).returning({ id: proposals.id, data: proposals.data });
  // WITHDRAWN is terminal: a staged source blob is discarded here or never
  // (the terminal-discard tripwire). A send carries none in practice; the
  // call is the door every terminal writer makes. No acting human (the
  // provider reported the message), so the row's own owner deletes it, as
  // the expiry scanners do.
  // A failed cleanup is logged, never thrown: the withdrawal already stands
  // and the inbound message is still to be recorded.
  for (const r of rows) {
    try {
      await discardProposalSourceBlob({
        database: db,
        userId: null,
        proposalData: r.data,
      });
    } catch (err) {
      logger.warn(
        { err, proposalId: r.id },
        "withdrawn draft: staged source blob not discarded"
      );
    }
  }
  const ids = rows.map((r) => r.id);
  if (ids.length > 0) {
    markProposalNotificationsActioned(ids);
    logger.info(
      { channelId: args.channelId, withdrawn: ids.length },
      "drafts withdrawn: the person sent a message from the provider itself"
    );
  }
  return ids;
}
