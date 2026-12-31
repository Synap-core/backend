/**
 * work.link_use — how much the work graph is used.
 *
 * Measures: the `links` created in the window, per type
 *   (`database/src/schema/links.ts`): `blocked_by` (a wait), a decision arm
 *   (a `blocked_by` carrying `metadata.option`, counted apart from the
 *   plain waits, `types/src/connections/dependency.ts`), `serves` (work or
 *   a goal for a goal; a sub-project's link to its parent project counts as
 *   another link), `spawned_from`, and every other link type together
 *   (`otherLinks`); plus
 *   the entity `relations` created in the window. Value = the total.
 * Population: the whole pod (both tables, every workspace).
 * Window: 7 days on `created_at`. Cadence: daily (neither table has a
 *   `created_at` index; one grouped read per table).
 * Mark: neutral.
 */

import { db, drizzleSql, links, relations } from "@synap/database";
import { rowsOf } from "../../../../utils/execute-rows.js";
import type { MetricContext, MetricDefinition, MetricValue } from "../types.js";
import { windowOf } from "./population.js";

const WINDOW_DAYS = 7;

export interface LinkUseCounts {
  blockedBy: number;
  decisionArms: number;
  serves: number;
  spawnedFrom: number;
  otherLinks: number;
  relations: number;
}

/** PURE: the reading of the counts. */
export function shapeLinkUse(c: LinkUseCounts): MetricValue {
  const total =
    c.blockedBy +
    c.decisionArms +
    c.serves +
    c.spawnedFrom +
    c.otherLinks +
    c.relations;
  const parts = [
    [c.blockedBy, "waits"],
    [c.decisionArms, "decision options"],
    [c.serves, "goal links"],
    [c.spawnedFrom, "child sessions"],
    [c.relations, "links between records"],
    [c.otherLinks, "other links"],
  ]
    .filter(([n]) => (n as number) > 0)
    .map(([n, what]) => `${n} ${what}`);
  return {
    value: total,
    mark: "neutral",
    reason:
      total === 0
        ? `Nothing was linked in the last ${WINDOW_DAYS} days.`
        : `${total} links were made in the last ${WINDOW_DAYS} days: ${parts.join(", ")}.`,
    breakdown: { ...c },
  };
}

export async function readLinkUse(ctx: MetricContext): Promise<MetricValue> {
  const { since, until } = windowOf(ctx.now, WINDOW_DAYS);
  const isArm = drizzleSql`(${links.linkType} = 'blocked_by' and ${links.metadata} ->> 'option' is not null)`;
  const [linkRows, relationRows] = await Promise.all([
    db.execute(drizzleSql`
      select
        count(*) filter (where ${links.linkType} = 'blocked_by' and not ${isArm})::int as "blockedBy",
        count(*) filter (where ${isArm})::int as "decisionArms",
        count(*) filter (where ${links.linkType} = 'serves' and ${links.toType} <> 'project')::int as "serves",
        count(*) filter (where ${links.linkType} = 'spawned_from')::int as "spawnedFrom",
        count(*) filter (where ${links.linkType} not in ('blocked_by', 'serves', 'spawned_from') or (${links.linkType} = 'serves' and ${links.toType} = 'project'))::int as "otherLinks"
      from ${links}
      where ${links.createdAt} >= ${since}::timestamptz and ${links.createdAt} < ${until}::timestamptz`),
    db.execute(drizzleSql`
      select count(*)::int as "relations"
      from ${relations}
      where ${relations.createdAt} >= ${since}::timestamptz and ${relations.createdAt} < ${until}::timestamptz
        and state = 'active' and replaced_by_link_id is null`),
  ]);
  const l = rowsOf<Omit<LinkUseCounts, "relations">>(linkRows)[0];
  const r = rowsOf<{ relations: number }>(relationRows)[0];
  if (!l || !r) throw new Error("link_use: a count read returned no row");
  return shapeLinkUse({
    blockedBy: Number(l.blockedBy),
    decisionArms: Number(l.decisionArms),
    serves: Number(l.serves),
    spawnedFrom: Number(l.spawnedFrom),
    otherLinks: Number(l.otherLinks),
    relations: Number(r.relations),
  });
}

export const linkUseMetric: MetricDefinition = {
  key: "work.link_use",
  section: "work",
  label: "Links made",
  unit: "count",
  cadence: "daily",
  windowDays: WINDOW_DAYS,
  // Reads `links` and `relations`; `link` is the grant subject of the first.
  subject: "link",
  read: readLinkUse,
};
