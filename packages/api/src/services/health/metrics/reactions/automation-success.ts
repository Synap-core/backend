/**
 * `reactions.automation_success` — the share of finished automation runs
 * that COMPLETED (the key keeps its first name: keys are stable).
 *
 * Limit, stated: a run reads `completed` from its own status. An automation
 * that starts AI work (playbook runs) can complete while every child run it
 * started fails (the 2026-10 incident, `services/diagnose/automation-dispatch.ts`
 * `childFailed7d`), so it scores 100% here. Its children's failures are not
 * in this number; folding them in is a follow-up (named in backend#1581).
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
  drizzleSql,
  automations,
  automationRuns,
} from "@synap/database";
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
        ? `All ${finished} automation runs that finished in the last ${AUTOMATION_SUCCESS_WINDOW_DAYS} days completed (an AI run's own result, not the playbook runs it started).`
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
  const n = (where: SQL) =>
    drizzleSql<number>`(count(*) filter (where ${where}))::int`;
  const rows = await db
    .select({
      automationId: automationRuns.automationId,
      name: automations.name,
      completed: n(drizzleSql`${automationRuns.status} = 'completed'`),
      failed: n(
        drizzleSql`${automationRuns.status} = 'failed' and not ${stop}`
      ),
      budgetStops: n(stop),
      skipped: n(drizzleSql`${automationRuns.status} = 'skipped'`),
      cancelled: n(drizzleSql`${automationRuns.status} = 'cancelled'`),
      blockedByPolicy: n(
        drizzleSql`${automationRuns.status} = 'blocked_by_policy'`
      ),
    })
    .from(automationRuns)
    .innerJoin(automations, eq(automations.id, automationRuns.automationId))
    .where(
      and(
        gte(automationRuns.startedAt, since),
        lt(automationRuns.startedAt, until)
      )
    )
    .groupBy(automationRuns.automationId, automations.name);
  return rows.map((r) => ({
    automationId: r.automationId,
    name: r.name ?? "Automation",
    completed: Number(r.completed),
    failed: Number(r.failed),
    budgetStops: Number(r.budgetStops),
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
