/**
 * Which pending proposals one "Approve all" press takes: THE rule every bulk
 * surface reads (pod admin's Review queue, a review set, a session's Proposed
 * changes), so no two of them disagree on what a person approves without
 * pointing at it.
 *
 * SELECTABLE: deciding the row from a list is honest at all. It stands for ONE
 * proposal (a question, or a "×N" cluster carrying one sample id, is never in
 * a batch), the viewer may decide it, and the revision the reader saw is
 * known, so the approval is bound to it (`expectedRevisions`).
 *
 * APPROVE ALL TAKES EVERYTHING ELSE (founder, 15 Dec 2026, decision
 * d3bf0b7b: "we also should remove on the review list the system that say
 * that some approvals need to be made separately, no, I can approve really
 * all in one click"). Until then (founder default, 4 Dec 2026) sensitive,
 * high-risk, irreversible and page-only items were held apart and decided one
 * by one; they are swept in now. The one item left out is one that needs the
 * person's INPUT to apply (`proposalNeedsInput`: a choice, a value, a form):
 * that is not an approval, it is an answer, so it is listed with its door.
 *
 * Safety stays per item, on the pod: each item applies on its own, bound to
 * the revision the reader saw; a stale or conflicting one is refused (never
 * overwritten) and never blocks the others; a sensitive one still asks its
 * proof of presence. A surface marks an irreversible or high-risk row
 * (information only).
 *
 * Pure.
 */

/** What the rule reads about one row. Each fact is the caller's to derive. */
export interface BulkFacts {
  /** The proposal the row stands for, or null (a question, an ask). */
  proposalId: string | null;
  /** How many requests the row stands for (a cluster carries one sample id). */
  count: number;
  /** The reader's view loaded it: the revision it shows is known. */
  revisionKnown: boolean;
  /** The pod says this viewer may not decide it (`viewerCanReview`). */
  undecidable: boolean;
  /** Only the person's answer applies it (`proposalNeedsInput`). */
  needsInput: boolean;
}

/** Why a row is not taken. Words live with each surface. */
export type BulkHoldReason =
  "not_a_proposal" | "cluster" | "undecidable" | "needs_input" | "not_loaded";

export type BulkEligibility =
  | { selectable: true; sweep: true }
  | { selectable: false; reason: BulkHoldReason };

export function bulkEligibility(f: BulkFacts): BulkEligibility {
  if (!f.proposalId) return { selectable: false, reason: "not_a_proposal" };
  if (f.count !== 1) return { selectable: false, reason: "cluster" };
  if (f.undecidable) return { selectable: false, reason: "undecidable" };
  if (f.needsInput) return { selectable: false, reason: "needs_input" };
  if (!f.revisionKnown) return { selectable: false, reason: "not_loaded" };
  return { selectable: true, sweep: true };
}

/**
 * Most proposal ids one review-set link names (`/review?ids=`). Equal to the
 * list filter's bound (`PROPOSAL_IDS_FILTER_MAX`, api), so the page reads the
 * whole set in one call.
 */
export const REVIEW_SET_MAX_IDS = 100;
