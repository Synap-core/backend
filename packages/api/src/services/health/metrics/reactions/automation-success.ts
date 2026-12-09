/**
 * `reactions.automation_success` — the share of finished automation runs
 * that COMPLETED (the key keeps its first name: keys are stable).
 *
 * An AI automation's own run settles `completed` the moment it LAUNCHES a
 * playbook run, so its own status says nothing about the AI work. This metric
 * therefore reads the children (`metadata.automationRunId` on the session each
 * playbook run belongs to, the link `automation-dispatch.ts` and
 * `automation-parent-settle.ts` read): a `completed` run counts as a success
 * only when no playbook run it started FAILED. One that did counts as failed;
 * one whose children stopped at their budget (and none failed) is a budget
 * stop; one with a child still in flight (not `done` or `lost`, by
 * `runStatusesIn`) and no failure yet is neither (not finished: counted in
 * `inFlight` only). A `cancelled` child (a person let go) is not a failure.
 *
 * Measures: automation runs STARTED in the window that ended `completed`,
 * over those that ended `completed` or `failed`. A budget stop (`failed` +
 * `stop_reason = 'budget'`: its token budget or step limit) is not a failure
 * and is left out of both, by THE one budget-stop rule `budgetStopWhere`
 * (`services/runs/index.ts`, tripwire `one-budget-stop-rule`). "Failed" is
 * the run ledger's own: `failed` and not a budget stop, as the run groups'
 * `failedCount` / `recentFailureWhere` read it (`blocked_by_policy` is a calm
 * governance outcome there and here). `skipped` (precondition false, nothing
 * to do), `cancelled` and `blocked_by_policy` are counted in the breakdown
 * only; a run not finished yet (`running`, `waiting_on_you`) in neither.
 * Population: every automation's runs, POD-WIDE (the diagnose `run` class's
 * `listRunGroups` is the caller's floor and all-time; this is one grouped
 * read over the same ledger, windowed). Window: 7 days, dated by the run's
 * start (`automation_runs_started_at_idx`).
 * Marks (defaults): ≥ AUTOMATION_SUCCESS_OK → ok; ≥ AUTOMATION_SUCCESS_ATTENTION
 * → attention; else degraded. No finished run → value null.
 */

import {
  db,
  and,
  eq,
  gte,
  lt,
  inArray,
  drizzleSql,
  automations,
  automationRuns,
  playbookRuns,
  focusSessions,
} from "@synap/database";
import { runStatusesIn } from "@synap-core/types/units";
import type { SQL } from "drizzle-orm";
import { budgetStopWhere } from "../../../runs/index.js";
import type { MetricDefinition, MetricValue } from "../types.js";
import { MAX_SAMPLE, percent, windowStart } from "./reaction-log-counts.js";

export const AUTOMATION_SUCCESS_WINDOW_DAYS = 7;
/** Default (INFER): a success share at or above this is ok. */
export const AUTOMATION_SUCCESS_OK = 0.95;
/** Default (INFER): at or above this (and below ok) is attention; below, degraded. */
export const AUTOMATION_SUCCESS_ATTENTION = 0.8;

/** One automation's runs in the window, by how they ended. */
export interface AutomationRunTally {
  automationId: string;
  name: string;
  completed: number;
  failed: number;
  budgetStops: number;
  /** Runs `completed` whose started playbook runs are still going: in neither side. */
  inFlight: number;
  skipped: number;
  cancelled: number;
  blockedByPolicy: number;
}

/** PURE: the reading, from each automation's tally. */
export function shapeAutomationSuccess(
  tallies: readonly AutomationRunTally[]
): MetricValue {
  const sum = (k: keyof Omit<AutomationRunTally, "automationId" | "name">) =>
    tallies.reduce((acc, t) => acc + t[k], 0);
  const breakdown = {
    completed: sum("completed"),
    failed: sum("failed"),
    budgetStops: sum("budgetStops"),
    inFlight: sum("inFlight"),
    skipped: sum("skipped"),
    cancelled: sum("cancelled"),
    blockedByPolicy: sum("blockedByPolicy"),
  };
  const finished = breakdown.completed + breakdown.failed;
  if (finished === 0) {
    return {
      value: null,
      numerator: 0,
      denominator: 0,
      mark: "neutral",
      reason: `No automation run finished in the last ${AUTOMATION_SUCCESS_WINDOW_DAYS} days.`,
      breakdown,
    };
  }
  const share = breakdown.completed / finished;
  const mark =
    share >= AUTOMATION_SUCCESS_OK
      ? "ok"
      : share >= AUTOMATION_SUCCESS_ATTENTION
        ? "attention"
        : "degraded";
  const failing = tallies.filter((t) => t.failed > 0);
  const sample = [...failing]
    .sort(
      (a, b) =>
        b.failed - a.failed ||
        a.completed - b.completed ||
        (a.automationId < b.automationId ? -1 : 1)
    )
    .slice(0, MAX_SAMPLE)
    .map((t) => ({
      kind: "automation" as const,
      id: t.automationId,
      label: t.name,
      note: `${t.failed} of ${t.completed + t.failed} runs failed`,
    }));
  return {
    value: share,
    numerator: breakdown.completed,
    denominator: finished,
    mark,
    reason:
      breakdown.failed === 0
        ? `All ${finished} automation runs that finished in the last ${AUTOMATION_SUCCESS_WINDOW_DAYS} days completed, and none of the playbook runs they started failed.`
        : `${percent(share)} of the ${finished} automation runs that finished in the last ${AUTOMATION_SUCCESS_WINDOW_DAYS} days completed; ${breakdown.failed} failed, in ${failing.length === 1 ? "1 automation" : `${failing.length} automations`}.`,
    breakdown,
    ...(sample.length > 0 ? { sample } : {}),
  };
}

/** The automation runs started in `[since, until)`, one row per automation. THROWS on a failed read. */
export async function readAutomationRunTallies(
  since: Date,
  until: Date
): Promise<AutomationRunTally[]> {
  const stop = budgetStopWhere(automationRuns);
  const childStop = budgetStopWhere(playbookRuns);
  const ended = inArray(playbookRuns.status, runStatusesIn(["done", "lost"]));
  const inWindow = and(
    gte(automationRuns.startedAt, since),
    lt(automationRuns.startedAt, until)
  );
  // ONE grouped read of the children, per automation run in the window (no
  // per-row query).
  const child = db
    .select({
      runId: automationRuns.id,
      failed:
        drizzleSql<number>`(count(*) filter (where ${playbookRuns.status} = 'failed' and not ${childStop}))::int`.as(
          "child_failed"
        ),
      stopped:
        drizzleSql<number>`(count(*) filter (where ${childStop}))::int`.as(
          "child_stopped"
        ),
      live: drizzleSql<number>`(count(*) filter (where not (${ended})))::int`.as(
        "child_live"
      ),
    })
    .from(automationRuns)
    .innerJoin(
      focusSessions,
      // read-guard: the cast is on the DRIVING side. `automation_runs` is cut
      // to the window first and each row probes `focus_sessions` by exactly
      // the expression of `idx_focus_sessions_automation_run_id` (migration
      // 0303), as `diagnose/automation-dispatch.ts` does; `uuidFromTextSql`
      // on the metadata side would hide that index.
      drizzleSql`${focusSessions.metadata}->>'automationRunId' = ${automationRuns.id}::text`
    )
    .innerJoin(
      playbookRuns,
      drizzleSql`${playbookRuns.sessionId} = ${focusSessions.id}`
    )
    .where(inWindow)
    .groupBy(automationRuns.id)
    .as("child");

  const own = drizzleSql`${automationRuns.status} = 'completed'`;
  const childFailed = drizzleSql`coalesce(${child.failed}, 0) > 0`;
  const childStopped = drizzleSql`coalesce(${child.stopped}, 0) > 0`;
  const childLive = drizzleSql`coalesce(${child.live}, 0) > 0`;
  const isFailed = drizzleSql`(${automationRuns.status} = 'failed' and not ${stop}) or (${own} and ${childFailed})`;
  const isBudget = drizzleSql`${stop} or (${own} and not ${childFailed} and ${childStopped})`;
  const isInFlight = drizzleSql`${own} and not ${childFailed} and not ${childStopped} and ${childLive}`;
  const n = (where: SQL) =>
    drizzleSql<number>`(count(*) filter (where ${where}))::int`;
  const rows = await db
    .select({
      automationId: automationRuns.automationId,
      name: automations.name,
      completed: n(
        drizzleSql`${own} and not ${childFailed} and not ${childStopped} and not ${childLive}`
      ),
      failed: n(isFailed),
      budgetStops: n(isBudget),
      inFlight: n(isInFlight),
      skipped: n(drizzleSql`${automationRuns.status} = 'skipped'`),
      cancelled: n(drizzleSql`${automationRuns.status} = 'cancelled'`),
      blockedByPolicy: n(
        drizzleSql`${automationRuns.status} = 'blocked_by_policy'`
      ),
    })
    .from(automationRuns)
    .innerJoin(automations, eq(automations.id, automationRuns.automationId))
    .leftJoin(child, eq(child.runId, automationRuns.id))
    .where(inWindow)
    .groupBy(automationRuns.automationId, automations.name);
  return rows.map((r) => ({
    automationId: r.automationId,
    name: r.name ?? "Automation",
    completed: Number(r.completed),
    failed: Number(r.failed),
    budgetStops: Number(r.budgetStops),
    inFlight: Number(r.inFlight),
    skipped: Number(r.skipped),
    cancelled: Number(r.cancelled),
    blockedByPolicy: Number(r.blockedByPolicy),
  }));
}

export const automationSuccessMetric: MetricDefinition = {
  key: "reactions.automation_success",
  section: "reactions",
  label: "Automation runs that completed",
  unit: "rate",
  cadence: "live",
  windowDays: AUTOMATION_SUCCESS_WINDOW_DAYS,
  subject: "automation",
  async read(ctx) {
    return shapeAutomationSuccess(
      await readAutomationRunTallies(
        windowStart(ctx.now, AUTOMATION_SUCCESS_WINDOW_DAYS),
        ctx.now
      )
    );
  },
};
