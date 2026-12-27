/**
 * What ONE confirm says before "Approve everything" (the page's, or one
 * project's) runs, as a pure function so the counts are a test. It reads the
 * SAME plan the sweep sends (`sweepPlan`), so the words and the run cannot
 * disagree: the total is what `runSweep` will send, the types are counted
 * from those proposals, and what stays is everything in scope the plan does
 * not take (a question, an access request, a change that needs the person's
 * input, one that names nothing, one the viewer may not decide).
 *
 * Founder decision d3bf0b7b (15 Dec 2026): one click approves all; only what
 * needs the person's INPUT stays out; an irreversible or high-risk change
 * keeps its mark. Nothing is held back here, it is only told.
 */

import type { PresenceSensitivityChoice } from "@synap-core/types/presence";
import type { ReviewPackage } from "@synap-core/types/proposals/review-package";
import {
  requestReading,
  runSweep,
  sweepMarkOf,
  sweepPlan,
  type SweepItemResult,
  type SweepPlan,
  type SweepRow,
} from "../../../_lib/object/views/proposed-sweep";
import { releaseFactsOf } from "./review-release";
import { itemCount, sweepAllOf, type ReviewRow } from "./review-rows";

export interface SweepConfirm {
  /** What the press approves: the proposals the plan sends. */
  total: number;
  /** The same, by the decision each asks, most of them first. */
  byPackage: Array<{ package: ReviewPackage; n: number }>;
  /** Releases by what approving lets happen. */
  pushes: number;
  publishes: number;
  deploys: number;
  /** A release whose payload names no step. */
  ships: number;
  /** Taken, and cannot be undone once approved. */
  irreversible: number;
  /** Those, by title: the person reads which ones, not only how many. */
  irreversibleTitles: string[];
  /** Taken, and removes something or changes who may act. */
  highRisk: number;
  /** In scope and not taken: it needs the person. */
  stays: number;
  /** In scope and not taken: the page could not read it (yet). */
  unread: number;
  /** The ids the sweep will send, in order. */
  ids: string[];
  /** The rows the press stands for (for the receipt's per-row count). */
  rows: ReviewRow[];
  /**
   * The plan the counts were read from, sent as is (`runConfirmed`): a
   * request edited while the confirm is open goes out with the revision the
   * person was told about, so the pod refuses it instead of approving a
   * version nobody saw.
   */
  plan: SweepPlan<SweepRow>;
}

export function sweepConfirmOf<R extends SweepRow>(
  rows: readonly ReviewRow[],
  pending: readonly R[],
  sensitivity: PresenceSensitivityChoice | null
): SweepConfirm {
  const take = sweepAllOf(rows);
  const wanted = new Set(take.proposalIds);
  const plan = sweepPlan(
    pending.filter((p) => wanted.has(p.id)),
    sensitivity
  );
  const packageOf = new Map<string, ReviewPackage>();
  for (const r of take.rows)
    for (const id of r.batchIds ?? []) packageOf.set(id, r.package);

  const byPackage = new Map<ReviewPackage, number>();
  let pushes = 0;
  let publishes = 0;
  let deploys = 0;
  let ships = 0;
  const irreversibleTitles: string[] = [];
  let highRisk = 0;
  for (const p of plan.sweep) {
    const pkg = packageOf.get(p.id);
    if (pkg) byPackage.set(pkg, (byPackage.get(pkg) ?? 0) + 1);
    const release = releaseFactsOf(p);
    if (release) {
      if (release.step === "push") pushes += 1;
      else if (release.step === "publish") publishes += 1;
      else if (release.step === "deploy") deploys += 1;
      else ships += 1;
    } else if (p.proposalType === "dev.deploy_approval") {
      // A deploy approval whose payload cannot be read is still a release.
      ships += 1;
    }
    const mark = sweepMarkOf(p);
    if (mark === "irreversible")
      irreversibleTitles.push(requestReading(p).heading);
    else if (mark === "high_risk") highRisk += 1;
  }
  const total = plan.sweep.length;
  const read = new Set(pending.map((p) => p.id));
  const unread = itemCount(
    rows.filter(
      (r) =>
        r.detail?.kind === "proposal" &&
        !r.expired &&
        r.ids.some((id) => id !== r.key && !read.has(id))
    )
  );
  return {
    total,
    byPackage: [...byPackage]
      .map(([pkg, n]) => ({ package: pkg, n }))
      .sort((a, b) => b.n - a.n),
    pushes,
    publishes,
    deploys,
    ships,
    irreversible: irreversibleTitles.length,
    irreversibleTitles,
    highRisk,
    stays: Math.max(0, itemCount(rows) - total - unread),
    unread,
    ids: plan.sweep.map((p) => p.id),
    rows: take.rows,
    plan,
  };
}

/** How many a page-level press would approve, read off the rows alone (no plan yet). */
export function eligibleCount(rows: readonly ReviewRow[]): number {
  return sweepAllOf(rows).proposalIds.length;
}

/**
 * What the confirmed press SENDS: the plan over the pending proposals of
 * these rows (`sweepPlan`: structure first, each id bound to the revision the
 * page read, the sensitive ones proved up front), run in calls of at most
 * `PROPOSAL_BATCH_MAX` (`runSweep`) through `proposals.batchApprove`. The ONE
 * door every "Approve all" uses; nothing of the rows' own is sent besides.
 */
export async function runSweepOf<R extends SweepRow>(
  rows: readonly ReviewRow[],
  pending: readonly R[],
  sensitivity: PresenceSensitivityChoice | null,
  send: Parameters<typeof runSweep>[1]
): Promise<SweepItemResult[]> {
  const ids = new Set(rows.flatMap((r) => r.batchIds ?? []));
  const plan = sweepPlan(
    pending.filter((p) => ids.has(p.id)),
    sensitivity
  );
  if (plan.sweep.length === 0) return [];
  return runSweep(plan, send);
}

/** What a confirmed "Approve everything" sends: the plan its confirm counted. */
export async function runConfirmed(
  confirm: SweepConfirm,
  send: Parameters<typeof runSweep>[1]
): Promise<SweepItemResult[]> {
  if (confirm.plan.sweep.length === 0) return [];
  return runSweep(confirm.plan, send);
}
