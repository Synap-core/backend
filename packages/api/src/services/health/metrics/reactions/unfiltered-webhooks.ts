/**
 * `reactions.unfiltered_webhooks` — webhook automations with no event filter
 * (pollers-vs-push plan b14ac588, decision D8: warn, never refuse).
 *
 * Measures: automations switched on (`FIRING_STATUSES`) on a `webhook`
 * trigger whose `triggerConfig` lists no `webhookEvents`
 * (`readWebhookFilter`, the one reader the doors and the trigger matcher
 * share). Every delivery of such an automation's source starts a run, its
 * no-ops included (a GitHub org hook sends `check_run`, `status`, `push`…).
 * Population: every automation, POD-WIDE, at most {@link SCAN_LIMIT} webhook
 * automations read. Window: none (a reading of now).
 * Marks: none → ok; any → attention.
 */

import { and, automations, db, eq, inArray, asc } from "@synap/database";
import { readWebhookFilter } from "@synap-core/types/automations";
import { FIRING_STATUSES } from "../../../proposals/automation-health-predicate.js";
import type { MetricDefinition, MetricValue } from "../types.js";
import { MAX_SAMPLE } from "./reaction-log-counts.js";

/** The most webhook automations one reading reads. */
export const SCAN_LIMIT = 1000;

interface WebhookAutomationRow {
  id: string;
  name: string;
  triggerConfig: unknown;
}

/** PURE: the reading, from the switched-on webhook automations. */
export function shapeUnfilteredWebhooks(
  rows: readonly WebhookAutomationRow[]
): MetricValue {
  const unfiltered = rows.filter((r) => {
    const read = readWebhookFilter(r.triggerConfig);
    return read.ok && read.filter === null;
  });
  const n = unfiltered.length;
  return {
    value: n,
    mark: n > 0 ? "attention" : "ok",
    reason:
      n === 0
        ? "Every webhook automation names the events it acts on."
        : `${n} webhook automation${n === 1 ? " lists" : "s list"} no events: every delivery of ${n === 1 ? "its" : "their"} source starts a run, even one ${n === 1 ? "it ignores" : "they ignore"}.`,
    ...(n > 0
      ? {
          sample: unfiltered.slice(0, MAX_SAMPLE).map((r) => ({
            kind: "automation" as const,
            id: r.id,
            label: r.name,
            note: "No triggerConfig.webhookEvents: every delivery starts a run",
          })),
        }
      : {}),
  };
}

export const unfilteredWebhooksMetric: MetricDefinition = {
  key: "reactions.unfiltered_webhooks",
  section: "reactions",
  label: "Webhook automations with no event filter",
  unit: "count",
  cadence: "daily",
  windowDays: 0,
  subject: "automation",
  async read() {
    const rows = await db
      .select({
        id: automations.id,
        name: automations.name,
        triggerConfig: automations.triggerConfig,
      })
      .from(automations)
      .where(
        and(
          eq(automations.triggerType, "webhook"),
          inArray(automations.status, [...FIRING_STATUSES])
        )
      )
      .orderBy(asc(automations.createdAt))
      .limit(SCAN_LIMIT);
    return shapeUnfilteredWebhooks(rows);
  },
};
