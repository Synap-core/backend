/**
 * PROPOSAL ATTENTION — where a proposal belongs in the person's day.
 *
 * Three answers, one rule, every surface:
 *
 * - `decide`  — a verdict is still the person's to give (pending, or approved
 *               but the write threw and is retryable).
 * - `notice`  — an agent write that EXECUTED without anyone seeing it
 *               (`auto_approved`). The person did not decide it, so it is
 *               owed a glance — the "on your behalf" feed.
 * - `history` — everything already settled by a person (approved, rejected),
 *               or undone, withdrawn, expired — plus session BOOKKEEPING
 *               receipts, which are an agent keeping its own session record
 *               up to date, not work done for the person.
 *
 * Why this exists: the list door's `validated` filter folds `approved` ∪
 * `auto_approved`, so "what agents did for me" mixed writes the person decided
 * with writes nobody saw. Measured 2026-09-25: 30 auto-approved receipts in 7
 * hours against 3 pending decisions, 17 of the 30 `focus_session.*`
 * bookkeeping.
 *
 * PURE and dependency-free, published as its own LEAF subpath
 * (`@synap-core/types/proposals/attention`) for the same reason as
 * `./intent`: a value import from the large `./proposals` barrel is what
 * crashes Hermes. It imports nothing.
 *
 * Reads fields ALREADY ON THE WIRE (`status`, `proposalType`, `targetType`,
 * `data`), so there is nothing to regenerate or backfill. Its one import is
 * the failure-handling leaf, itself pure and React-Native-safe.
 */

import { isFailureHeldOffPerson } from "./failure-handling.js";

export type ProposalAttention = "decide" | "notice" | "history";

/** Every status a proposal row can carry, as stored. */
export const PROPOSAL_STATUSES = [
  "pending",
  "approved",
  "rejected",
  "auto_approved",
  "reverted",
  "approval_failed",
  "withdrawn",
  "expired",
] as const;
export type ProposalStatusValue = (typeof PROPOSAL_STATUSES)[number];

/**
 * The statuses nobody has decided yet: waiting for a review, or a review whose
 * approval failed (it is retried, repaired or ended). THE one list: the
 * database's end helpers re-assert it in their WHERE, and every surface asks
 * {@link isProposalUndecided} rather than keep its own copy (plan 8032a127 D6:
 * relay `isLiveStatus`, pod admin `isActionable`, web `isPending`, browser
 * `TERMINAL_STATUSES` and backend literal lists were five).
 */
export const UNDECIDED_PROPOSAL_STATUSES = [
  "pending",
  "approval_failed",
] as const satisfies readonly ProposalStatusValue[];
export type UndecidedProposalStatus =
  (typeof UNDECIDED_PROPOSAL_STATUSES)[number];

/**
 * Can someone still decide this proposal? Read case-insensitively, as the
 * list door and older rows spell it; an unknown status is not undecided.
 */
export function isProposalUndecided(
  status: string | null | undefined
): boolean {
  const key = (status ?? "").trim().toLowerCase();
  return (UNDECIDED_PROPOSAL_STATUSES as readonly string[]).includes(key);
}

// ── Coverage floor ──────────────────────────────────────────────────────────
// The list above must be EXACTLY the DB enum (`ProposalStatus` in
// `@synap/database/schema/proposals.ts`). The database proves it, on its side
// of the edge (`packages/database/src/wire-parity/proposals.ts`): a status added
// there and not here — or a stale one left here — stops the database build.
// `STATUS_ATTENTION` below is then `satisfies Record<…>`, so a status present
// in the list but not classified fails this package's build.

/** Attention by status alone — before the bookkeeping demotion. */
export const STATUS_ATTENTION = {
  pending: "decide",
  // Approved, but applying it threw — still a verdict owed (retry or dismiss),
  // unless the pod handed it to the AI that filed it (`data.failure.handling`,
  // read by `resolveProposalAttention` below).
  approval_failed: "decide",
  auto_approved: "notice",
  approved: "history",
  rejected: "history",
  reverted: "history",
  withdrawn: "history",
  expired: "history",
} as const satisfies Record<ProposalStatusValue, ProposalAttention>;

/** The target kind a bookkeeping receipt touches. */
export const SESSION_BOOKKEEPING_TARGET_TYPE = "focus_session";

/** The verbs that make a `focus_session` receipt the session's own record-keeping. */
const SESSION_BOOKKEEPING_VERBS = ["create", "update"] as const;

/**
 * Every stored `proposal_type` spelling of a bookkeeping verb — the bare verb
 * and the `focus_session.`-dotted form (see {@link ProposalAttentionInput}).
 * {@link isSessionBookkeeping} and the list door's SQL filter both read THIS
 * set, so the two can never disagree on what bookkeeping is.
 */
export const SESSION_BOOKKEEPING_PROPOSAL_TYPES: readonly string[] =
  SESSION_BOOKKEEPING_VERBS.flatMap((verb) => [
    verb,
    `${SESSION_BOOKKEEPING_TARGET_TYPE}.${verb}`,
  ]);

export interface ProposalAttentionInput {
  status: string | null | undefined;
  /**
   * The `proposal_type` column. Auto-approved receipts store the dotted
   * `${targetType}.${action}` ("focus_session.update"); pending rows filed
   * through `checkPermissionOrPropose` store the BARE verb ("update"). Both
   * shapes are read.
   */
  proposalType?: string | null;
  /** The `target_type` column — the kind the write touched. */
  targetType?: string | null;
  /**
   * The stored envelope (`proposals.data`). Read for ONE fact: who handles a
   * failed approval now (`data.failure.handling`, `./failure-handling.ts`).
   * Absent, a failed approval stays the person's to decide.
   */
  data?: unknown;
  /**
   * The status of the session the request is filed in, when the caller read
   * it: a failed approval handed back to an AI whose session ended is the
   * person's again (`effectiveFailureOwner`).
   */
  sessionStatus?: string | null;
}

/**
 * Is this row an agent updating its own session record (start, progress,
 * status) rather than a write made for the person?
 *
 * `targetType === "focus_session"` alone is NOT enough: stage gates and dev
 * approvals also target a session, and those are decisions. Only the create /
 * update verbs qualify, in either the bare or the `focus_session.`-dotted form.
 */
export function isSessionBookkeeping(input: ProposalAttentionInput): boolean {
  if (input.targetType !== SESSION_BOOKKEEPING_TARGET_TYPE) return false;
  return SESSION_BOOKKEEPING_PROPOSAL_TYPES.includes(input.proposalType ?? "");
}

function isProposalStatus(value: string): value is ProposalStatusValue {
  return Object.prototype.hasOwnProperty.call(STATUS_ATTENTION, value);
}

/**
 * The ONE attention rule. Returns `null` for a status this build does not know
 * (a newer server than client) — an unknown status is never guessed into a
 * bucket. `validated` is a LIST FILTER alias (approved ∪ auto_approved), not a
 * row status, and is deliberately unknown here: it cannot say whether anyone
 * saw the write.
 */
export function resolveProposalAttention(
  input: ProposalAttentionInput
): ProposalAttention | null {
  const status = input.status ?? "";
  if (!isProposalStatus(status)) return null;
  const byStatus: ProposalAttention = STATUS_ATTENTION[status];
  // A failed approval the pod handed back to the AI that filed it (or that
  // the pod retries itself) is out of the person's hands: still visible, out
  // of their needs-you count (founder, 3 Dec 2026, decision A1). Only the
  // stamp moves it; an unstamped failure is a decision, as before.
  if (
    isFailureHeldOffPerson({
      status,
      data: input.data,
      sessionStatus: input.sessionStatus,
    })
  )
    return "notice";
  // Bookkeeping only DEMOTES an unseen receipt. A pending session create
  // ("Start X for Y") is still a decision.
  if (byStatus === "notice" && isSessionBookkeeping(input)) return "history";
  return byStatus;
}
