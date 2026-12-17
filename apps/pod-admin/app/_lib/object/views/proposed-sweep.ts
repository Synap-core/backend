/**
 * What one "Approve all" press on a list of pending proposals does (a
 * session's Proposed changes, or a review set `/review?ids=`), as pure
 * functions so the rule and the run are tests.
 *
 *   • WHICH: every row the shared rule takes (`bulkEligibility`,
 *     `@synap-core/types/proposals`): everything the viewer may decide
 *     (founder, 15 Dec 2026, decision d3bf0b7b: "I can approve really all in
 *     one click"). Until then sensitive, high-risk, irreversible and
 *     page-only rows were listed apart; now only a row that needs the
 *     person's INPUT (a choice) is, with its door. An irreversible or
 *     high-risk row wears a mark (`sweepMarkOf`, information only).
 *   • ORDER: structure first (`sessionApprovalOrder`: a space before its
 *     kinds, a kind before its fields).
 *   • BINDING: each id carries the revision the page rendered
 *     (`expectedRevisions`), so a request changed since is refused, not
 *     approved unseen; an item that acts on its own passes the pod only so.
 *   • PROOF: a sensitive item is proved up front (`upFrontIds`, W3): the pod
 *     still asks its proof of presence, per item.
 *   • RUN: through `proposals.batchApprove`. Each item settles on its own: a
 *     refused item never stops the others (founder default, 4 Dec 2026). A
 *     later item that needed a refused one is refused by the pod in turn, and
 *     named.
 *
 * Every floor still runs on the pod, per item: this only decides what the
 * page offers and sends.
 */

import {
  PROPOSAL_BATCH_MAX,
  bulkEligibility,
  proposalNeedsInput,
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

export function sweepEligibility(row: SweepRow): BulkEligibility {
  return bulkEligibility({
    proposalId: row.id,
    count: 1,
    revisionKnown: Array.isArray(row.revisionHistory),
    undecidable: row.viewerCanReview !== true,
    needsInput: proposalNeedsInput(row),
  });
}

/** What a swept row is marked with, for the reader only: it is still taken. */
export type SweepMark = "irreversible" | "high_risk";

export function sweepMarkOf(row: SweepRow): SweepMark | null {
  if (row.revertable === false) return "irreversible";
  if (isRemoval(row) || row.class === "access" || row.class === "governance")
    return "high_risk";
  return null;
}

export interface SweepPlan<R extends SweepRow> {
  /** What the press approves, in approval order. */
  sweep: R[];
  /** Each id's rendered revision (`revisionHistory.length`). */
  expectedRevisions: Record<string, number>;
  /** Swept ids the pod asks a proof of presence for, proved up front. */
  upFrontIds: string[];
  /** Not taken, each with why (mostly: it needs the person's input). */
  apart: Array<{ row: R; reason: BulkHoldReason }>;
}

export function sweepPlan<R extends SweepRow>(
  rows: readonly R[],
  sensitivity: PresenceSensitivityChoice | null
): SweepPlan<R> {
  const swept: R[] = [];
  const apart: SweepPlan<R>["apart"] = [];
  for (const row of rows) {
    const e = sweepEligibility(row);
    if (e.selectable) swept.push(row);
    else apart.push({ row, reason: e.reason });
  }
  const expectedRevisions: Record<string, number> = {};
  for (const row of swept) {
    expectedRevisions[row.id] = (row.revisionHistory as unknown[]).length;
  }
  return {
    sweep: sessionApprovalOrder(swept),
    expectedRevisions,
    upFrontIds: swept
      .filter((row) => needsPresence(row, sensitivity))
      .map((row) => row.id),
    apart,
  };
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
  plan: Pick<SweepPlan<SweepRow>, "sweep" | "expectedRevisions"> &
    Partial<Pick<SweepPlan<SweepRow>, "upFrontIds">>,
  send: (input: {
    proposalIds: string[];
    expectedRevisions: Record<string, number>;
    upFrontIds?: string[];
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
      const inChunk = new Set(chunk);
      const upFrontIds = (plan.upFrontIds ?? []).filter((id) =>
        inChunk.has(id)
      );
      const res = await send({
        proposalIds: chunk,
        expectedRevisions,
        ...(upFrontIds.length > 0 ? { upFrontIds } : {}),
      });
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
