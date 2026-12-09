/**
 * `reactions.never_ran` — automations switched on that have never run.
 *
 * Measures: the automation-health warden's ONE rule, as `schema_hygiene`
 * counts it: an `active` automation on a trigger something else produces
 * (event, cron, webhook; `manual` is a button, not a defect), older than the
 * 14-day grace, with no row at all in the `automation_runs` ledger
 * (`detectZeroRunAutomations` over `loadRunCounts`). Wrapped through the
 * warden's own pod-wide read `findZeroRunAutomations`
 * (`services/proposals/automation-health.ts`), never a second detector.
 * Population: every automation, POD-WIDE (`schema_hygiene` applies the
 * caller's floor to the same rule). Limit, stated: the warden reads at most
 * 1000 candidate automations per scan. Window: none (a reading of now).
 * Marks: none → neutral; any → attention (its trigger may have no producer).
 */

import { findZeroRunAutomations } from "../../../proposals/automation-health.js";
import type { ZeroRunFinding } from "../../../proposals/automation-health-predicate.js";
import type { MetricDefinition, MetricValue } from "../types.js";
import { MAX_SAMPLE } from "./reaction-log-counts.js";

/** PURE: the reading, from the warden's findings (oldest first). */
export function shapeNeverRan(
  findings: readonly Pick<ZeroRunFinding, "automationId" | "name" | "ageDays">[]
): MetricValue {
  const n = findings.length;
  return {
    value: n,
    mark: n > 0 ? "attention" : "neutral",
    reason:
      n === 0
        ? "Every automation that is switched on has run at least once."
        : `${n} automation${n === 1 ? " is" : "s are"} switched on and never ran: what should set ${n === 1 ? "it" : "them"} off may never happen.`,
    ...(n > 0
      ? {
          sample: findings.slice(0, MAX_SAMPLE).map((f) => ({
            kind: "automation" as const,
            id: f.automationId,
            label: f.name,
            note: `Switched on ${f.ageDays} days ago and never ran`,
          })),
        }
      : {}),
  };
}

export const neverRanMetric: MetricDefinition = {
  key: "reactions.never_ran",
  section: "reactions",
  label: "Automations that never ran",
  unit: "count",
  cadence: "daily",
  windowDays: 0,
  subject: "automation",
  async read(ctx) {
    return shapeNeverRan(await findZeroRunAutomations(ctx.now));
  },
};
