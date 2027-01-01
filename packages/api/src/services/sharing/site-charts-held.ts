/**
 * A CHART PUBLISHED INTO A SITE IS THE CHART THAT WAS REVIEWED.
 *
 * A request to publish charts into a site (`share/create`,
 * `op: "publish_charts"`) keeps, for each chart, what the reviewer reads (its
 * title, the kind it reads, its settings, live or a fixed copy) and one value
 * for all that goes public of it. Approval skips and names a chart whose value
 * moved (`applyChartsPublish`): the others still go.
 *
 * Numbers the pod reads are not in it: a fixed copy takes those of the approval,
 * a live chart those of each visit. Numbers the chart holds itself are.
 *
 * A chart is always of the site's own space, where the request is read, so its
 * title and settings may be in it (a record's may not: `site-records-held.ts`).
 */

import { createHash } from "node:crypto";
import { stableStringify } from "../../utils/stable-stringify.js";
import type { ChartMemberPlan, ChartPublishItem } from "./site-charts.js";

/** One chart as a request asked for it. */
export interface HeldChart extends ChartPublishItem {
  title: string | null;
  /** The kind it reads, `*` for every record, null when it holds its numbers. */
  reads: string | null;
  settings: string[];
  fingerprint: string;
}

export const CHART_CHANGED =
  "it changed since it was asked to be published (its title, what it reads, its settings or the numbers it holds). Ask to publish it again as it is now.";

const SETTING_MAX_CHARS = 200;

export function chartFingerprint(m: ChartMemberPlan): string {
  return createHash("sha256")
    .update(
      stableStringify({
        chart: m.cellInstanceId,
        space: m.workspaceId,
        slug: m.slug,
        mode: m.mode,
        cellKey: m.cellKey,
        title: m.title,
        props: m.props,
        data: m.data ?? null,
        // A date the pod gave for want of one is of now, never the chart's.
        capturedAt: m.dated ? m.capturedAt : null,
      })
    )
    .digest("hex");
}

/** What a request says of each chart it asks to publish. */
export function chartsAsAsked(
  members: readonly ChartMemberPlan[]
): HeldChart[] {
  return members.map((m) => {
    const kind = m.props.profileSlug;
    return {
      cellInstanceId: m.cellInstanceId,
      mode: m.mode,
      slug: m.slug,
      title: m.title,
      reads:
        m.mode === "live" || m.freeze
          ? typeof kind === "string" && kind
            ? kind
            : "*"
          : null,
      settings: Object.entries(m.props)
        .sort(([a], [b]) => (a < b ? -1 : 1))
        .map(([key, value]) => {
          const said =
            typeof value === "string" ? value : JSON.stringify(value);
          return `${key}: ${said.length > SETTING_MAX_CHARS ? `${said.slice(0, SETTING_MAX_CHARS)}…` : said}`;
        }),
      fingerprint: chartFingerprint(m),
    };
  });
}

/** Each stored chart's value by its id; null when one does not say it. */
export function readHeldCharts(
  charts: readonly unknown[]
): Map<string, string> | null {
  const held = new Map<string, string>();
  for (const c of charts as Array<Partial<HeldChart>>) {
    if (!c.cellInstanceId || typeof c.fingerprint !== "string") return null;
    held.set(c.cellInstanceId, c.fingerprint);
  }
  return held;
}
