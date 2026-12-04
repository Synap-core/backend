/**
 * `reactions.rule_outcomes` — the share of the rules' ATTEMPTS that FAILED.
 *
 * Measures: of every outcome the rules logged in the window (applied,
 * proposed, skipped), the share skipped with code `failed` (applying it threw;
 * the job is retried: `@synap/jobs/workers/reactions.ts`). The share is per
 * ATTEMPT, not per move: a rule that throws twice on one move, then applies
 * it on the third try, is 2 failed attempts of 3. Every other skip
 * (paused, conflict, same_write, chain_depth...) is a guard doing its job,
 * not a failure: it is counted in the breakdown, never in the value.
 * Population: every rule's log rows, pod-wide. Window: 7 days.
 * Source: the reaction log (`reaction-log-counts.ts`, one grouped read);
 * rule titles from the one rules read (`listReactions`, in memory: no N+1).
 * Marks (defaults): no failure → ok; any failure → attention; a failed
 * share ≥ RULE_FAILURE_DEGRADED_SHARE → degraded. Nothing fired → value null.
 */

import { listReactions } from "@synap/jobs/utils/reactions.js";
import type {
  MetricDefinition,
  MetricSampleRef,
  MetricValue,
} from "../types.js";
import {
  MAX_SAMPLE,
  percent,
  readReactionLogCounts,
  ruleLabel,
  ruleTitles,
  windowStart,
  type ReactionLogCount,
} from "./reaction-log-counts.js";

export const RULE_OUTCOMES_WINDOW_DAYS = 7;
/** Default (INFER): a failed share at or above this is degraded. */
export const RULE_FAILURE_DEGRADED_SHARE = 0.05;

/** The skip code a rule logs when applying it threw. */
export const FAILED_SKIP_CODE = "failed";

/** PURE: the reading, from the grouped log and the rules' titles. */
export function shapeRuleOutcomes(
  counts: readonly ReactionLogCount[],
  titles: ReadonlyMap<string, string>
): MetricValue {
  const breakdown: Record<string, number> = {
    applied: 0,
    proposed: 0,
    skipped: 0,
    failed: 0,
  };
  const perRule = new Map<string, { fired: number; failed: number }>();
  for (const c of counts) {
    if (c.outcome === "applied" || c.outcome === "proposed") {
      breakdown[c.outcome] += c.n;
    } else if (c.outcome === "skipped") {
      breakdown.skipped += c.n;
      const key = `skipped_${c.code || "unknown"}`;
      breakdown[key] = (breakdown[key] ?? 0) + c.n;
    } else {
      continue; // an outcome the log does not write: not a fired outcome
    }
    const failed = c.outcome === "skipped" && c.code === FAILED_SKIP_CODE;
    if (failed) breakdown.failed += c.n;
    const r = perRule.get(c.reactionId) ?? { fired: 0, failed: 0 };
    r.fired += c.n;
    if (failed) r.failed += c.n;
    perRule.set(c.reactionId, r);
  }
  const fired = breakdown.applied + breakdown.proposed + breakdown.skipped;
  if (fired === 0) {
    return {
      value: null,
      numerator: 0,
      denominator: 0,
      mark: "neutral",
      reason: `No rule fired in the last ${RULE_OUTCOMES_WINDOW_DAYS} days.`,
      breakdown,
    };
  }
  const failed = breakdown.failed;
  const share = failed / fired;
  const failing = [...perRule.entries()].filter(([, r]) => r.failed > 0);
  const sample: MetricSampleRef[] = failing
    .sort(
      ([ia, a], [ib, b]) =>
        b.failed - a.failed ||
        b.failed / b.fired - a.failed / a.fired ||
        (ia < ib ? -1 : 1)
    )
    .slice(0, MAX_SAMPLE)
    .map(([id, r]) => ({
      kind: "reaction" as const,
      id,
      label: ruleLabel(id, titles),
      note: `${r.failed} of ${r.fired} attempts failed`,
    }));
  const mark =
    failed === 0
      ? "ok"
      : share >= RULE_FAILURE_DEGRADED_SHARE
        ? "degraded"
        : "attention";
  const reason =
    failed === 0
      ? `None of the rules' ${fired} attempts in the last ${RULE_OUTCOMES_WINDOW_DAYS} days failed.`
      : `${failed} of the rules' ${fired} attempts in the last ${RULE_OUTCOMES_WINDOW_DAYS} days failed (${percent(share)}), in ${failing.length === 1 ? "1 rule" : `${failing.length} rules`}.`;
  return {
    value: share,
    numerator: failed,
    denominator: fired,
    mark,
    reason,
    breakdown,
    ...(sample.length > 0 ? { sample } : {}),
  };
}

export const ruleOutcomesMetric: MetricDefinition = {
  key: "reactions.rule_outcomes",
  section: "reactions",
  label: "Rule attempts that failed",
  unit: "rate",
  cadence: "live",
  windowDays: RULE_OUTCOMES_WINDOW_DAYS,
  subject: "event",
  async read(ctx) {
    const [counts, rules] = await Promise.all([
      readReactionLogCounts(
        windowStart(ctx.now, RULE_OUTCOMES_WINDOW_DAYS),
        ctx.now
      ),
      listReactions(),
    ]);
    return shapeRuleOutcomes(counts, ruleTitles(rules));
  },
};
