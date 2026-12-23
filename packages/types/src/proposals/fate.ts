/**
 * A pending proposal's FATE ON SILENCE — what happens if nobody decides it
 * (pod doc 86890dee). Declared the moment it is born so nothing piles up
 * silently: every surface reads it from the wire (the read doors stamp it on
 * the display row) and draws one sentence (`proposalFateLine`, `../lens/rows.ts`).
 * Pure; it encodes the pod's existing sweeps, it does not add one.
 */

import { isDocumentEditProposal } from "./intent.js";
import type { UnitTone } from "../units/state.js";
import type { AskFate } from "../ask/card.js";
import { formatFloorCount } from "../value-format/numbers.js";
import { workClockIn } from "../work-clock/index.js";
import { nounInSentence, resolveObjectNoun } from "../vocabulary/index.js";

/**
 * A session in the person's words, "job", for a sentence (vocabulary door,
 * founder G1, 2026-10-30): the ONE definition the ask card and the fate copy
 * both say. The card face never says "session".
 */
export const JOB_NOUN = nounInSentence(resolveObjectNoun("session"));

/**
 * Untouched `objectWork` proposals leave the headline count after this many
 * days and wait in "Review later" (founder, 2026-10-26), until they are
 * decided or end unanswered ({@link UNANSWERED_REQUEST_ENDS_AFTER_DAYS}).
 * The needs-you "Older" fold reads the same clock (`OLDER_AFTER_MS`, api
 * `needs-you-union.ts`).
 */
export const REVIEW_LATER_AFTER_DAYS = workClockIn("stuck", "days");
export const REVIEW_LATER_AFTER_MS = REVIEW_LATER_AFTER_DAYS * 24 * 3_600_000;

/**
 * An UNANSWERED request ends after this many days (founder-validated plan W5,
 * 7 Dec 2026; agent reports b429e0 "the queue grows with no aging" and bf70fc).
 * A pending `objectWork` request ({@link agesOutUnanswered}) that nobody
 * decided, set aside or revised for this long is EXPIRED by the pod's 6-hourly
 * sweep with the end reason `lapsed`, never silently: its end line says why
 * (`proposalEndLine`) and its filer is told in its job's room (api
 * `expire-lapsed-proposals.ts`, `expireUnansweredRequests`). Replaces the
 * 26 Oct "they never expire".
 *
 * A named constant, not a pod setting: the pod holds no setting for proposal
 * lifetimes (`POD_NUMBER_SETTINGS`, database `pod-settings.ts`), and the class
 * lifetimes are code too (`CLASS_LIFETIME_HOURS`, api `proposal-class.ts`).
 */
export const UNANSWERED_REQUEST_ENDS_AFTER_DAYS = 14;
export const UNANSWERED_REQUEST_ENDS_AFTER_MS =
  UNANSWERED_REQUEST_ENDS_AFTER_DAYS * 24 * 3_600_000;

/**
 * The proposal types a job WAITS on to go on (a stage gate, a plan or deploy
 * gate): never aged ({@link agesOutUnanswered}). Mirrors
 * `STAGE_GATE_PROPOSAL_TYPES` and `AWAITED_GATE_PROPOSAL_TYPES`
 * (`@synap/playbooks`), which this package cannot import; the api parity test
 * `awaited-gate-types.parity.test.ts` pins them equal.
 */
export const GATE_PROPOSAL_TYPES = [
  "playbook.stage_gate",
  "dev.plan_approval",
  "dev.deploy_approval",
] as const;

/**
 * Does this pending request end unanswered after
 * {@link UNANSWERED_REQUEST_ENDS_AFTER_DAYS}? Only ordinary object work
 * (`objectWork`: a record, a document, a message to send outside, a run on a
 * durable object), never a gate: a job that cannot go on without the answer
 * waits for it (`playbook.stage_gate`, `dev.plan_approval`,
 * `dev.deploy_approval`, as the needs-you rule never ages a gate), and never
 * a request something waits on (`waits`: it fills a slot a job owes, or a
 * paused run waits on it; decision 15d8816a). Every other class keeps its
 * own rule: `ephemeral` has its own lifetime, and an access, governance or
 * merge question waits until decided (an access request that silently ends
 * is worse than one that waits, `proposal-class.ts`).
 */
export function agesOutUnanswered(input: {
  proposalClass: string | null | undefined;
  proposalType: string | null | undefined;
  /** Something waits on it (`ProposalWaits.waits`); unknown = false. */
  waits?: boolean | null;
}): boolean {
  return (
    input.proposalClass === "objectWork" &&
    input.waits !== true &&
    !(GATE_PROPOSAL_TYPES as readonly string[]).includes(
      input.proposalType ?? ""
    )
  );
}

/**
 * THE END CLOCK: when an ageing request ends if nobody decides it. Its last
 * touch plus {@link UNANSWERED_REQUEST_ENDS_AFTER_DAYS}, a touch being its
 * filing, its newest revision, or the end of its newest Later (any reader's:
 * it came back to them then; decision 15d8816a counts "set aside" as a
 * touch). null when it does not age ({@link agesOutUnanswered}: a gate, a
 * request something waits on, any class but `objectWork`) or its filing time
 * is unreadable (fails toward keeping).
 *
 * The ONE derivation: the pod's sweep ends a request once `now` is past this
 * (api `selectUnansweredIds`), and every read door stamps it as the fate's
 * `endsAt` ({@link proposalFate}), so the date a person reads is the day the
 * pod ends it.
 */
export function unansweredEndsAt(input: UnansweredClockInput): string | null {
  if (!agesOutUnanswered(input) || input.createdAt == null) return null;
  const filed = time(input.createdAt);
  if (!Number.isFinite(filed)) return null;
  let from = filed;
  for (const touch of [input.lastRevisedAt, input.lastSetAsideUntil]) {
    const at = touch != null ? time(touch) : Number.NaN;
    if (Number.isFinite(at)) from = Math.max(from, at);
  }
  return new Date(from + UNANSWERED_REQUEST_ENDS_AFTER_MS).toISOString();
}

/** What the end clock reads: the class, what waits on it, and its touches. */
export interface UnansweredClockInput {
  proposalClass: string | null | undefined;
  proposalType: string | null | undefined;
  /** Something waits on it (`ProposalWaits.waits`): it never ends. */
  waits?: boolean | null;
  createdAt: string | Date | null | undefined;
  /** Its newest revision (`revision_history[-1].at`), when the reader has it. */
  lastRevisedAt?: string | Date | null;
  /** The latest time any reader set it aside until (`proposal_snoozes`). */
  lastSetAsideUntil?: string | Date | null;
}

/**
 * A MESSAGE TO SOMEONE OUTSIDE THE POD, waiting for the person to send it
 * (finding fee32117). Only the person can send it, nothing replaces their
 * answer, and every day it waits the conversation it belongs to goes cold:
 * it is a commitment, like a gate. It never ages into Review later (here) and
 * never falls to a change to review (`classifyPendingProposal`). Before, five
 * LinkedIn messages drafted on 9 Nov sat out of the founder's count for 21
 * days. A message the pod HOLDS (`cannotApplyYet`: not connected yet, past
 * the day's limit) is still not the headline: nobody can send it now. Nor
 * does "Later" park it (report bf70fc, plan W5, 7 Dec 2026): the Later door
 * refuses it (api `request-later.ts`) and the needs-you rule ignores a Later
 * set before that. It stays until it is decided or ends unanswered
 * ({@link UNANSWERED_REQUEST_ENDS_AFTER_DAYS}).
 */
export const OUTBOUND_SEND_PROPOSAL_TYPES = [
  "messaging.external.send",
] as const;

/** Is this proposal a message to someone outside the pod ({@link OUTBOUND_SEND_PROPOSAL_TYPES})? */
export function isOutboundSendProposal(
  proposalType: string | null | undefined
): boolean {
  return (OUTBOUND_SEND_PROPOSAL_TYPES as readonly string[]).includes(
    proposalType ?? ""
  );
}

/**
 * SESSION-BOUND DRAFTS: document edits die when their session closes (the
 * pod's close sweep, api `expire-lapsed-proposals.ts`, which re-exports this).
 * Here so the browser's close moment reads the same predicate from types
 * instead of re-deriving it.
 */
export const isSessionBoundDraft = isDocumentEditProposal;

/**
 *   `expires`          — an ephemeral ask with a lifetime: lapses at
 *                        `expiresAt`. `orSessionEnd` when it is bound to a
 *                        session too: closing the session retires it as well,
 *                        so it goes at the EARLIER of the two.
 *   `dies_with_session` — a session-bound draft: retired when its session ends.
 *   `review_later`     — objectWork untouched for 7 days: out of the headline
 *                        count, kept in the Review later pile `since` then,
 *                        until it ends unanswered at `endsAt`
 *                        ({@link UNANSWERED_REQUEST_ENDS_AFTER_DAYS}).
 *   `until_decided`    — waits for a decision; `endsAt` when it ends
 *                        unanswered then ({@link unansweredEndsAt}), absent
 *                        when it waits with no deadline (a gate, a request
 *                        something waits on, an access question).
 */
export type ProposalFate =
  | { kind: "expires"; expiresAt: string; orSessionEnd: boolean }
  | { kind: "dies_with_session" }
  | { kind: "until_decided"; endsAt?: string }
  | { kind: "review_later"; since: string; endsAt?: string };

export type ProposalFateKind = ProposalFate["kind"];

/** What the fate reads — every field already on a display row. */
export interface ProposalFateInput {
  /** `proposalClassFields().class` (api) — objectWork | ephemeral | curatorial | governance | access. */
  proposalClass: string | null | undefined;
  /** `proposalClassFields().lifetimeHours` — null = the class never expires. */
  lifetimeHours: number | null | undefined;
  createdAt: string | Date;
  targetType: string | null | undefined;
  proposalType: string | null | undefined;
  /** The session it was filed in; null when filed outside one. */
  sessionId: string | null | undefined;
  now: Date | number;
  /** Its newest revision, when the reader has it: the end clock restarts there. */
  lastRevisedAt?: string | Date | null;
  /** The newest Later of any reader, when the reader has it: the clock restarts there too. */
  lastSetAsideUntil?: string | Date | null;
  /** Something waits on it (`ProposalWaits.waits`): it never ends unanswered. */
  waits?: boolean | null;
}

function time(at: string | Date): number {
  return at instanceof Date ? at.getTime() : Date.parse(at);
}

/**
 * THE fate rule. Order is the rule:
 *  1. A lifetime (the server's class table) → `expires`, and `orSessionEnd`
 *     when it has a session (`diesWithSession`'s first arm).
 *  2. A session-bound draft WITH a session → `dies_with_session`.
 *  3. `objectWork` older than {@link REVIEW_LATER_AFTER_DAYS} → `review_later`,
 *     except a message to send outside the pod ({@link isOutboundSendProposal}).
 *  4. Everything else → `until_decided`.
 * Arms 3 and 4 carry `endsAt` when the request ends unanswered
 * ({@link unansweredEndsAt}): the ONE end time every surface reads.
 * An unreadable `createdAt` fails toward KEEPING: no clock is started from it.
 */
export function proposalFate(input: ProposalFateInput): ProposalFate {
  const created = time(input.createdAt);
  const readable = Number.isFinite(created);
  const hasSession = Boolean(input.sessionId);
  const lifetime = input.lifetimeHours;
  if (lifetime != null && Number.isFinite(lifetime) && readable) {
    return {
      kind: "expires",
      expiresAt: new Date(created + lifetime * 3_600_000).toISOString(),
      orSessionEnd: hasSession,
    };
  }
  if (hasSession && isSessionBoundDraft(input)) {
    return { kind: "dies_with_session" };
  }
  const endsAt = unansweredEndsAt(input);
  const ends = endsAt ? { endsAt } : {};
  if (
    input.proposalClass === "objectWork" &&
    readable &&
    !isOutboundSendProposal(input.proposalType)
  ) {
    const since = created + REVIEW_LATER_AFTER_MS;
    const now = input.now instanceof Date ? input.now.getTime() : input.now;
    if (now > since) {
      return {
        kind: "review_later",
        since: new Date(since).toISOString(),
        ...ends,
      };
    }
  }
  return { kind: "until_decided", ...ends };
}

/** When this fate ends unanswered (ISO), or null when it does not. */
export function fateEndsAt(
  fate: ProposalFate | null | undefined
): string | null {
  if (!fate) return null;
  return fate.kind === "until_decided" || fate.kind === "review_later"
    ? (fate.endsAt ?? null)
    : null;
}

/**
 * Does closing its session end this item? A session-bound draft, an expiry
 * its session's end may come first (`orSessionEnd`), or an owed ask that ends
 * with its session (`askFate`). The ONE reading for a session's close moment,
 * so no surface re-derives it from the fate's arms.
 */
export function fateEndsWithSession(
  fate: ProposalFate | AskFate | null | undefined
): boolean {
  if (!fate) return false;
  switch (fate.kind) {
    case "dies_with_session":
    case "ends_with_session":
      return true;
    case "expires":
      return fate.orSessionEnd;
    default:
      return false;
  }
}

/**
 * Is this proposal in the Review later pile? The ONE predicate for every
 * count (needs-you, orient's pendingReview) — a pglite test pins its SQL twin to it.
 */
export function isReviewLater(input: ProposalFateInput): boolean {
  return proposalFate(input).kind === "review_later";
}

/**
 * The fate sentences, ONCE for a pending proposal (`proposalFateLine`,
 * `../lens/rows.ts`) and an owed ask (`askCardView`, `../ask/card.ts`): one
 * fate reads one way in both families, side by side on one list. Copy, not
 * vocabulary: no fate kind is a stored value.
 */
export const FATE_COPY = {
  untilDecided: "Stays until you decide",
  /** A request that ends unanswered; `date` is already formatted ("28 Dec"). */
  endsOn: (date: string): string => `Ends ${date} if nobody decides`,
  /**
   * A session-bound draft, or an agent's own confirm / choose. The session is
   * the person's "job" (vocabulary door): the card face never says "session".
   */
  endsWithSession: `Ends with the ${JOB_NOUN}`,
  reviewLater: "In Review later",
  /** `date` is already formatted ("29 Sep"). */
  reviewLaterSince: (date: string): string => `In Review later since ${date}`,
  /** The Review later pile's name; a surface with a count slot draws the count there. */
  reviewLaterPile: "Review later",
  /**
   * The fold's own label, with how many rows it holds; `floor` when the read
   * was capped, so the count reads "12+" (`formatFloorCount`), never exact.
   */
  reviewLaterFold: (count: number, floor = false): string =>
    `Review later · ${formatFloorCount(count, floor)}`,
  /** The fold's one-line caption, once over its rows: why they are there. */
  reviewLaterCaption: `Untouched for ${REVIEW_LATER_AFTER_DAYS} days · not in your count`,
  /**
   * "If you ignore it", for a row already in Review later: what silence does
   * from here, not the state it is in.
   */
  reviewLaterIfIgnored: `Out of your count. Ends after ${UNANSWERED_REQUEST_ENDS_AFTER_DAYS} days if nobody decides.`,
  /**
   * "If you ignore it", for a row in Review later that never ends unanswered
   * (something waits on it, or a gate): it only left the count.
   */
  reviewLaterKeptIfIgnored: "Out of your count. Stays until you decide.",
  /** "If you ignore it", for objectWork the Review later clock still runs on. */
  leavesCountIfIgnored: `Leaves your count after ${REVIEW_LATER_AFTER_DAYS} days untouched. Ends after ${UNANSWERED_REQUEST_ENDS_AFTER_DAYS} days if nobody decides.`,
  /**
   * "If you ignore it", for a message to send outside the pod: it never
   * leaves the count ({@link isOutboundSendProposal}), it ends unanswered.
   */
  endsIfIgnored: `Ends after ${UNANSWERED_REQUEST_ENDS_AFTER_DAYS} days if nobody decides.`,
  /** The empty line of a list whose only items wait in the Review later fold. */
  nothingNewWaiting: "Nothing new is waiting on you.",
  /** Who waits on a proposal, by the pod's reason (`ProposalWaits.reason`). */
  waitReason: {
    parked_run: "The agent is paused until you decide",
    gate: `The ${JOB_NOUN} can't go on until you decide`,
    owed_slot: `The agent needs this to finish the ${JOB_NOUN}`,
  } satisfies Record<ProposalWaitReason, string>,
  /** An expiry its session's end may come before. */
  orSessionEnd: (expiry: string): string =>
    `${expiry}, or when the ${JOB_NOUN} ends`,
} as const;

/**
 * The fate's tone. Amber only for a real deadline (`expires`): every other
 * fate keeps the item, or ends it quietly with its session, and an amber mark
 * on most cards would stop meaning "act soon".
 */
export const FATE_TONE: Record<ProposalFateKind, UnitTone> = {
  expires: "warning",
  dies_with_session: "textMuted",
  until_decided: "textMuted",
  review_later: "textMuted",
};

/**
 * Does an agent WAIT on this proposal (`waitsOnIt`)?
 *   `gate`       — it is an awaited plan/deploy gate (`AWAITED_GATE_PROPOSAL_TYPES`).
 *   `owed_slot`  — it fills a slot the session owes.
 *   `parked_run` — its session's run is parked `waiting_on_you`.
 */
export const PROPOSAL_WAIT_REASONS = [
  "gate",
  "owed_slot",
  "parked_run",
] as const;
export type ProposalWaitReason = (typeof PROPOSAL_WAIT_REASONS)[number];

export interface ProposalWaits {
  waits: boolean;
  /** Present only when `waits`. */
  reason?: ProposalWaitReason;
}
