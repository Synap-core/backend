/**
 * `reactions.ai_caps` — automations at or over their daily AI limit.
 *
 * Measures: automations whose AI dispatches in the last 24 hours reached
 * their daily cap (`maxAiDispatchesPerDay`, else the default the executor
 * enforces), read from the diagnose `run` class's own footprint
 * `automationDispatchFootprints` (`services/diagnose/automation-dispatch.ts`).
 * At the cap, the executor stops starting AI work for that automation.
 * Population: that read is floored by `userVisibleWhere` for a caller; the
 * metric reads it as the POD OWNER (`resolvePodOwnerUserId`): pod-wide
 * automations, every space the owner is a member of or owns, and pod-visible
 * spaces. A private space the owner is not in is not counted. Only an
 * automation that is switched on (`FIRING_STATUSES`, the warden's
 * vocabulary) counts: a paused or archived one that hit its cap has nothing
 * left to act on. Window: 24 hours, by the database's `now()` inside that
 * read, not `ctx.now`: the footprint takes no time argument, and giving it
 * one changes the diagnose `run` class's function, outside this section's
 * files (the tick reads at `now()`, so the two agree within its run).
 * No owner yet → value null.
 * Marks: none → ok; any → attention.
 */

import { resolvePodOwnerUserId } from "../../../capabilities/pod-owner.js";
import {
  automationDispatchFootprints,
  type AutomationDispatchFootprint,
} from "../../../diagnose/automation-dispatch.js";
import type { MetricDefinition, MetricValue } from "../types.js";
import { FIRING_STATUSES } from "../../../proposals/automation-health-predicate.js";
import { MAX_SAMPLE } from "./reaction-log-counts.js";

/** PURE: the reading, from the footprints (null = no pod owner to read as). */
export function shapeAiCaps(
  footprints:
    | readonly Pick<
        AutomationDispatchFootprint,
        | "automationId"
        | "name"
        | "status"
        | "aiDispatches24h"
        | "aiDispatchCapPerDay"
      >[]
    | null
): MetricValue {
  if (footprints === null) {
    return {
      value: null,
      mark: "neutral",
      reason:
        "The pod has no owner yet, so its automations' AI use is not read.",
    };
  }
  const reached = footprints.filter(
    (f) => f.aiDispatches24h >= f.aiDispatchCapPerDay
  );
  const isOn = (status: string) =>
    (FIRING_STATUSES as readonly string[]).includes(status);
  const atCap = reached
    .filter((f) => isOn(f.status))
    .sort(
      (a, b) =>
        b.aiDispatches24h / Math.max(b.aiDispatchCapPerDay, 1) -
          a.aiDispatches24h / Math.max(a.aiDispatchCapPerDay, 1) ||
        (a.automationId < b.automationId ? -1 : 1)
    );
  const n = atCap.length;
  return {
    value: n,
    mark: n > 0 ? "attention" : "ok",
    reason:
      n === 0
        ? "No automation reached its daily limit of AI work in the last 24 hours."
        : `${n} automation${n === 1 ? "" : "s"} reached ${n === 1 ? "its" : "their"} daily limit of AI work in the last 24 hours and stopped starting more.`,
    breakdown: {
      automationsRunIn7Days: footprints.length,
      atCapSwitchedOff: reached.length - n,
    },
    ...(n > 0
      ? {
          sample: atCap.slice(0, MAX_SAMPLE).map((f) => ({
            kind: "automation" as const,
            id: f.automationId,
            label: f.name,
            note: `${f.aiDispatches24h} AI starts in 24 hours, limit ${f.aiDispatchCapPerDay}`,
          })),
        }
      : {}),
  };
}

export const aiCapsMetric: MetricDefinition = {
  key: "reactions.ai_caps",
  section: "reactions",
  label: "Automations at their AI limit",
  unit: "count",
  cadence: "live",
  windowDays: 1,
  subject: "automation",
  async read() {
    const owner = await resolvePodOwnerUserId();
    return shapeAiCaps(
      owner ? await automationDispatchFootprints({ userId: owner }) : null
    );
  },
};
