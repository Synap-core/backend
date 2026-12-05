/**
 * What one "Approve all" press on a list of pending proposals does (a
 * session's Proposed changes, or a review set `/review?ids=`), as pure
 * functions so the rule and the run are tests.
 *
 *   • WHICH: only rows the shared sweep rule takes (`bulkEligibility`,
 *     `@synap-core/types/proposals`): ordinary, undoable, decidable by this
 *     viewer, not page-only, not sensitive. Every other row is listed apart
 *     with its reason and decided on its own page.
 *   • ORDER: structure first (`sessionApprovalOrder`: a space before its
 *     kinds, a kind before its fields).
 *   • BINDING: each id carries the revision the page rendered
 *     (`expectedRevisions`), so a request changed since is refused, not
 *     approved unseen.
 *   • RUN: through `proposals.batchApprove`, never `approveSession` (whose
 *     `actingOnItsPage` lets an acting item through from a heading). Each item
 *     settles on its own: a refused item never stops the others (founder
 *     default, 4 Dec 2026). A later item that needed a refused one is refused
 *     by the pod in turn, and named.
 *
 * Every floor still runs on the pod, per item: this only decides what the
 * page offers and sends.
 */

import {
  PROPOSAL_BATCH_MAX,
  bulkEligibility,
  proposalNeedsItsPage,
  sessionApprovalOrder,
  type BulkEligibility,
  type BulkHoldReason,
} from "@synap-core/types/proposals";
import type { PresenceSensitivityChoice } from "@synap-core/types/presence";
import { needsPresence } from "../../presence/presence-model";
import { isRemoval } from "../../../(admin)/review/_lib/review-rows";

/** The fields of a `proposals.list` row the sweep reads (structural). */
export interface SweepRow {
  id: string;
  proposalType: string;
  targetType: string;
  data?: unknown;
  createdAt?: Date | string | null;
  viewerCanReview?: boolean;
  revisionHistory?: unknown;
  /** The pod's decision class (`proposalClassFields`). */
  class?: string | null;
  /** The pod's answer: can approving it be undone? */
  revertable?: boolean;
}

export function sweepEligibility(
  row: SweepRow,
  sensitivity: PresenceSensitivityChoice | null
): BulkEligibility {
  return bulkEligibility({
    proposalId: row.id,
    count: 1,
    revisionKnown: Array.isArray(row.revisionHistory),
    undecidable: row.viewerCanReview !== true,
    pageOnly: proposalNeedsItsPage(row),
    sensitive: needsPresence(row, sensitivity),
    highRisk:
      isRemoval(row) || row.class === "access" || row.class === "governance",
    irreversible: row.revertable === false,
  });
}

export interface SweepPlan<R extends SweepRow> {
  /** What the press approves, in approval order. */
  sweep: R[];
  /** Each id's rendered revision (`revisionHistory.length`). */
  expectedRevisions: Record<string, number>;
  /** Decided one by one, each with why. */
  apart: Array<{ row: R; reason: BulkHoldReason }>;
}

export function sweepPlan<R extends SweepRow>(
  rows: readonly R[],
  sensitivity: PresenceSensitivityChoice | null
): SweepPlan<R> {
  const swept: R[] = [];
  const apart: SweepPlan<R>["apart"] = [];
  for (const row of rows) {
    const e = sweepEligibility(row, sensitivity);
    if (e.selectable && e.sweep) swept.push(row);
    else apart.push({ row, reason: e.reason });
  }
  const expectedRevisions: Record<string, number> = {};
  for (const row of swept) {
    expectedRevisions[row.id] = (row.revisionHistory as unknown[]).length;
  }
  return { sweep: sessionApprovalOrder(swept), expectedRevisions, apart };
}

export interface SweepItemResult {
  proposalId: string;
  success: boolean;
  error?: string;
}

/**
 * Send the plan in calls of at most `PROPOSAL_BATCH_MAX`, in order, each id
 * bound to its revision. A call that throws answers every id in it as not
 * approved (the caller's `onError` says why) and the run goes on.
 */
export async function runSweep(
  plan: Pick<SweepPlan<SweepRow>, "sweep" | "expectedRevisions">,
  send: (input: {
    proposalIds: string[];
    expectedRevisions: Record<string, number>;
  }) => Promise<{ results: SweepItemResult[] }>
): Promise<SweepItemResult[]> {
  const ids = plan.sweep.map((r) => r.id);
  const out: SweepItemResult[] = [];
  for (let i = 0; i < ids.length; i += PROPOSAL_BATCH_MAX) {
    const chunk = ids.slice(i, i + PROPOSAL_BATCH_MAX);
    const expectedRevisions = Object.fromEntries(
      chunk.map((id) => [id, plan.expectedRevisions[id]!])
    );
    try {
      const res = await send({ proposalIds: chunk, expectedRevisions });
      const byId = new Map(res.results.map((r) => [r.proposalId, r]));
      for (const id of chunk) {
        out.push(byId.get(id) ?? { proposalId: id, success: false });
      }
    } catch {
      for (const id of chunk) out.push({ proposalId: id, success: false });
    }
  }
  return out;
}
