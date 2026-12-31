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
 *     person's INPUT (a choice) is, with its door, and a row whose title
 *     names nothing ("Update", `requestReading`): approving it from a list
 *     would be approving a change nobody was shown (review 8a3cf0d7 must-fix
 *     1), so it is opened, never swept. Two more stay (founder, 30 Dec 2026,
 *     decision 46d7b423): a request that gives ACCESS is decided one at a
 *     time, on every page, and one whose time ran out is history. Every row
 *     left out carries its own reason (`SweepHold`), told in the confirm
 *     (`sweep-confirm-model.ts`). An irreversible or high-risk row
 *     wears a mark (`sweepMarkOf`, information only). Review's rows and
 *     groups read this same rule (`review-rows.ts`), so the two pages never
 *     disagree.
 *   • HOW MANY: all of them. The pages read up to `PENDING_READ_MAX` waiting
 *     requests, one by one (never a sample of a group), and `runSweep` sends
 *     them in calls of `PROPOSAL_BATCH_MAX`.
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

import { PresenceDeclined } from "../../presence/presence-model";
import type { InvitationAnswer } from "../../receipt/decision-receipt";
import {
  proposalHeading,
  proposalSubjectName,
} from "@synap-core/types/proposals/readings";
import {
  PROPOSAL_BATCH_MAX,
  bulkEligibility,
  proposalNeedsInput,
  sessionApprovalOrder,
  type BulkEligibility,
  type BulkHoldReason,
} from "@synap-core/types/proposals";
import type { PresenceSensitivityChoice } from "@synap-core/types/presence";
import {
  DESTRUCTIVE_ACTIONS,
  isDestructiveAction,
} from "@synap/governance-policy";
import { needsPresence } from "../../presence/presence-model";
import { proposalExpiresAt, proposalLapsed } from "../../proposal-expiry";

/**
 * The most waiting requests one page reads (`proposals.list`), in one call:
 * the bound of the pod's own scan of them (`proposals.groups`). Past it the
 * page says that it lists the newest ones only.
 */
export const PENDING_READ_MAX = 1000;

/**
 * A proposal that TAKES SOMETHING AWAY — the governance floor's destructive
 * actions, plus the removal verbs below that floor. Read off the proposal's
 * own type and, for a capability run, the verb it executes
 * (`entity.delete`). Such a change is never approved from a list row.
 */
const REMOVAL_ACTIONS: ReadonlySet<string> = new Set([
  ...DESTRUCTIVE_ACTIONS,
  "remove",
  "revoke",
  "retire",
  "propose_retire",
]);

export function isRemoval(f: {
  proposalType: string;
  data?: unknown;
}): boolean {
  const action = (token: string) => {
    const verb = token.slice(token.lastIndexOf(".") + 1);
    return REMOVAL_ACTIONS.has(verb) || isDestructiveAction(verb);
  };
  if (action(f.proposalType)) return true;
  const data = f.data as { verbId?: unknown } | null | undefined;
  return typeof data?.verbId === "string" && action(data.verbId);
}

/** The fields of a `proposals.list` row the sweep reads (structural). */
export interface SweepRow {
  id: string;
  proposalType: string;
  targetType: string;
  data?: unknown;
  /** What it is the twin of, as the pod answers this reader. */
  placeDoubles?: readonly unknown[] | null;
  createdAt?: Date | string | null;
  /** Its class's lifetime, from the moment it was asked; null = none. */
  lifetimeHours?: number | null;
  viewerCanReview?: boolean;
  /** Why not, its space and its session: what the reason's sentence reads. */
  viewerCanReviewReason?: string | null;
  workspaceId?: string | null;
  sessionId?: string | null;
  revisionHistory?: unknown;
  /** The pod's decision class (`proposalClassFields`). */
  class?: string | null;
  /** The pod's answer: can approving it be undone? */
  revertable?: boolean;
  /** What the title reader names it by (`proposalHeading`). */
  targetName?: string | null;
  targetId?: string | null;
  /** The changed entity's own kind, as the pod read it. */
  targetProfileSlug?: string | null;
  agentActorName?: string | null;
  review?: unknown;
  request?: { data?: unknown; summary?: string | null } | null;
  /** What the list left out of a long request; its review reads it whole. */
  listOmitted?: object;
}

/**
 * A request's title through the ONE title reader (`proposalHeading`, what
 * the session page, the request page and Review draw), and whether it names
 * what it changes: a reading of its own type, or the object's name. A title
 * that is only its verb ("Update") names nothing: approving it from a list
 * would be approving blind (review 8a3cf0d7 must-fix 1).
 */
export function requestReading(row: SweepRow): {
  heading: string;
  named: boolean;
} {
  const payload = row.request?.data ?? row.data;
  const h = proposalHeading(row, payload);
  return {
    heading: h.heading,
    named: !h.generic || proposalSubjectName(row, payload) !== null,
  };
}

/**
 * Why a row is not taken: the shared rule's reasons, plus `unnamed`, a
 * request whose title names nothing (`requestReading`), opened to be seen;
 * `access`, one that gives access, decided alone; `expired`, one whose time
 * ran out.
 */
export type SweepHold = BulkHoldReason | "unnamed" | "access" | "expired";

export type SweepEligibility =
  | Extract<BulkEligibility, { selectable: true }>
  | { selectable: false; reason: SweepHold };

export function sweepEligibility(
  row: SweepRow,
  now: number = Date.now()
): SweepEligibility {
  const e = bulkEligibility({
    proposalId: row.id,
    count: 1,
    revisionKnown: Array.isArray(row.revisionHistory),
    undecidable: row.viewerCanReview !== true,
    needsInput: proposalNeedsInput(row),
  });
  if (!e.selectable) return e;
  if (proposalLapsed(proposalExpiresAt(row.createdAt, row.lifetimeHours), now))
    return { selectable: false, reason: "expired" };
  if (row.class === "access") return { selectable: false, reason: "access" };
  return requestReading(row).named
    ? e
    : { selectable: false, reason: "unnamed" };
}

/** What a swept row is marked with, for the reader only: it is still taken. */
export type SweepMark = "irreversible" | "high_risk";

export function sweepMarkOf(row: SweepRow): SweepMark | null {
  // The pod's two answers: approving cannot be taken back, or what a deletion
  // removes cannot be brought back (what the request's sentence says).
  const removal = (
    row.review as { removal?: { recoverable?: unknown } } | null | undefined
  )?.removal;
  if (row.revertable === false || removal?.recoverable === false)
    return "irreversible";
  if (isRemoval(row) || row.class === "governance") return "high_risk";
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
  apart: Array<{ row: R; reason: SweepHold }>;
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
  /** `none`: the request ended with nothing applied (no longer needed). */
  effect?: { applied: string };
  /** A share's new invitation: did its email go (`unmailedIn`). */
  invitation?: InvitationAnswer;
}

/**
 * Send the plan in calls of at most `PROPOSAL_BATCH_MAX`, in order, each id
 * bound to its revision. A call that throws answers every id in it as not
 * approved (the caller's `onError` says why) and the run goes on, unless the
 * person declined to confirm: that ends the run. `onProgress` hears how many
 * have an answer after each call.
 */
export async function runSweep(
  plan: Pick<SweepPlan<SweepRow>, "sweep" | "expectedRevisions"> &
    Partial<Pick<SweepPlan<SweepRow>, "upFrontIds">>,
  send: (input: {
    proposalIds: string[];
    expectedRevisions: Record<string, number>;
    upFrontIds?: string[];
  }) => Promise<{ results: SweepItemResult[] }>,
  onProgress?: (answered: number) => void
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
    } catch (err) {
      // Declined: the person said no to this press, so no later call may ask
      // again. Nothing from here on is sent.
      const rest = err instanceof PresenceDeclined ? ids.slice(i) : chunk;
      for (const id of rest) out.push({ proposalId: id, success: false });
      if (rest !== chunk) break;
    }
    onProgress?.(out.length);
  }
  return out;
}
