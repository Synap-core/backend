/**
 * `reactions.chain_depth` — how often a chain of rules was stopped for going
 * too deep.
 *
 * Measures: the outcomes skipped with code `chain_depth` in the window (a
 * rule's move would have set off a chain deeper than `MAX_REACTION_DEPTH`,
 * `@synap/jobs/utils/reactions.ts`), beside the deepest chain logged
 * (`data.depth`, any outcome). Population: every rule's log rows, pod-wide.
 * Window: 7 days. Source: the reaction log (`reaction-log-counts.ts`, the
 * same grouped read as `rule_outcomes`).
 * Marks: no such stop → ok; any → attention (rules that set each other off
 * in a loop). Nothing fired → value null.
 */

import {
  MAX_REACTION_DEPTH,
  listReactions,
} from "@synap/jobs/utils/reactions.js";
import type { MetricDefinition, MetricValue } from "../types.js";
import {
  MAX_SAMPLE,
  readReactionLogCounts,
  ruleLabel,
  ruleTitles,
  windowStart,
  type ReactionLogCount,
} from "./reaction-log-counts.js";

export const CHAIN_DEPTH_WINDOW_DAYS = 7;

/** The skip code a rule logs when its chain would go too deep. */
export const CHAIN_DEPTH_SKIP_CODE = "chain_depth";

/** PURE: the reading, from the grouped log and the rules' titles. */
export function shapeChainDepth(
  counts: readonly ReactionLogCount[],
  titles: ReadonlyMap<string, string>
): MetricValue {
  let fired = 0;
  let stops = 0;
  let maxDepth = 0;
  const perRule = new Map<string, number>();
  for (const c of counts) {
    if (!["applied", "proposed", "skipped"].includes(c.outcome)) continue;
    fired += c.n;
    if (c.maxDepth !== null && c.maxDepth > maxDepth) maxDepth = c.maxDepth;
    if (c.outcome === "skipped" && c.code === CHAIN_DEPTH_SKIP_CODE) {
      stops += c.n;
      perRule.set(c.reactionId, (perRule.get(c.reactionId) ?? 0) + c.n);
    }
  }
  const breakdown = {
    chainDepthSkips: stops,
    maxDepth,
    maxAllowedDepth: MAX_REACTION_DEPTH,
  };
  if (fired === 0) {
    return {
      value: null,
      mark: "neutral",
      reason: `No rule fired in the last ${CHAIN_DEPTH_WINDOW_DAYS} days.`,
      breakdown,
    };
  }
  const sample = [...perRule.entries()]
    .sort(([ia, a], [ib, b]) => b - a || (ia < ib ? -1 : 1))
    .slice(0, MAX_SAMPLE)
    .map(([id, n]) => ({
      kind: "reaction" as const,
      id,
      label: ruleLabel(id, titles),
      note: `Stopped ${n} time${n === 1 ? "" : "s"} for going ${MAX_REACTION_DEPTH} changes deep`,
    }));
  return {
    value: stops,
    mark: stops > 0 ? "attention" : "ok",
    reason:
      stops === 0
        ? `No chain of rules went too deep in the last ${CHAIN_DEPTH_WINDOW_DAYS} days.`
        : `Rules setting each other off were stopped ${stops} time${stops === 1 ? "" : "s"} in the last ${CHAIN_DEPTH_WINDOW_DAYS} days for going more than ${MAX_REACTION_DEPTH} changes deep.`,
    breakdown,
    ...(sample.length > 0 ? { sample } : {}),
  };
}

export const chainDepthMetric: MetricDefinition = {
  key: "reactions.chain_depth",
  section: "reactions",
  label: "Rule chains stopped for going too deep",
  unit: "count",
  cadence: "live",
  windowDays: CHAIN_DEPTH_WINDOW_DAYS,
  subject: "event",
  async read(ctx) {
    const [counts, rules] = await Promise.all([
      readReactionLogCounts(
        windowStart(ctx.now, CHAIN_DEPTH_WINDOW_DAYS),
        ctx.now
      ),
      listReactions(),
    ]);
    return shapeChainDepth(counts, ruleTitles(rules));
  },
};
