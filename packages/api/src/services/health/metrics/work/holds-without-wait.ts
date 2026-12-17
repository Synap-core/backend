/**
 * work.holds_without_wait — paused things no Wait can resume (W-off-c).
 *
 * Measures: the live holds with an `until` (a pause that waits on a fact,
 *   a move, an answer, a date) that have NO waiting resume Wait
 *   (`holdsWithoutWaits`, @synap/database: the evaluator's own match). Value
 *   = the ones with no resume Wait at all (`unbound`): their bind was refused
 *   (the `hold_wait_invalid` log line), or the backfill has not bound them.
 *   Only hold-resume resumes those, so hold-resume's evaluation is switched
 *   off once this has read 0 for 7 days (founder decision F3). Counted apart
 *   (`ended`): a hold whose resume Wait ended while it stands (its 90-day
 *   safety lapse, a chain cap): terminal by decision, its owner was told.
 * Population: the whole pod (every current hold).
 * Window: now (windowDays 0). Cadence: daily (the read lists every current
 *   hold, as the boot backfill does).
 * Marks: unbound > 0 → attention; else ok.
 * Sample: the unbound held things that have a page (session, entity, goal).
 */

import {
  db,
  entities,
  focusSessions,
  holdsWithoutWaits,
  inArray,
  projectTracks,
  type CurrentHold,
} from "@synap/database";
import type {
  MetricContext,
  MetricDefinition,
  MetricSampleRef,
  MetricValue,
} from "../types.js";

const SAMPLE_MAX = 10;

/** What a held thing's page is, or null when it has none. */
function sampleKindOf(h: CurrentHold): MetricSampleRef["kind"] | null {
  switch (h.subjectType) {
    case "focus_session":
      return "session";
    case "entity":
      return "entity";
    case "track":
      return "track";
    default:
      return null;
  }
}

/** The `until` in words for the sample's note. */
function waitsOnOf(h: CurrentHold): string {
  const until = h.hold.until;
  if (!until) return "nothing";
  return "date" in until ? `the date ${until.date}` : until.moves;
}

/** PURE: the reading of the counts and the named sample. */
export function shapeHoldsWithoutWait(input: {
  withUntil: number;
  unbound: readonly CurrentHold[];
  ended: number;
  /** `<subjectType>:<id>` → the thing's name. */
  names?: ReadonlyMap<string, string>;
}): MetricValue {
  const { withUntil, unbound, ended } = input;
  const names = input.names ?? new Map<string, string>();
  const sample = unbound
    .flatMap((h): MetricSampleRef[] => {
      const kind = sampleKindOf(h);
      if (!kind) return [];
      const label =
        names.get(`${h.subjectType}:${h.subjectId}`) ?? `A paused ${kind}`;
      return [
        {
          kind,
          id: h.subjectId,
          label,
          note: `paused until ${waitsOnOf(h)}, with no Wait to resume it`,
        },
      ];
    })
    .slice(0, SAMPLE_MAX);
  const base = {
    value: unbound.length,
    breakdown: { withUntil, unbound: unbound.length, ended },
    ...(sample.length > 0 ? { sample } : {}),
  };
  if (unbound.length > 0) {
    return {
      ...base,
      mark: "attention",
      reason:
        `${unbound.length} of ${withUntil} paused things have no Wait to resume them: ` +
        `only the older resume worker does, so it cannot be switched off yet.`,
    };
  }
  return {
    ...base,
    mark: "ok",
    reason:
      withUntil === 0
        ? "Nothing is paused until something happens."
        : `Each of the ${withUntil} paused things has a Wait to resume it.`,
  };
}

/** The names of the sampled things, one read per kind. */
async function namesOf(
  holds: readonly CurrentHold[]
): Promise<Map<string, string>> {
  const ids = (type: string) =>
    holds
      .filter((h) => h.subjectType === type)
      .slice(0, SAMPLE_MAX)
      .map((h) => h.subjectId);
  const [sessions, things, goals] = await Promise.all([
    ids("focus_session").length
      ? db
          .select({ id: focusSessions.id, name: focusSessions.title })
          .from(focusSessions)
          .where(inArray(focusSessions.id, ids("focus_session")))
      : Promise.resolve([]),
    ids("entity").length
      ? db
          .select({ id: entities.id, name: entities.title })
          .from(entities)
          .where(inArray(entities.id, ids("entity")))
      : Promise.resolve([]),
    ids("track").length
      ? db
          .select({ id: projectTracks.id, name: projectTracks.name })
          .from(projectTracks)
          .where(inArray(projectTracks.id, ids("track")))
      : Promise.resolve([]),
  ]);
  const names = new Map<string, string>();
  for (const [type, rows] of [
    ["focus_session", sessions],
    ["entity", things],
    ["track", goals],
  ] as const) {
    for (const r of rows as Array<{ id: string; name: string | null }>) {
      if (r.name) names.set(`${type}:${r.id}`, r.name);
    }
  }
  return names;
}

export async function readHoldsWithoutWait(
  ctx: MetricContext
): Promise<MetricValue> {
  const found = await holdsWithoutWaits(db, ctx.now);
  return shapeHoldsWithoutWait({
    withUntil: found.withUntil,
    unbound: found.unbound,
    ended: found.ended.length,
    names: await namesOf(found.unbound),
  });
}

export const holdsWithoutWaitMetric: MetricDefinition = {
  key: "work.holds_without_wait",
  section: "work",
  label: "Paused things with no Wait",
  unit: "count",
  cadence: "daily",
  windowDays: 0,
  // Reads the pauses' holds (transitions) and their Waits.
  subject: "session",
  read: readHoldsWithoutWait,
};
