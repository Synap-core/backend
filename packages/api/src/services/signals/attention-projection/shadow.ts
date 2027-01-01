/**
 * THE needs-you tick, every 5 minutes while the pod setting
 * `needsYouProjection` is on. One person at a time:
 *
 *   1. READ what waits on them now, once (`readPersonRows`: the badge's own
 *      read), and the rows the table holds open.
 *   2. COMPARE the two BEFORE anything is repaired. What differs is what the
 *      events alone did not keep right: a row they missed, a row they left
 *      open, a row in the wrong fold. What moves with no event at all (an agent
 *      goes quiet, a notification is read) is counted apart (`no-event.ts`).
 *      A row whose event is still queued is late, not missed: counted apart.
 *   3. REPAIR the table with that same read.
 *
 * So a missed event is reported although it is repaired in the same tick.
 * The first walk over the people FILLS the table and compares nothing.
 *
 * Then it deletes rows settled over {@link SETTLED_KEPT_DAYS} days ago.
 *
 * BOUND: at most {@link PEOPLE_PER_TICK} people, and no new person once
 * {@link TICK_BUDGET_MS} is spent; the next tick goes on after the last one.
 * One person costs one needs-you read and one read of their open rows.
 *
 * The result is kept in `pod_settings.settings.needsYouShadow` (counts and
 * ids only) and logged as `needs_you.shadow_diff`. Nothing reads the table for
 * the person yet.
 *
 * SESSION-KIND-LENS-EXEMPT: reads the owners of sessions, never returns a session row.
 */
import { createLogger } from "@synap-core/core";
import {
  and,
  asc,
  db,
  drizzleSql,
  eq,
  focusSessions,
  inArray,
  isNull,
  lt,
  needsYouItems,
  users,
  type NeedsYouItemRow,
} from "@synap/database";
import { DAY_MS, MINUTE_MS } from "@synap-core/types/time";
import { NEEDS_YOU_PROJECTION_QUEUE } from "@synap/jobs/workers/needs-you-projection.js";
import {
  readPodSettingsKey,
  writePodSettingsKey,
} from "../../media-copy/backfill-media-copy.js";
import { diffReadRows } from "./diff.js";
import { PERSON_FAMILIES } from "./kinds.js";
import { movesWithNoEvent } from "./no-event.js";
import { readPersonRows } from "./person-projector.js";
import { NEEDS_YOU_PROJECTION_SETTING } from "./reactor.js";
import { applyAttentionDiff } from "./rows.js";

const logger = createLogger({ module: "needs-you-shadow" });

/** The pod setting that holds the last results. */
export const NEEDS_YOU_SHADOW_SETTING = "needsYouShadow";

export const PEOPLE_PER_TICK = 200;
export const TICK_BUDGET_MS = MINUTE_MS;
/** People with a difference, and session ids of each, kept in the result. */
const KEPT_PEOPLE = 10;
const KEPT_SESSIONS = 5;

/**
 * How long a settled row stays. It is a copy: the request, the session or the
 * notification keeps its own decision, whatever its age.
 */
export const SETTLED_KEPT_DAYS = 30;
/** Settled rows one tick deletes at most. */
export const CLEAN_PER_TICK = 500;

/** Delete the oldest settled rows past their time; returns how many. */
export async function cleanSettledRows(
  now: Date = new Date(),
  limit: number = CLEAN_PER_TICK
): Promise<number> {
  const old = lt(
    needsYouItems.settledAt,
    new Date(now.getTime() - SETTLED_KEPT_DAYS * DAY_MS)
  );
  const gone = await db
    .delete(needsYouItems)
    .where(
      and(
        // Read again on the row deleted: one reopened meanwhile stays.
        old,
        inArray(
          needsYouItems.attentionKey,
          db
            .select({ key: needsYouItems.attentionKey })
            .from(needsYouItems)
            .where(old)
            .orderBy(asc(needsYouItems.settledAt))
            .limit(limit)
        )
      )
    )
    .returning({ key: needsYouItems.attentionKey });
  return gone.length;
}

/** What the events alone had kept, against what waits now. */
export interface ShadowCounts {
  /** Rows waiting now, and rows the table held open. */
  live: number;
  table: number;
  /** Waits, and the table had no open row. */
  missing: number;
  /** Open in the table, and no longer waits. */
  extra: number;
  /** In both, in another fold: the badge would count it otherwise. */
  moved: number;
  /** Would be one of the three, but its event is still queued. */
  late: number;
  /** Would be one of the three, but it moves with no event (`no-event.ts`). */
  timed: number;
  /** In both, same fold, other words, place or priority. No difference. */
  changed: number;
}

export interface PersonShadow extends ShadowCounts {
  userId: string;
  /** The headline number: the badge's own, and the table's before repair. */
  badge: { live: number; table: number };
  byKind: Record<string, ShadowCounts>;
  /** Kinds whose read stopped at a ceiling: their `extra` is not counted. */
  capped: string[];
  /** Sessions of the differing rows (a row's id carries words: not kept). */
  sessionIds: string[];
}

export interface ShadowResult extends ShadowCounts {
  at: string;
  users: number;
  failedUsers: number;
  /** `missing + extra + moved`: the one number the screen shows. */
  differences: number;
  /** People whose badge the table would have got wrong. */
  wrongBadges: number;
  byKind: Record<string, ShadowCounts>;
  capped: string[];
  /** The people that differ, at most {@link KEPT_PEOPLE}. */
  differing: Array<
    Pick<PersonShadow, "userId" | "badge" | "sessionIds"> & {
      differences: number;
    }
  >;
}

const noCounts = (): ShadowCounts => ({
  live: 0,
  table: 0,
  missing: 0,
  extra: 0,
  moved: 0,
  late: 0,
  timed: 0,
  changed: 0,
});

const addCounts = (to: ShadowCounts, n: ShadowCounts) => {
  for (const key of Object.keys(noCounts()) as Array<keyof ShadowCounts>)
    to[key] += n[key];
};

const differencesOf = (n: ShadowCounts) => n.missing + n.extra + n.moved;

const FAMILY_OF_KIND = new Map<string, string>(
  Object.entries(PERSON_FAMILIES).map(([family, kind]) => [kind, family])
);

/** The queued job that would bring this row right, as `queuedTargets` names it. */
const targetOf = (
  userId: string,
  row: { kind: string; sessionId: string | null }
) => {
  const family = FAMILY_OF_KIND.get(row.kind);
  return family ? `${family}:${userId}` : `session:${row.sessionId}`;
};

/**
 * What the event jobs not yet run will recompute. Unreadable = none: a late
 * row then counts as missed, never the other way round.
 */
async function queuedTargets(): Promise<Set<string>> {
  try {
    const rows: unknown = await db.execute(drizzleSql`
      SELECT DISTINCT coalesce('session:' || (data->>'sessionId'),
                      (data->>'family') || ':' || (data->>'userId')) AS target
      FROM pgboss.job
      WHERE name = ${NEEDS_YOU_PROJECTION_QUEUE} AND state < 'active'
    `);
    const list = (
      Array.isArray(rows) ? rows : (rows as { rows: unknown[] }).rows
    ) as Array<{ target: string | null }>;
    return new Set(list.flatMap((r) => (r.target ? [r.target] : [])));
  } catch (err) {
    logger.warn({ err }, "needs-you event queue unreadable");
    return new Set();
  }
}

/** Of these rows, the ones the table already holds, settled. */
async function rowsKept(
  rows: ReadonlyArray<{ attentionKey: string }>
): Promise<Set<string>> {
  if (rows.length === 0) return new Set();
  const kept = await db
    .select({ key: needsYouItems.attentionKey })
    .from(needsYouItems)
    .where(
      inArray(
        needsYouItems.attentionKey,
        rows.map((r) => r.attentionKey)
      )
    );
  return new Set(kept.map((r) => r.key));
}

/** One person: read once, compare, then bring the table to what was read. */
export async function checkPerson(userId: string): Promise<PersonShadow> {
  const read = await readPersonRows(userId);
  const open = await db
    .select()
    .from(needsYouItems)
    .where(
      and(eq(needsYouItems.userId, userId), isNull(needsYouItems.settledAt))
    );
  const diff = diffReadRows(open, read.rows, read.capped);

  const before = new Map(open.map((r) => [r.attentionKey, r]));
  const out: PersonShadow = {
    ...noCounts(),
    userId,
    badge: {
      live: read.badge,
      table: open.filter((r) => r.needsYouClass === "needs_you").length,
    },
    byKind: {},
    capped: [...read.capped],
    sessionIds: [],
  };
  const arriving = new Set(diff.insert.map((r) => r.attentionKey));
  const leaving = new Set(diff.settle);
  const settledBefore = await rowsKept(
    diff.insert.filter((r) => r.kind === PERSON_FAMILIES.notification)
  );
  const sessions = new Set<string>();
  const found = diff.insert.length + diff.update.length + diff.settle.length;
  const queued = found > 0 ? await queuedTargets() : new Set<string>();
  const count = (
    key: keyof ShadowCounts,
    row: Pick<NeedsYouItemRow, "kind" | "sessionId" | "attentionKey">,
    folds?: readonly [string, string]
  ) => {
    const differs = key === "missing" || key === "extra" || key === "moved";
    const late = differs && queued.has(targetOf(userId, row));
    const timed =
      differs &&
      movesWithNoEvent(row, key, {
        folds,
        opposite: key === "missing" ? leaving : arriving,
        settledBefore: settledBefore.has(row.attentionKey),
      });
    const as = late ? "late" : timed ? "timed" : key;
    (out.byKind[row.kind] ??= noCounts())[as]++;
    out[as]++;
    if (as === key && differs && row.sessionId) sessions.add(row.sessionId);
  };
  // One row per key, as the table holds it.
  for (const row of new Map(read.rows.map((r) => [r.attentionKey, r])).values())
    count("live", row);
  for (const row of open) count("table", row);
  for (const row of diff.insert) count("missing", row);
  for (const key of diff.settle) count("extra", before.get(key)!);
  for (const row of diff.update) {
    const was = before.get(row.attentionKey)!;
    count(was.needsYouClass === row.needsYouClass ? "changed" : "moved", row, [
      was.needsYouClass,
      row.needsYouClass,
    ]);
  }
  out.sessionIds = [...sessions].slice(0, KEPT_SESSIONS);

  await applyAttentionDiff(diff, null);
  return out;
}

/** Everybody who may owe an answer, or holds an open row, in a fixed order. */
async function needsYouPeople(): Promise<string[]> {
  const [people, owners, holders] = await Promise.all([
    db.select({ id: users.id }).from(users).where(eq(users.userType, "human")),
    db.selectDistinct({ id: focusSessions.userId }).from(focusSessions),
    db
      .selectDistinct({ id: needsYouItems.userId })
      .from(needsYouItems)
      .where(isNull(needsYouItems.settledAt)),
  ]);
  return [
    ...new Set([...people, ...owners, ...holders].map((r) => r.id)),
  ].sort();
}

/** The people after `after`, within the tick's bound. */
async function walk(
  after: string | null
): Promise<{ result: ShadowResult; after: string | null }> {
  const started = Date.now();
  const all = await needsYouPeople();
  const rest = after ? all.filter((id) => id > after) : all;
  const result: ShadowResult = {
    ...noCounts(),
    at: new Date(started).toISOString(),
    users: 0,
    failedUsers: 0,
    differences: 0,
    wrongBadges: 0,
    byKind: {},
    capped: [],
    differing: [],
  };
  const capped = new Set<string>();
  // One at a time: a tick must not crowd out the pod's own requests.
  for (const userId of rest.slice(0, PEOPLE_PER_TICK)) {
    if (result.users > 0 && Date.now() - started > TICK_BUDGET_MS) break;
    result.users++;
    try {
      const person = await checkPerson(userId);
      addCounts(result, person);
      for (const [kind, n] of Object.entries(person.byKind))
        addCounts((result.byKind[kind] ??= noCounts()), n);
      for (const kind of person.capped) capped.add(kind);
      const { badge, sessionIds } = person;
      const differences = differencesOf(person);
      if (badge.live !== badge.table) result.wrongBadges++;
      if (differences === 0 && badge.live === badge.table) continue;
      if (result.differing.length < KEPT_PEOPLE)
        result.differing.push({ userId, differences, badge, sessionIds });
    } catch (err) {
      result.failedUsers++;
      logger.warn({ err, userId }, "needs-you tick failed for a person");
    }
  }
  result.capped = [...capped];
  result.differences = differencesOf(result);
  const last = rest[result.users - 1];
  return {
    result,
    after: last && result.users < rest.length ? last : null,
  };
}

export interface NeedsYouShadowState {
  /** null = the next ticks fill the table before they compare. */
  filledAt?: string | null;
  /** The person a walk stopped at; null = the next tick starts a new walk. */
  after?: string | null;
  /** People whose rows this fill could not read: the fill runs again. */
  fillFailed?: number;
  /** The last comparison, made before its repair. */
  compared?: ShadowResult;
  /** Every comparison since the fill: how long the events have been right. */
  history?: {
    comparisons: number;
    withDifferences: number;
    lastDifferenceAt: string | null;
  };
}

let running: Promise<NeedsYouShadowState | null> | null = null;

/** One tick. A call while one runs joins it. Off = nothing but the marker. */
export function runNeedsYouShadowTick(): Promise<NeedsYouShadowState | null> {
  running ??= tick().finally(() => {
    running = null;
  });
  return running;
}

async function tick(): Promise<NeedsYouShadowState | null> {
  const [on, stored] = await Promise.all([
    readPodSettingsKey(NEEDS_YOU_PROJECTION_SETTING),
    readPodSettingsKey(NEEDS_YOU_SHADOW_SETTING),
  ]);
  const state = (stored ?? {}) as NeedsYouShadowState;
  if (on !== true) {
    // Rows go stale while off: the next switch-on fills again.
    if (state.filledAt || state.after)
      await writePodSettingsKey(NEEDS_YOU_SHADOW_SETTING, {
        ...state,
        filledAt: null,
        after: null,
      });
    return null;
  }
  const { result, after } = await walk(state.after ?? null);
  const cleaned = await cleanSettledRows();
  if (cleaned > 0) logger.info({ cleaned }, "needs_you.settled_cleaned");
  let next: NeedsYouShadowState;
  if (state.filledAt) {
    const past = state.history;
    next = {
      filledAt: state.filledAt,
      after,
      compared: result,
      history: {
        comparisons: (past?.comparisons ?? 0) + 1,
        withDifferences:
          (past?.withDifferences ?? 0) + (result.differences > 0 ? 1 : 0),
        lastDifferenceAt:
          result.differences > 0 ? result.at : (past?.lastDifferenceAt ?? null),
      },
    };
    const { differing: _differing, ...counts } = result;
    logger.info(counts, "needs_you.shadow_diff");
  } else {
    const failed =
      (state.after ? (state.fillFailed ?? 0) : 0) + result.failedUsers;
    next = {
      filledAt: after === null && failed === 0 ? result.at : null,
      after,
      fillFailed: failed,
    };
    logger.info(
      { users: result.users, rows: result.live, failed, done: !after },
      "needs_you.filled"
    );
  }
  await writePodSettingsKey(NEEDS_YOU_SHADOW_SETTING, next);
  return next;
}
