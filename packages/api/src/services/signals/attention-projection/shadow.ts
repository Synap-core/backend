/**
 * THE needs-you shadow (lane C, slice C3), run every 5 minutes while the pod
 * setting `needsYouProjection` is on:
 *
 *   1. BACKFILL, once per switch-on: every session that may hold a row is
 *      projected, per user. Idempotent; runs again after the setting goes off
 *      and on, or when `needsYouShadow.backfilledAt` is cleared. A failed
 *      session leaves it unstamped, so the next tick retries.
 *   2. SWEEP, on every later tick: rows that move without a fact (a runner's
 *      liveness, the nobody-running window, the 7-day review-later fold).
 *      BOUND: at most {@link SWEEP_OPEN_LIMIT} sessions with an open row, the
 *      longest unprojected first (a bigger pod rolls through over several
 *      ticks), plus at most
 *      {@link SWEEP_RECENT_LIMIT} unfinished sessions updated in the last
 *      {@link SWEEP_RECENT_DAYS} days or heard from a runner in the last day.
 *   3. PEOPLE, every tick: each person's own kinds (`person-projector.ts`),
 *      for at most {@link PEOPLE_LIMIT} of them.
 *   4. COMPARE, per user: today's read (`signals.needsYou`, the router itself)
 *      against the open rows, for every kind the projector covers.
 *      Logged as `needs_you.shadow_diff`, kept in
 *      `pod_settings.settings.needsYouShadow`.
 *
 * Nothing reads the table for the person yet.
 *
 * SESSION-KIND-LENS-EXEMPT: reads session ids and owners to project, never returns a session row; every kind may owe, so no lens applies.
 */
import { createLogger } from "@synap-core/core";
import {
  and,
  asc,
  db,
  desc,
  drizzleSql,
  eq,
  focusSessions,
  gt,
  inArray,
  isNull,
  needsYouItems,
  sessionRunners,
  users,
} from "@synap/database";
import { distinctKeyOf } from "@synap-core/types/needs-you";
import { isUuid } from "@synap-core/types/property-render";
import { DAY_MS } from "@synap-core/types/time";
import { resolveScope } from "../../../utils/scope-filter.js";
import {
  readPodSettingsKey,
  writePodSettingsKey,
} from "../../media-copy/backfill-media-copy.js";
import {
  SESSION_STATUSES,
  isTerminalSessionStatus,
} from "../../focus-sessions/session-statuses.js";
import { NEEDS_YOU_FOLD_KEYS } from "../needs-you-page.js";
import { listNeedsYouOwed } from "../needs-you-owed.js";
import type { Signal } from "../needs-you-union.js";
import { storedId } from "./diff.js";
import {
  PERSON_FAMILIES,
  PERSON_KINDS,
  personContext,
  projectPerson,
  signalIdOfPersonKey,
  type PersonFamily,
} from "./person-projector.js";
import { projectSession, SESSION_KINDS } from "./project-subject.js";
import { NEEDS_YOU_PROJECTION_SETTING } from "./reactor.js";

const logger = createLogger({ module: "needs-you-shadow" });

/** The pod setting that holds the last results. */
export const NEEDS_YOU_SHADOW_SETTING = "needsYouShadow";

export const SWEEP_OPEN_LIMIT = 500;
export const SWEEP_RECENT_LIMIT = 300;
/** One day past the 7-day review-later fold. */
export const SWEEP_RECENT_DAYS = 8;
const RUNNER_HEARD_DAYS = 1;
/** People whose own kinds one tick recomputes. */
export const PEOPLE_LIMIT = 200;
const PROJECTED_KINDS = [...SESSION_KINDS, ...PERSON_KINDS];
/** Users and sample session ids kept in the stored result. */
const KEPT_USERS = 50;
const KEPT_SAMPLES = 10;
/** The most one `needsYou` fold page holds (the procedure's own maximum). */
const PAGE = 200;

const UNFINISHED = SESSION_STATUSES.filter((s) => !isTerminalSessionStatus(s));

export interface ProjectionRun {
  at: string;
  sessions: number;
  failed: number;
}

async function projectAll(ids: Iterable<string>): Promise<ProjectionRun> {
  const run = { at: new Date().toISOString(), sessions: 0, failed: 0 };
  // One at a time: a backfill must not crowd out the pod's own requests.
  for (const id of new Set(ids)) {
    run.sessions++;
    try {
      await projectSession(id, null);
    } catch (err) {
      run.failed++;
      logger.warn({ err, sessionId: id }, "needs-you projection failed");
    }
  }
  return run;
}

async function sessionOwners(): Promise<string[]> {
  const rows = await db
    .selectDistinct({ userId: focusSessions.userId })
    .from(focusSessions);
  return rows.map((r) => r.userId);
}

/** Who may owe anything: the pod's people, and every session owner. */
async function needsYouUsers(): Promise<string[]> {
  const [people, owners] = await Promise.all([
    db.select({ id: users.id }).from(users).where(eq(users.userType, "human")),
    sessionOwners(),
  ]);
  return [...new Set([...people.map((r) => r.id), ...owners])];
}

/** Every person's own kinds. A failed one is counted, the rest still run. */
export async function projectPeople(): Promise<
  ProjectionRun & { users: number; truncated: boolean }
> {
  const all = await needsYouUsers();
  const run = { at: new Date().toISOString(), sessions: 0, failed: 0 };
  for (const userId of all.slice(0, PEOPLE_LIMIT)) {
    for (const family of Object.keys(PERSON_FAMILIES) as PersonFamily[]) {
      try {
        await projectPerson(userId, family, null);
      } catch (err) {
        run.failed++;
        logger.warn({ err, userId, family }, "needs-you projection failed");
      }
    }
  }
  return {
    ...run,
    users: Math.min(all.length, PEOPLE_LIMIT),
    truncated: all.length > PEOPLE_LIMIT,
  };
}

/** The sessions that have an open row of a projected kind. */
async function sessionsWithOpenRows(userId?: string): Promise<string[]> {
  const rows = await db
    .selectDistinct({ sessionId: needsYouItems.sessionId })
    .from(needsYouItems)
    .where(
      and(
        isNull(needsYouItems.settledAt),
        inArray(needsYouItems.kind, [...SESSION_KINDS]),
        ...(userId ? [eq(needsYouItems.userId, userId)] : [])
      )
    );
  return rows.flatMap((r) => (r.sessionId ? [r.sessionId] : []));
}

/**
 * One user's sessions that may hold a row: the unfinished ones, the ones that
 * owe an ask whatever their status (an owed slot outlives its session), and
 * the ones with an open row.
 */
async function backfillSessions(userId: string): Promise<string[]> {
  const [unfinished, owed, open] = await Promise.all([
    db
      .select({ id: focusSessions.id })
      .from(focusSessions)
      .where(
        and(
          eq(focusSessions.userId, userId),
          inArray(focusSessions.status, [...UNFINISHED])
        )
      ),
    listNeedsYouOwed({
      userId,
      scope: resolveScope({}, { workspaceId: [] }),
      limit: Number.MAX_SAFE_INTEGER,
    }),
    sessionsWithOpenRows(userId),
  ]);
  return [
    ...unfinished.map((r) => r.id),
    ...owed.map((s) => s.sessionId),
    ...open,
  ];
}

export async function backfillNeedsYouItems(): Promise<
  ProjectionRun & { users: number }
> {
  const users = await sessionOwners();
  const ids: string[] = [];
  for (const userId of users) ids.push(...(await backfillSessions(userId)));
  return { ...(await projectAll(ids)), users: users.length };
}

/** The open-row sessions longest unprojected, one past the cap. */
async function stalestOpenSessions(limit: number): Promise<string[]> {
  const rows = await db
    .select({ sessionId: needsYouItems.sessionId })
    .from(needsYouItems)
    .where(
      and(
        isNull(needsYouItems.settledAt),
        inArray(needsYouItems.kind, [...SESSION_KINDS])
      )
    )
    .groupBy(needsYouItems.sessionId)
    .orderBy(asc(drizzleSql`min(${needsYouItems.projectedAt})`))
    .limit(limit + 1);
  return rows.flatMap((r) => (r.sessionId ? [r.sessionId] : []));
}

export async function sweepNeedsYouItems(
  now: Date = new Date(),
  openLimit: number = SWEEP_OPEN_LIMIT
): Promise<ProjectionRun & { truncated: boolean; openCapped: boolean }> {
  const since = (days: number) => new Date(now.getTime() - days * DAY_MS);
  const [open, recent, heard] = await Promise.all([
    stalestOpenSessions(openLimit),
    db
      .select({ id: focusSessions.id })
      .from(focusSessions)
      .where(
        and(
          inArray(focusSessions.status, [...UNFINISHED]),
          gt(focusSessions.updatedAt, since(SWEEP_RECENT_DAYS))
        )
      )
      .orderBy(desc(focusSessions.updatedAt))
      .limit(SWEEP_RECENT_LIMIT + 1),
    db
      .selectDistinct({ id: sessionRunners.sessionId })
      .from(sessionRunners)
      .where(gt(sessionRunners.lastSeenAt, since(RUNNER_HEARD_DAYS)))
      .limit(SWEEP_RECENT_LIMIT + 1),
  ]);
  const moved = [
    ...new Set([...heard, ...recent].flatMap((r) => (r.id ? [r.id] : []))),
  ];
  const openCapped = open.length > openLimit;
  if (openCapped)
    logger.info({ cap: openLimit }, "needs_you.sweep_open_capped");
  const taken = open.slice(0, openLimit);
  const run = await projectAll([
    ...taken,
    ...moved.slice(0, SWEEP_RECENT_LIMIT),
  ]);
  // An unchanged (or failed) session writes nothing: stamp the ones taken, or
  // the same ones would be the stalest at every tick.
  if (taken.length > 0) {
    await db
      .update(needsYouItems)
      .set({ projectedAt: new Date() })
      .where(
        and(
          inArray(needsYouItems.sessionId, taken),
          isNull(needsYouItems.settledAt)
        )
      );
  }
  return { ...run, truncated: moved.length > SWEEP_RECENT_LIMIT, openCapped };
}

/**
 * Today's needs-you rows of the projected kinds, through the router's own
 * read, as the person themself at the full floor.
 */
async function liveSignals(
  userId: string
): Promise<{ signals: Signal[]; truncated: boolean }> {
  // Lazy: a service does not put a router in its import graph.
  const { signalsRouter } = await import("../../../routers/signals.js");
  const caller = signalsRouter.createCaller(
    (await personContext(userId)) as Parameters<
      typeof signalsRouter.createCaller
    >[0]
  );
  const first = await caller.needsYou({ limit: PAGE });
  let signals = Object.values(first.rows).flat();
  if (first.truncated) {
    signals = [];
    for (const fold of NEEDS_YOU_FOLD_KEYS) {
      let offset: number | undefined = 0;
      while (offset !== undefined) {
        const page: Awaited<ReturnType<typeof caller.needsYou>> =
          await caller.needsYou({ fold, offset, limit: PAGE });
        signals.push(...page.rows[fold]);
        offset = page.paging?.nextOffset;
      }
    }
  }
  const kinds: ReadonlySet<string> = new Set(PROJECTED_KINDS);
  return {
    signals: signals.filter((s) => kinds.has(s.kind)),
    // A capped half stays capped however it is paged.
    truncated: first.count.truncated,
  };
}

export interface ShadowCounts {
  liveRows: number;
  tableRows: number;
  /** Ids in today's read with no open row, and the reverse. */
  onlyLive: number;
  onlyTable: number;
  /** The same over distinct keys (`distinctKeyOf`): items, not rows. */
  liveDistinct: number;
  tableDistinct: number;
  distinctOnlyLive: number;
  distinctOnlyTable: number;
}

export interface KindShadow {
  liveRows: number;
  tableRows: number;
  onlyLive: number;
  onlyTable: number;
}

export interface UserShadow extends ShadowCounts {
  userId: string;
  /** Today's read was capped: a difference may be the cap's. */
  liveTruncated: boolean;
  /** The same per covered kind; a kind neither side holds is absent. */
  byKind: Record<string, KindShadow>;
  /** Sessions of the differing ids (ids carry a slot's label: not kept). */
  sampleSessionIds: string[];
}

const missingFrom = (of: Set<string>, other: Set<string>) =>
  [...of].filter((k) => !other.has(k));

export async function compareNeedsYouShadow(
  userId: string
): Promise<UserShadow> {
  const [live, rows] = await Promise.all([
    liveSignals(userId),
    db
      .select({
        kind: needsYouItems.kind,
        attentionKey: needsYouItems.attentionKey,
        groupKey: needsYouItems.groupKey,
        causeKey: needsYouItems.causeKey,
      })
      .from(needsYouItems)
      .where(
        and(
          eq(needsYouItems.userId, userId),
          isNull(needsYouItems.settledAt),
          inArray(needsYouItems.kind, [...PROJECTED_KINDS])
        )
      ),
  ]);
  const personKinds: ReadonlySet<string> = new Set(PERSON_KINDS);
  // A person kind's key carries the user id: compare the signal ids.
  const table = rows.map((r) =>
    personKinds.has(r.kind)
      ? { ...r, attentionKey: signalIdOfPersonKey(r.attentionKey) }
      : r
  );
  // The table holds ids in their stored form: put today's read in it too.
  const signals = live.signals.map((s) => ({
    ...s,
    id: storedId(s.id),
    groupKey: s.groupKey && storedId(s.groupKey),
    causeKey: s.causeKey && storedId(s.causeKey),
  }));
  const liveIds = new Set(signals.map((s) => s.id));
  const tableIds = new Set(table.map((r) => r.attentionKey));
  const byKind: Record<string, KindShadow> = {};
  for (const kind of PROJECTED_KINDS) {
    const inLive = new Set(
      signals.filter((s) => s.kind === kind).map((s) => s.id)
    );
    const inTable = new Set(
      table.filter((r) => r.kind === kind).map((r) => r.attentionKey)
    );
    if (inLive.size + inTable.size === 0) continue;
    byKind[kind] = {
      liveRows: inLive.size,
      tableRows: inTable.size,
      onlyLive: missingFrom(inLive, inTable).length,
      onlyTable: missingFrom(inTable, inLive).length,
    };
  }
  const liveKeys = new Set(
    signals.map((s) => distinctKeyOf({ ...s, attentionKey: s.id }))
  );
  const tableKeys = new Set(table.map(distinctKeyOf));
  const onlyLive = missingFrom(liveIds, tableIds);
  const onlyTable = missingFrom(tableIds, liveIds);
  return {
    userId,
    liveRows: liveIds.size,
    tableRows: tableIds.size,
    onlyLive: onlyLive.length,
    onlyTable: onlyTable.length,
    liveDistinct: liveKeys.size,
    tableDistinct: tableKeys.size,
    distinctOnlyLive: missingFrom(liveKeys, tableKeys).length,
    distinctOnlyTable: missingFrom(tableKeys, liveKeys).length,
    liveTruncated: live.truncated,
    byKind,
    // Every session-kind id is `<prefix>:<session id>[:<label>]`.
    sampleSessionIds: [
      ...new Set(
        [...onlyLive, ...onlyTable]
          .map((id) => id.split(":")[1] ?? "")
          .filter(isUuid)
      ),
    ].slice(0, KEPT_SAMPLES),
  };
}

export interface ShadowResult extends ShadowCounts {
  at: string;
  users: number;
  failedUsers: number;
  byKind: Record<string, KindShadow>;
  /** The users that differ or were capped, at most {@link KEPT_USERS}. */
  differing: UserShadow[];
}

async function compareAll(): Promise<ShadowResult> {
  const total: ShadowResult = {
    at: new Date().toISOString(),
    users: 0,
    failedUsers: 0,
    differing: [],
    byKind: {},
    liveRows: 0,
    tableRows: 0,
    onlyLive: 0,
    onlyTable: 0,
    liveDistinct: 0,
    tableDistinct: 0,
    distinctOnlyLive: 0,
    distinctOnlyTable: 0,
  };
  const counted = [
    "liveRows",
    "tableRows",
    "onlyLive",
    "onlyTable",
    "liveDistinct",
    "tableDistinct",
    "distinctOnlyLive",
    "distinctOnlyTable",
  ] as const satisfies ReadonlyArray<keyof ShadowCounts>;
  for (const userId of await needsYouUsers()) {
    total.users++;
    try {
      const user = await compareNeedsYouShadow(userId);
      for (const key of counted) total[key] += user[key];
      for (const [kind, n] of Object.entries(user.byKind)) {
        const sum = (total.byKind[kind] ??= {
          liveRows: 0,
          tableRows: 0,
          onlyLive: 0,
          onlyTable: 0,
        });
        sum.liveRows += n.liveRows;
        sum.tableRows += n.tableRows;
        sum.onlyLive += n.onlyLive;
        sum.onlyTable += n.onlyTable;
      }
      const differs = user.onlyLive + user.onlyTable > 0 || user.liveTruncated;
      if (differs && total.differing.length < KEPT_USERS)
        total.differing.push(user);
    } catch (err) {
      total.failedUsers++;
      logger.warn({ err, userId }, "needs-you shadow comparison failed");
    }
  }
  const { differing: _differing, ...counts } = total;
  logger.info(counts, "needs_you.shadow_diff");
  return total;
}

export interface NeedsYouShadowState {
  /** null = the next tick backfills. */
  backfilledAt?: string | null;
  backfill?: ProjectionRun & { users: number };
  sweep?: ProjectionRun & { truncated: boolean; openCapped: boolean };
  people?: ProjectionRun & { users: number; truncated: boolean };
  shadow?: ShadowResult;
}

/** One tick: backfill or sweep, then compare. Off = nothing but the marker. */
export async function runNeedsYouShadowTick(): Promise<NeedsYouShadowState | null> {
  const [on, stored] = await Promise.all([
    readPodSettingsKey(NEEDS_YOU_PROJECTION_SETTING),
    readPodSettingsKey(NEEDS_YOU_SHADOW_SETTING),
  ]);
  const state = (stored ?? {}) as NeedsYouShadowState;
  if (on !== true) {
    // Rows go stale while off: the next switch-on backfills again.
    if (state.backfilledAt) {
      await writePodSettingsKey(NEEDS_YOU_SHADOW_SETTING, {
        ...state,
        backfilledAt: null,
      });
    }
    return null;
  }
  const next: NeedsYouShadowState = { ...state };
  if (state.backfilledAt) {
    next.sweep = await sweepNeedsYouItems();
  } else {
    next.backfill = await backfillNeedsYouItems();
  }
  next.people = await projectPeople();
  if (next.backfill && !state.backfilledAt) {
    if (next.backfill.failed + next.people.failed === 0)
      next.backfilledAt = next.backfill.at;
  }
  next.shadow = await compareAll();
  await writePodSettingsKey(NEEDS_YOU_SHADOW_SETTING, next);
  return next;
}
