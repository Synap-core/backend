/**
 * `reactions.dead_rules` — rules that are switched on and did nothing at all
 * in 30 days (no log row: not applied, not proposed, not even skipped).
 *
 * Population: every rule the reactor applies, POD-WIDE: built-in and
 * declared, from the one rules read `listReactions` (`@synap/jobs/utils/
 * reactions.ts`), whose `enabled` is the rule row's pause (`registerReaction
 * StateSource` → `reactionEnabledStates`, registered in every process role).
 * Not `listReactionRules`: that read is the person's list (a declared rule in
 * a space the reader cannot see is hidden, its log owner-floored), and a
 * pod-wide count must not depend on who reads it. Paused rules are left out,
 * and so are quiet rules (plumbing that hears moves it mostly has nothing to
 * do for, and logs nothing when it changes nothing: such a rule would always
 * read as dead).
 * Window: 30 days. Source: one grouped read of the reaction log
 * (`reaction-log-counts.ts`), anti-joined in memory against the rule list.
 * Limit, stated: a rule declared less than 30 days ago counts as soon as it
 * has not fired yet (the declaration carries no creation date).
 * Mark: neutral (shown, not judged: a quiet rule may simply have had nothing
 * to react to). No rule switched on → value null.
 */

import { listReactions } from "@synap/jobs/utils/reactions.js";
import type { MetricDefinition, MetricValue } from "../types.js";
import {
  MAX_SAMPLE,
  readReactionLogCounts,
  windowStart,
  type ReactionLogCount,
} from "./reaction-log-counts.js";

export const DEAD_RULES_WINDOW_DAYS = 30;

/** PURE: the reading, from the rules and the grouped log of the window. */
export function shapeDeadRules(
  rules: readonly {
    id: string;
    title: string;
    enabled: boolean;
    quiet?: boolean;
  }[],
  counts: readonly Pick<ReactionLogCount, "reactionId" | "n">[]
): MetricValue {
  const enabled = rules.filter((r) => r.enabled && !r.quiet);
  if (enabled.length === 0) {
    return {
      value: null,
      mark: "neutral",
      reason: "No rule is switched on.",
      breakdown: {
        enabledRules: 0,
        pausedRules: rules.filter((r) => !r.enabled).length,
      },
    };
  }
  const fired = new Set(counts.filter((c) => c.n > 0).map((c) => c.reactionId));
  const dead = enabled.filter((r) => !fired.has(r.id));
  return {
    value: dead.length,
    mark: "neutral",
    reason:
      dead.length === 0
        ? `Every rule that is switched on did something in the last ${DEAD_RULES_WINDOW_DAYS} days.`
        : `${dead.length} of the ${enabled.length} rules switched on did nothing in the last ${DEAD_RULES_WINDOW_DAYS} days.`,
    breakdown: {
      enabledRules: enabled.length,
      pausedRules: rules.filter((r) => !r.enabled).length,
    },
    ...(dead.length > 0
      ? {
          sample: dead.slice(0, MAX_SAMPLE).map((r) => ({
            kind: "reaction" as const,
            id: r.id,
            label: r.title,
            note: `Did nothing in the last ${DEAD_RULES_WINDOW_DAYS} days`,
          })),
        }
      : {}),
  };
}

export const deadRulesMetric: MetricDefinition = {
  key: "reactions.dead_rules",
  section: "reactions",
  label: "Rules that never fire",
  unit: "count",
  cadence: "daily",
  windowDays: DEAD_RULES_WINDOW_DAYS,
  subject: "event",
  async read(ctx) {
    const [rules, counts] = await Promise.all([
      listReactions(),
      readReactionLogCounts(
        windowStart(ctx.now, DEAD_RULES_WINDOW_DAYS),
        ctx.now
      ),
    ]);
    return shapeDeadRules(rules, counts);
  },
};
