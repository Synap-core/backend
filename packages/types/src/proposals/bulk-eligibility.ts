/**
 * Which pending proposals one "Approve all" press may sweep in: THE rule every
 * bulk surface reads (pod admin's session and set pages, the browser Inbox,
 * Relay groups), so no two of them disagree on what a person approves without
 * pointing at it. Ported from the browser's Inbox select mode
 * (`bulk-decide-model.ts`), with sensitive items added to the own-tick list.
 *
 * SELECTABLE: deciding the row from a list is honest at all. It stands for ONE
 * proposal (a question, or a "×N" cluster carrying one sample id, is never in
 * a batch), the viewer may decide it, its own page is not the only place it
 * may be decided (`proposalPageOnlyReason`), and the revision the reader saw
 * is known, so the approval is bound to it (`expectedRevisions`).
 *
 * SWEEP (founder default, 4 Dec 2026): one press takes only ordinary writes
 * that can be undone. Each of these stays out and is decided on its own:
 *   · sensitive: the pod asks a proof of presence for it (one proof names one
 *     proposal, never a batch: W3);
 *   · high risk: a removal, or an access or scope grant (severity other than
 *     ordinary);
 *   · irreversible: the pod says approving it can't be undone.
 *
 * The rule only decides what a surface OFFERS. Every floor still runs on the
 * pod, per item, whatever a client sends.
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
  /** Only its own page may decide it (`proposalNeedsItsPage`). */
  pageOnly: boolean;
  /** Approving it needs a proof of presence (`sensitiveApprovalReason`). */
  sensitive: boolean;
  /** A removal, or an access or scope grant. */
  highRisk: boolean;
  /** The pod says approving it can't be undone. */
  irreversible: boolean;
}

/** Why a row is not swept. Words live with each surface. */
export type BulkHoldReason =
  | "not_a_proposal"
  | "cluster"
  | "undecidable"
  | "page_only"
  | "not_loaded"
  | "sensitive"
  | "high_risk"
  | "irreversible";

export type BulkEligibility =
  | { selectable: true; sweep: true }
  | {
      selectable: true;
      sweep: false;
      reason: Extract<
        BulkHoldReason,
        "sensitive" | "high_risk" | "irreversible"
      >;
    }
  | {
      selectable: false;
      reason: Exclude<
        BulkHoldReason,
        "sensitive" | "high_risk" | "irreversible"
      >;
    };

export function bulkEligibility(f: BulkFacts): BulkEligibility {
  if (!f.proposalId) return { selectable: false, reason: "not_a_proposal" };
  if (f.count !== 1) return { selectable: false, reason: "cluster" };
  if (f.undecidable) return { selectable: false, reason: "undecidable" };
  if (f.pageOnly) return { selectable: false, reason: "page_only" };
  if (!f.revisionKnown) return { selectable: false, reason: "not_loaded" };
  if (f.sensitive)
    return { selectable: true, sweep: false, reason: "sensitive" };
  if (f.highRisk)
    return { selectable: true, sweep: false, reason: "high_risk" };
  if (f.irreversible)
    return { selectable: true, sweep: false, reason: "irreversible" };
  return { selectable: true, sweep: true };
}

/**
 * Most proposal ids one review-set link names (`/review?ids=`). Equal to the
 * list filter's bound (`PROPOSAL_IDS_FILTER_MAX`, api), so the page reads the
 * whole set in one call.
 */
export const REVIEW_SET_MAX_IDS = 100;
