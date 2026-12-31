/**
 * THE STATUS WATCHER — every hour it notices what is late, nearly due, stuck
 * in its step, or paused past its review date, and raises each ONCE per
 * episode: the derived event `<subjectType>.signal.completed` (automations
 * trigger on it; nothing here moves a thing), a notification to the
 * thing's owner, else its goal's owner, and the realtime event
 * `status:signal:raised` to each user who may read that status
 * (`status-realtime.ts`, under statusOf's floor).
 *
 * EPISODE = (subject, signal, anchor); the anchor is what changes when an
 * episode ends: the step and when it was entered, the bound date, the pause
 * and its review date. The episode is claimed in `status_signal_raised`
 * before it is raised, so two racing ticks raise it once; a raise that fails
 * gives its claim back. Residual: a crash between claim and raise loses it.
 * A QUIET episode's anchor is the last exchange alone, never the step: a
 * status move is not an exchange, so it neither ends nor repeats a silence.
 * One whose limit passed over a day before the tick is claimed and never told
 * (`claimOldSilences`): a rule declared today starts nothing for the past.
 *
 * DEV WORK (plan 5513a09a P4.1): a PR left green and unmerged, a PR left red
 * with no push, a red main nobody owns — each a signal for the session that
 * owns it, read off the newest `dev.repo_snapshot` of each repo (the rules:
 * `dev-signals.ts`). Its first raise is for the session's AGENT only (the
 * change feed, decision D-R3); it escalates once, and only the escalation is
 * told to the person — one signal per repo once three or more of its PRs
 * stand escalated at once (D-R2). A paused (held or parked) session is
 * told nothing.
 *
 * WAIT EPISODES (status-first PR-H, `./wait-episodes.ts`): the same tick opens
 * an episode for each wait THE waiting-on collector finds and closes the ones
 * it no longer finds. History only: an episode notifies nobody.
 */
import {
  actingTrustWhere,
  and,
  claimStatusSignals,
  db,
  declaredLifecycleProfilesStatement,
  desc,
  drizzleSql,
  entities,
  entityFacets,
  eq,
  focusSessions,
  ilike,
  inArray,
  isNotNull,
  isNull,
  listableEntityWhere,
  listHolds,
  listSubjectMoves,
  profiles,
  ProfileResolutionService,
  projectTracks,
  relations,
  repoState,
  statusSignalRaised,
  trackParticipants,
  users,
  type CurrentHold,
  type StatusSignalEpisode,
  type SubjectMove,
  liveRelationWhere,
} from "@synap/database";
import type { ProjectTrack } from "@synap/database/schema";
import { readEvents } from "@synap/database/read-events";
import type { SQL } from "drizzle-orm";
import { dispatchOwed, oweEvent } from "@synap/events";
import { pushStatusSignal } from "./status-realtime.js";
import { resumedSince } from "./hold-signal-run.js";
import { createLogger } from "@synap-core/core";
import {
  DATE_APPROACHING_DAYS,
  dateSignalOf,
  findLifecycleOption,
  lifecycleOptionLabel,
  type LifecycleCategory,
  type StatusSignal,
  type TransitionSubjectType,
} from "@synap-core/types/lifecycle";
import { shortDate } from "@synap-core/types/lens";
import {
  DEFAULT_TIME_ZONE,
  addCalendarDays,
  dayNumber,
  dueDayIn,
  timeZoneOr,
  todayInTimeZone,
} from "@synap-core/types/time";
import { goalOwner } from "@synap-core/types/units";
import {
  humanizeToken,
  resolveObjectNoun,
  resolveQuietSignalWords,
  resolveStatusLabel,
  resolveTrackStatusLabel,
} from "@synap-core/types/vocabulary";
import { resolveSessionTitle } from "@synap-core/types/focus-sessions";
import {
  DEV_LOOP_EVENT_TYPES,
  podSessionIdFromBody,
  repoSnapshotEventSchema,
  type RepoSnapshotFact,
} from "@synap-core/types";
import { formatElapsed } from "@synap-core/types/value-format";
import { WORK_CLOCK } from "@synap-core/types/work-clock";
import { NotificationService } from "../../notifications/NotificationService.js";
import { AccessContext, scopedDb } from "../../access/index.js";
import { canRead, userPrincipal } from "../../access/door.js";
import { entityReadVisibleWhere } from "../../access/entity-read-floor.js";
import { sessionReadableWhere } from "../../access/session-visibility.js";
import { BELONGS_TO_PROJECT } from "../../utils/project-scope.js";
import { SNAPSHOT_LOOKBACK_MS } from "../dev-loop/work-release.js";
import {
  culpritsToLookUp,
  devPrsGroupKey,
  devSignalsOf,
  PR_SIGNALS,
  repoName,
  repoStuckFolds,
  type CulpritFact,
  type DevSignalCandidate,
  type MainRedOwner,
} from "./dev-signals.js";
import { syncWaitEpisodesTick } from "./wait-episodes.js";
import {
  dateBindingsOf,
  pageThingsInColumn,
  quietAfterDaysOf,
  stuckAfterDaysOf,
  stuckForDays,
  type StatusGroupSubject,
} from "../lifecycle/status-groups.js";

const logger = createLogger({ module: "status-watcher" });

const DAY_MS = 86_400_000;
const PAGE = 500;
/** Ids per `IN (…)` list: far under Postgres's 65,535 bind parameters. */
const CHUNK = 1_000;

const chunks = <T>(xs: readonly T[]): T[][] =>
  Array.from({ length: Math.ceil(xs.length / CHUNK) }, (_, i) =>
    xs.slice(i * CHUNK, (i + 1) * CHUNK)
  );

/**
 * A signal whose episode began longer ago than this is raised in-app and in
 * needs-you only, never pushed: the first tick after an upgrade finds the
 * whole backlog, which must not spend the day's pushes.
 */
export const SIGNAL_BACKLOG_AFTER_MS = 24 * 3_600_000;

/**
 * The subjects the watcher raises signals on: a thing, a goal, a session. A
 * run, a proposal or a slot is never signalled itself (its session is).
 */
export type SignalSubjectType = Extract<
  TransitionSubjectType,
  "entity" | "track" | "focus_session"
>;

const isSignalSubject = (t: TransitionSubjectType): t is SignalSubjectType =>
  t === "entity" || t === "track" || t === "focus_session";

export interface SignalCandidate {
  signal: StatusSignal;
  subjectType: SignalSubjectType;
  subjectId: string;
  facetId: string | null;
  /** The role whose lifecycle it is; null for a kind's own, a goal or a session. */
  role: string | null;
  status: string;
  statusLabel: string;
  category: LifecycleCategory | null;
  episodeKey: string;
  /** When the condition began (ISO). */
  beganAt: string;
  /** A hold's move lens: a goal has no lens of its own. */
  workspaceId?: string | null;
  /**
   * Told to NO person: a dev signal's first raise is for the session's agent,
   * through its change feed (decision D-R3). The event is still raised.
   */
  agentOnly?: boolean;
  /** Never pushed, whatever its age: a repo fold's PRs but one (D-R2). */
  inAppOnly?: boolean;
  /** The needs-you collapse key, when not the signal's own (D-R2: per repo). */
  groupKey?: string;
  /**
   * A date signal: the zone its date was cut in, the thing's owner's (time
   * plan T1). Its words count "due in N days" in it. Not in the event.
   */
  timeZone?: string;
  facts: Record<string, unknown>;
}

// ── Noticing ────────────────────────────────────────────────────────────────

/** Stuck, late, nearly-due and quiet things of every declared lifecycle. */
async function lifecycleCandidates(now: Date): Promise<SignalCandidate[]> {
  const res = (await db.execute(declaredLifecycleProfilesStatement())) as
    Array<{ profile_id: string }> | { rows: Array<{ profile_id: string }> };
  const declaredIds = (Array.isArray(res) ? res : res.rows).map(
    (r) => r.profile_id
  );
  if (declaredIds.length === 0) return [];
  const declared = await db
    .select({
      id: profiles.id,
      slug: profiles.slug,
      profileKind: profiles.profileKind,
    })
    .from(profiles)
    .where(inArray(profiles.id, declaredIds));
  const resolver = new ProfileResolutionService(db);
  const out: SignalCandidate[] = [];
  for (const p of declared) {
    // One lifecycle that cannot be read must not silence every other one.
    try {
      out.push(...(await profileCandidates(p, resolver, now)));
    } catch (err) {
      logger.error(
        { err, profile: p.slug },
        "status watcher: a lifecycle could not be read — its signals wait for the next tick"
      );
    }
  }
  return out;
}

async function profileCandidates(
  p: { id: string; slug: string; profileKind: string },
  resolver: ProfileResolutionService,
  now: Date
): Promise<SignalCandidate[]> {
  const lifecycle = await resolver.getEffectiveLifecycle(p.id, null);
  if (!lifecycle) return [];
  const stuck = stuckAfterDaysOf(lifecycle.options);
  const dated = dateBindingsOf(lifecycle.options);
  const quiet = quietAfterDaysOf(lifecycle.options);
  if (stuck.size === 0 && dated.size === 0 && quiet.size === 0) return [];
  const isRole = p.profileKind === "role";
  const subject: StatusGroupSubject = isRole
    ? { kind: "role", profileIds: [p.id], roleSlug: p.slug }
    : { kind: "kind", profileIds: [p.id] };
  const base = (i: { id: string; facetId: string | null; status: string }) => {
    const option = findLifecycleOption(lifecycle, i.status);
    return {
      subjectType: "entity" as const,
      subjectId: i.id,
      facetId: i.facetId,
      role: isRole ? p.slug : null,
      status: i.status,
      statusLabel: option ? lifecycleOptionLabel(option) : i.status,
      category: option?.category ?? null,
    };
  };
  const out: SignalCandidate[] = [];

  if (stuck.size > 0) {
    const rules = [...stuck].map(([status, days]) => ({ status, days }));
    // Only the things stuck by a rule, filtered in SQL (the board's own
    // time-in-step read and the same predicate its stuck count uses).
    for (const i of await allThings(subject, [...stuck.keys()], [], rules)) {
      const afterDays = i.status ? stuck.get(i.status) : undefined;
      const forDays = stuckForDays(i.since, afterDays, now.getTime());
      if (!i.status || afterDays === undefined || forDays === null) continue;
      out.push({
        ...base({ ...i, status: i.status }),
        signal: "stuck",
        episodeKey: `${i.status}:${i.since}`,
        beganAt: new Date(
          Date.parse(i.since) + afterDays * DAY_MS
        ).toISOString(),
        facts: { since: i.since, afterDays, forDays },
      });
    }
  }

  if (dated.size > 0) {
    // A superset in SQL (the date's day is not after the approaching
    // horizon), compared as text so a bad value is skipped, never cast; the
    // exact rule is `dateSignalOf` below.
    // +1 day: a timestamp with a positive offset carries a later local date
    // than the UTC day it falls due on, and a date's day ends up to 14 hours
    // after UTC's in a zone west of it.
    const horizon = addCalendarDays(
      todayInTimeZone(DEFAULT_TIME_ZONE, now),
      DATE_APPROACHING_DAYS + 1
    );
    const statusCol = isRole ? entityFacets.status : entities.status;
    const valueOf = (prop: string) =>
      isRole
        ? drizzleSql`coalesce(${entityFacets.properties}->>${prop}::text, ${entities.properties}->>${prop}::text)`
        : drizzleSql`(${entities.properties}->>${prop}::text)`;
    const dueSoon = drizzleSql`(${drizzleSql.join(
      [...dated].map(
        ([status, prop]) =>
          drizzleSql`(${statusCol} = ${status} AND left(${valueOf(prop)}, 10) ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' AND left(${valueOf(prop)}, 10) <= ${horizon})`
      ),
      drizzleSql` OR `
    )})`;
    const items = await allThings(subject, [...dated.keys()], [dueSoon]);
    // Each date with its owner's zone, read in the same batched read: a date
    // is due at the end of THEIR day (time plan T1), never UTC's.
    const dates = await boundDates(isRole, items, dated);
    for (const i of items) {
      const property = i.status ? dated.get(i.status) : undefined;
      const bound = dates.get(i.facetId ?? i.id);
      const value = bound?.value;
      const timeZone = bound?.timeZone ?? DEFAULT_TIME_ZONE;
      const date = property
        ? dateSignalOf(value, now.getTime(), timeZone)
        : null;
      if (!i.status || !property || !date) continue;
      out.push({
        ...base({ ...i, status: i.status }),
        signal: date.signal,
        timeZone,
        episodeKey: `${i.status}:${i.since}:${String(value)}`,
        // A thing that entered the step after its date came due began then.
        beganAt:
          Date.parse(i.since) > Date.parse(date.beganAt)
            ? i.since
            : date.beganAt,
        facts: { property, date: value, dueAt: date.dueAt, since: i.since },
      });
    }
  }

  if (quiet.size > 0) {
    for (const i of await newlyQuietThings(p.id, isRole, quiet, now)) {
      const afterDays = i.status ? quiet.get(i.status) : undefined;
      const forDays = stuckForDays(i.since, afterDays, now.getTime());
      if (!i.status || afterDays === undefined || forDays === null) continue;
      out.push({
        ...base({ ...i, status: i.status }),
        signal: "quiet",
        episodeKey: i.since,
        beganAt: new Date(
          Date.parse(i.since) + afterDays * DAY_MS
        ).toISOString(),
        facts: {
          since: i.since,
          afterDays,
          forDays,
          // What the silence is counted from: the last exchange, or (none on
          // record) when the thing was created or took the role.
          measuredOn: i.spoken ? "lastInteractionAt" : "createdAt",
        },
      });
    }
  }
  return out;
}

/**
 * The things of a kind (or wearers of a role) in a step with a quiet rule
 * that nobody spoke to for longer than its days, and whose silence was not
 * raised yet. Its own read, not `allThings`: most of an old pod is silent for
 * good, so the silences already told are left out in SQL (the claim's key)
 * instead of being paged again every hour. Served by the profile + status and
 * profile + last-interaction indexes, and the claims' primary key.
 */
async function newlyQuietThings(
  profileId: string,
  isRole: boolean,
  rules: Map<string, number>,
  now: Date
) {
  const status = isRole ? entityFacets.status : entities.status;
  const startedAt = isRole ? entityFacets.createdAt : entities.createdAt;
  // The episode key, written once, here: ISO to the millisecond, as a `Date`
  // prints it (`status-read.ts` compares it with the row's own date).
  const since = drizzleSql<string>`to_char(coalesce(${entities.lastInteractionAt}, ${startedAt}) at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`;
  const silent = [...rules].map(([step, days]) => {
    const cutoff = drizzleSql`${new Date(now.getTime() - days * DAY_MS).toISOString()}::timestamptz`;
    return drizzleSql`(${status} = ${step} AND (${entities.lastInteractionAt} < ${cutoff} OR (${entities.lastInteractionAt} IS NULL AND ${startedAt} < ${cutoff})))`;
  });
  const where = and(
    isNull(entities.deletedAt),
    listableEntityWhere({}),
    drizzleSql`(${drizzleSql.join(silent, drizzleSql` OR `)})`,
    drizzleSql`NOT EXISTS (SELECT 1 FROM ${statusSignalRaised} WHERE ${and(
      eq(statusSignalRaised.subjectType, "entity"),
      drizzleSql`${statusSignalRaised.subjectId} = ${isRole ? entityFacets.id : entities.id}::text`,
      eq(statusSignalRaised.signal, "quiet"),
      drizzleSql`${statusSignalRaised.episodeKey} = ${since}`
    )})`
  );
  const from = db
    .select({
      id: entities.id,
      facetId: isRole
        ? drizzleSql<string | null>`${entityFacets.id}`
        : drizzleSql<string | null>`NULL::uuid`,
      status: drizzleSql<string | null>`${status}`,
      since,
      spoken: drizzleSql<boolean>`${entities.lastInteractionAt} IS NOT NULL`,
    })
    .from(entities);
  return isRole
    ? from
        .innerJoin(entityFacets, eq(entityFacets.entityId, entities.id))
        .where(
          and(
            eq(entityFacets.profileId, profileId),
            isNull(entityFacets.deletedAt),
            where
          )
        )
    : from.where(and(eq(entities.profileId, profileId), where));
}

/** Every thing of `subject` in `statuses` that passes the filters, paged. */
async function allThings(
  subject: StatusGroupSubject,
  statuses: string[],
  conditions: SQL[],
  stuckRules?: Array<{ status: string; days: number }>
) {
  const items: Awaited<ReturnType<typeof pageThingsInColumn>>["items"] = [];
  for (let offset = 0; ; offset += PAGE) {
    const page = await pageThingsInColumn({
      subject,
      // No viewer: the owner is told about their own thing. THE listing rule
      // still holds (no probe, no demo rows).
      conditions: [listableEntityWhere({}), ...conditions],
      order: "time_in_column",
      column: { statuses },
      stuckRules,
      offset,
      limit: PAGE,
    });
    items.push(...page.items);
    if (!page.hasMore) return items;
  }
}

/** A thing's bound date and its owner's zone (`users.timezone`, checked). */
interface BoundDate {
  value: unknown;
  timeZone: string;
}

/**
 * The bound date of each thing (its facet's property for a role, else its
 * own), with the zone of the thing's owner: one read per chunk, never one per
 * thing.
 */
async function boundDates(
  isRole: boolean,
  items: ReadonlyArray<{
    id: string;
    facetId: string | null;
    status: string | null;
  }>,
  dated: Map<string, string>
): Promise<Map<string, BoundDate>> {
  const out = new Map<string, BoundDate>();
  for (const part of chunks(items)) {
    for (const [k, v] of await boundDatesOf(isRole, part, dated)) out.set(k, v);
  }
  return out;
}

async function boundDatesOf(
  isRole: boolean,
  items: ReadonlyArray<{
    id: string;
    facetId: string | null;
    status: string | null;
  }>,
  dated: Map<string, string>
): Promise<Map<string, BoundDate>> {
  const out = new Map<string, BoundDate>();
  if (items.length === 0) return out;
  const props = [...new Set(dated.values())];
  const pick = (col: unknown) =>
    drizzleSql`jsonb_build_object(${drizzleSql.join(
      props.map((k) => drizzleSql`${k}::text, ${col}->(${k}::text)`),
      drizzleSql`, `
    )})`;
  const rows = isRole
    ? await db
        .select({
          key: entityFacets.id,
          own: drizzleSql<
            Record<string, unknown>
          >`${pick(entityFacets.properties)}`,
          parent: drizzleSql<
            Record<string, unknown>
          >`${pick(entities.properties)}`,
          timeZone: users.timezone,
        })
        .from(entityFacets)
        .innerJoin(entities, eq(entities.id, entityFacets.entityId))
        .leftJoin(users, eq(users.id, entities.userId))
        .where(
          inArray(
            entityFacets.id,
            items.map((i) => i.facetId).filter((v): v is string => !!v)
          )
        )
    : await db
        .select({
          key: entities.id,
          own: drizzleSql<
            Record<string, unknown>
          >`${pick(entities.properties)}`,
          parent: drizzleSql<Record<string, unknown>>`'{}'::jsonb`,
          timeZone: users.timezone,
        })
        .from(entities)
        .leftJoin(users, eq(users.id, entities.userId))
        .where(
          inArray(
            entities.id,
            items.map((i) => i.id)
          )
        );
  const statusOf = new Map(items.map((i) => [i.facetId ?? i.id, i.status]));
  for (const r of rows) {
    const property = dated.get(statusOf.get(r.key) ?? "");
    if (!property) continue;
    out.set(r.key, {
      value: r.own?.[property] ?? r.parent?.[property] ?? null,
      timeZone: timeZoneOr(r.timeZone),
    });
  }
  return out;
}

/** Things still paused past their hold's review date. */
async function holdCandidates(now: Date): Promise<SignalCandidate[]> {
  const holds = await listHolds(db, { reviewDueBy: now }, now);
  // An entity's hold obeys THE listing rule, like every other signal.
  const entityIds = holds
    .filter((h) => h.subjectType === "entity")
    .map((h) => h.subjectId);
  const listed = new Set<string>();
  for (const part of chunks(entityIds)) {
    for (const r of await db
      .select({ id: entities.id })
      .from(entities)
      .where(
        and(
          inArray(entities.id, part),
          isNull(entities.deletedAt),
          listableEntityWhere({})
        )
      ))
      listed.add(r.id);
  }
  const candidates = holds
    .filter(
      (h): h is CurrentHold & { subjectType: SignalSubjectType } =>
        isSignalSubject(h.subjectType) &&
        (h.subjectType !== "entity" || listed.has(h.subjectId))
    )
    .map((h) => ({
      signal: "hold_review_due" as const,
      subjectType: h.subjectType,
      subjectId: h.subjectId,
      facetId: h.facetId,
      role: h.role,
      status: h.status,
      statusLabel:
        h.subjectType === "track"
          ? resolveTrackStatusLabel(h.status)
          : resolveStatusLabel(h.status),
      category: "paused" as const,
      episodeKey: `${h.transitionId}:${h.hold.reviewBy}`,
      beganAt: h.hold.reviewBy as string,
      workspaceId: h.workspaceId,
      facts: {
        reviewBy: h.hold.reviewBy,
        pausedSince: h.hold.since,
        holdOn: h.hold.on,
        holdRef: h.hold.ref ?? null,
        holdReason: h.hold.reason ?? null,
      },
    }));
  // Fail safe: a throw here must never drop the never-told subjects. The
  // unfiltered candidates are claimed as before, so the worst case is a
  // repeat notice.
  return oneNoticePerPause(candidates).catch((err) => {
    logger.error(
      { err },
      "status watcher: one-notice-per-pause could not be read - hold reviews are raised unfiltered this tick"
    );
    return candidates;
  });
}

/**
 * ONE notice per held subject until it resumes (founder D3, 21 Dec 2026).
 * A hold's own key (`transitionId:reviewBy`) is new each time the pause is
 * re-held or its review date moves, so "paused longer than planned" came back
 * for the same pause (x30). A subject that already has a `hold_review_due`
 * claim and has NOT left its pause since (no move to a non-paused status
 * recorded after the claim) keeps that claim's key, so the claim is already
 * taken and nothing is raised. A subject that resumed and was paused again
 * keeps its own new key: a new pause is news.
 *
 * A move on another facet of the same entity that is not a pause counts as a
 * resume here: the cost is one extra notice, never a lost one.
 */
async function oneNoticePerPause(
  cands: SignalCandidate[]
): Promise<SignalCandidate[]> {
  if (cands.length === 0) return cands;
  const subjectKey = (type: string, id: string) => `${type}\u0000${id}`;
  const prior = new Map<string, { episodeKey: string; raisedAt: Date }>();
  for (const part of chunks(cands.map((c) => c.facetId ?? c.subjectId))) {
    for (const r of await db
      .select({
        subjectType: statusSignalRaised.subjectType,
        subjectId: statusSignalRaised.subjectId,
        episodeKey: statusSignalRaised.episodeKey,
        raisedAt: statusSignalRaised.raisedAt,
      })
      .from(statusSignalRaised)
      .where(
        and(
          eq(statusSignalRaised.signal, "hold_review_due"),
          inArray(statusSignalRaised.subjectId, part)
        )
      )) {
      const k = subjectKey(r.subjectType, r.subjectId);
      const seen = prior.get(k);
      if (!seen || seen.raisedAt < r.raisedAt) prior.set(k, r);
    }
  }
  const told = cands.filter((c) =>
    prior.has(subjectKey(c.subjectType, c.facetId ?? c.subjectId))
  );
  if (told.length === 0) return cands;
  // Only the moves after the earliest claim can be a resume; one bounded
  // read per chunk, like every other `IN (...)` here.
  const floor = Math.min(
    ...told.map((c) =>
      prior
        .get(subjectKey(c.subjectType, c.facetId ?? c.subjectId))!
        .raisedAt.getTime()
    )
  );
  const moves: SubjectMove[] = [];
  for (const part of chunks(told)) {
    for (const m of await listSubjectMoves(
      db,
      part.map((c) => ({
        subjectType: c.subjectType,
        subjectId: c.subjectId,
      }))
    ))
      if (Date.parse(m.recordedAt) > floor) moves.push(m);
  }
  return cands.map((c) => {
    const p = prior.get(subjectKey(c.subjectType, c.facetId ?? c.subjectId));
    if (!p) return c;
    return resumedSince(moves, c, p.raisedAt)
      ? c
      : { ...c, episodeKey: p.episodeKey };
  });
}

/**
 * Dev work standing still (`dev-signals.ts`): the newest snapshot of each
 * repo, the active `main red: …` sessions that own a red main (started at or
 * after it turned red, CI's rule; only those the snapshot's poster may read),
 * the `dev.pr_merged` fact of a culprit the
 * snapshot does not name, then each signal on its session — only a session
 * the snapshot's poster may read (a fact names only work its producer can
 * see), and never a paused one. `unrouted` counts a red main whose culprit
 * names no session: nobody to tell, never a guess.
 */
async function devCandidates(
  now: Date,
  result: { unrouted: number }
): Promise<SignalCandidate[]> {
  // The newest snapshot of each repo, off its projection (`repo_state`,
  // 0548) joined to the event inside the window: the newest per key, then
  // the newest key per repo, is the newest per repo.
  const rows = await readEvents(
    {
      types: [DEV_LOOP_EVENT_TYPES.repoSnapshot],
      since: new Date(now.getTime() - SNAPSHOT_LOOKBACK_MS),
    },
    (ev) =>
      db
        .selectDistinctOn([repoState.repo], {
          id: ev.c.id,
          data: ev.c.data,
          userId: ev.c.userId,
        })
        .from(repoState)
        .innerJoin(
          ev.from,
          and(
            eq(ev.c.id, repoState.eventId),
            eq(ev.c.timestamp, repoState.eventAt)
          )
        )
        .where(ev.where)
        .orderBy(repoState.repo, desc(ev.c.timestamp))
  );
  if (rows.length === 0) return [];
  // The owners a snapshot's poster may READ (owner or roster), as its
  // sessions and culprit facts are read: another person's `main red: …`
  // session never silences this poster's red main. One read per poster.
  const ownersByPoster = new Map<string, MainRedOwner[]>();
  const ownersOf = async (poster: string): Promise<MainRedOwner[]> => {
    const known = ownersByPoster.get(poster);
    if (known) return known;
    const read = await db
      .select({
        title: focusSessions.title,
        startedAt: focusSessions.startedAt,
      })
      .from(focusSessions)
      .where(
        and(
          ilike(focusSessions.title, "main red:%"),
          eq(focusSessions.status, "active"),
          sessionReadableWhere({ userId: poster, roster: true })
        )
      );
    ownersByPoster.set(poster, read);
    return read;
  };

  const snapshots: Array<{ poster: string; fact: RepoSnapshotFact }> = [];
  for (const row of rows) {
    const parsed = repoSnapshotEventSchema.safeParse(row.data);
    if (!parsed.success) {
      logger.warn(
        { eventId: row.id },
        "status watcher: a dev.repo_snapshot no longer parses — its dev signals are skipped"
      );
      continue;
    }
    snapshots.push({ poster: row.userId, fact: parsed.data });
  }
  const culprits = await culpritFacts(snapshots, now);

  const byPoster = new Map<string, DevSignalCandidate[]>();
  for (const { poster, fact } of snapshots) {
    const repo = fact.repo.toLowerCase();
    for (const d of devSignalsOf(fact, {
      now,
      owners: await ownersOf(poster),
      culprits: culprits.get(`${poster}\u0000${repo}`),
    })) {
      if (!d.sessionId) {
        result.unrouted++;
        continue;
      }
      byPoster.set(poster, [...(byPoster.get(poster) ?? []), d]);
    }
  }

  const raised: DevSignalCandidate[] = [];
  const out: SignalCandidate[] = [];
  for (const [poster, ds] of byPoster) {
    const ids = [...new Set(ds.map((d) => d.sessionId!))];
    const sessions = new Map<string, string>();
    for (const part of chunks(ids)) {
      for (const s of await db
        .select({ id: focusSessions.id, status: focusSessions.status })
        .from(focusSessions)
        .where(
          and(
            inArray(focusSessions.id, part),
            sessionReadableWhere({ userId: poster, roster: true })
          )
        ))
        sessions.set(s.id, s.status);
    }
    for (const d of ds) {
      const status = sessions.get(d.sessionId!);
      // Unreadable to the poster, or held / parked on purpose: told nothing.
      if (status === undefined || status === "paused") continue;
      raised.push(d);
      out.push({
        signal: d.signal,
        subjectType: "focus_session",
        subjectId: d.sessionId!,
        facetId: null,
        role: null,
        status,
        statusLabel: resolveStatusLabel(status),
        category: null,
        episodeKey: d.episodeKey,
        beganAt: d.beganAt,
        agentOnly: !d.escalated,
        facts: { ...d.facts, escalated: d.escalated },
      });
    }
  }

  // D-R2: a repo's escalated PRs share ONE needs-you row from the first
  // escalation on, so PRs that escalate on different ticks land in the same
  // row; at three or more standing at once they also say one thing ("backend:
  // 3 PRs are stuck"). Which one is pushed is chosen after the claim
  // (`oneDevPushPerRepo`): the standing candidates here include episodes
  // raised on earlier ticks, which are not raised again.
  const folds = repoStuckFolds(raised);
  for (const c of out) {
    if (c.agentOnly || !PR_SIGNALS.has(c.signal)) continue;
    const repo = String(c.facts.repo);
    c.groupKey = devPrsGroupKey(repo);
    const fold = folds.get(repo);
    if (fold)
      c.facts = {
        ...c.facts,
        repoStuck: fold.count,
        repoStuckLabels: fold.labels,
      };
  }
  return out;
}

/**
 * D-R2's one push per folded repo: among the candidates CLAIMED this tick
 * (the new episodes, the only ones raised), the first folded PR signal of
 * each repo is pushed and the others land in-app only. Picked from the claims,
 * never the standing candidates: an older PR whose escalation was raised on an
 * earlier tick would hold the slot and push nothing. Below the fold each PR
 * is its own news and pushes on its own.
 */
export function oneDevPushPerRepo(fresh: readonly SignalCandidate[]): void {
  const pushed = new Set<string>();
  for (const c of fresh) {
    if (!c.groupKey || c.facts.repoStuck === undefined) continue;
    if (pushed.has(c.groupKey)) c.inAppOnly = true;
    else pushed.add(c.groupKey);
  }
}

/**
 * How far before `redSince.at` a culprit's merge is looked for: the merge
 * turned main red, so it precedes `at` by its CI run plus the red's detection.
 * A generous week, the lead dev facts use elsewhere: a late CI run or a slow
 * detection must never hide the real culprit.
 */
export const CULPRIT_MERGE_SLACK_MS = 7 * DAY_MS;

/**
 * How far back the merge is looked for when the snapshot's `redSince` does
 * not date itself (`at` is optional): the same window as the runs feed.
 */
export const CULPRIT_UNDATED_WINDOW_MS = 30 * DAY_MS;

/** The earliest instant a snapshot's culprit can have merged. */
export function culpritSince(at: string | undefined, now: Date): Date {
  const redAt = at ? new Date(at).getTime() : Number.NaN;
  return Number.isNaN(redAt)
    ? new Date(now.getTime() - CULPRIT_UNDATED_WINDOW_MS)
    : new Date(redAt - CULPRIT_MERGE_SLACK_MS);
}

/**
 * The `dev.pr_merged` fact of each red main's culprit that its snapshot does
 * not name (merged before today, so not in `mergedToday`): the session its
 * producer resolved (`sessionId`), else its body's `Pod session:` line. One
 * query for every snapshot. The OWNER floor (the snapshot's poster's own
 * facts), as a hold reads its dev facts: another key's forged merge cannot
 * aim a signal at a session. Keyed `<poster>\0<repo>` → PR number → fact.
 */
export async function culpritFacts(
  snapshots: ReadonlyArray<{ poster: string; fact: RepoSnapshotFact }>,
  now: Date
): Promise<Map<string, Map<number, CulpritFact>>> {
  let since = now.getTime();
  const wanted = snapshots.flatMap(({ poster, fact }) => {
    const number = culpritsToLookUp(fact);
    if (number === null) return [];
    since = Math.min(
      since,
      culpritSince(fact.main.redSince?.at, now).getTime()
    );
    return [{ poster, repo: fact.repo.toLowerCase(), number }];
  });
  const out = new Map<string, Map<number, CulpritFact>>();
  if (wanted.length === 0) return out;
  const facts = await readEvents(
    { types: [DEV_LOOP_EVENT_TYPES.prMerged], since: new Date(since) },
    (ev) =>
      db
        .select({ userId: ev.c.userId, data: ev.c.data })
        .from(ev.from)
        .where(
          and(
            ev.where,
            // An ASSERTED merge (a shared-secret source) is not a merge the
            // pod acts on: it cannot name a culprit (PR #2288's allow-list).
            actingTrustWhere(ev.c.data),
            drizzleSql`(${ev.c.userId}, lower(${ev.c.data}->>'repo'), ${ev.c.data}->>'number') in (${drizzleSql.join(
              wanted.map(
                (w) =>
                  drizzleSql`(${w.poster}::text, ${w.repo}::text, ${String(w.number)}::text)`
              ),
              drizzleSql`, `
            )})`
          )
        )
        .orderBy(desc(ev.c.timestamp))
  );
  for (const f of facts) {
    const d = (f.data ?? {}) as Record<string, unknown>;
    const repo = typeof d.repo === "string" ? d.repo.toLowerCase() : null;
    const number = typeof d.number === "number" ? d.number : null;
    if (!repo || number === null) continue;
    const key = `${f.userId}\u0000${repo}`;
    const byNumber = out.get(key) ?? new Map<number, CulpritFact>();
    if (byNumber.has(number)) continue; // newest first: the first one wins
    const named =
      typeof d.sessionId === "string"
        ? d.sessionId.toLowerCase()
        : podSessionIdFromBody(typeof d.body === "string" ? d.body : null);
    byNumber.set(number, {
      sessionId: named,
      title: typeof d.title === "string" ? d.title : null,
    });
    out.set(key, byNumber);
  }
  return out;
}

// ── Where it sits, who is told ──────────────────────────────────────────────

interface Place {
  name: string;
  workspaceId: string | null;
  /** The entity's kind, for the event's `profileSlug`. */
  profileSlug: string | null;
  projectId: string | null;
  trackId: string | null;
  /** Who the thing belongs to (a person or an agent). */
  holderId: string;
}

const keyOf = (c: Pick<SignalCandidate, "subjectType" | "subjectId">) =>
  `${c.subjectType}:${c.subjectId}`;

/** Name, lens, goal, project and holder of each subject. Batched. */
async function resolvePlaces(
  cs: readonly SignalCandidate[]
): Promise<Map<string, Place>> {
  const ids = (t: TransitionSubjectType) => [
    ...new Set(cs.filter((c) => c.subjectType === t).map((c) => c.subjectId)),
  ];
  const out = new Map<string, Place>();

  const entityIds = ids("entity");
  if (entityIds.length) {
    const rows = await db
      .select({
        id: entities.id,
        title: entities.title,
        userId: entities.userId,
        workspaceId: entities.workspaceId,
        kind: profiles.slug,
      })
      .from(entities)
      .leftJoin(profiles, eq(profiles.id, entities.profileId))
      .where(and(inArray(entities.id, entityIds), isNull(entities.deletedAt)));
    // Its goal: the newest goal-filed session about it (the subject spine).
    const goals = await db
      .selectDistinctOn([focusSessions.subjectEntityId], {
        entityId: focusSessions.subjectEntityId,
        trackId: focusSessions.trackId,
        projectId: focusSessions.projectId,
      })
      .from(focusSessions)
      .where(
        and(
          inArray(focusSessions.subjectEntityId, entityIds),
          isNotNull(focusSessions.trackId)
        )
      )
      .orderBy(focusSessions.subjectEntityId, desc(focusSessions.createdAt));
    // Else its project: the oldest `belongs_to_project` edge.
    const filed = await db
      .selectDistinctOn([relations.sourceEntityId], {
        entityId: relations.sourceEntityId,
        projectId: relations.targetEntityId,
      })
      .from(relations)
      .where(
        and(
          inArray(relations.sourceEntityId, entityIds),
          eq(relations.type, BELONGS_TO_PROJECT),
          liveRelationWhere()
        )
      )
      .orderBy(relations.sourceEntityId, relations.createdAt);
    const goalOf = new Map(goals.map((g) => [g.entityId, g]));
    const projectOf = new Map(filed.map((f) => [f.entityId, f.projectId]));
    for (const r of rows) {
      const g = goalOf.get(r.id);
      out.set(`entity:${r.id}`, {
        name: r.title?.trim() || resolveObjectNoun(r.kind),
        workspaceId: r.workspaceId ?? null,
        profileSlug: r.kind ?? null,
        trackId: g?.trackId ?? null,
        projectId: g?.projectId ?? projectOf.get(r.id) ?? null,
        holderId: r.userId,
      });
    }
  }

  const trackIds = ids("track");
  if (trackIds.length) {
    for (const t of await db
      .select({
        id: projectTracks.id,
        name: projectTracks.name,
        projectId: projectTracks.projectId,
        userId: projectTracks.userId,
      })
      .from(projectTracks)
      .where(inArray(projectTracks.id, trackIds))) {
      out.set(`track:${t.id}`, {
        name: t.name,
        workspaceId: null,
        profileSlug: null,
        trackId: t.id,
        projectId: t.projectId,
        holderId: t.userId,
      });
    }
  }

  const sessionIds = ids("focus_session");
  if (sessionIds.length) {
    for (const s of await db
      .select({
        id: focusSessions.id,
        title: focusSessions.title,
        goal: focusSessions.goal,
        userId: focusSessions.userId,
        workspaceId: focusSessions.workspaceId,
        projectId: focusSessions.projectId,
        trackId: focusSessions.trackId,
      })
      .from(focusSessions)
      .where(inArray(focusSessions.id, sessionIds))) {
      out.set(`focus_session:${s.id}`, {
        name: resolveSessionTitle(s),
        workspaceId: s.workspaceId ?? null,
        profileSlug: null,
        trackId: s.trackId ?? null,
        projectId: s.projectId ?? null,
        holderId: s.userId,
      });
    }
  }
  return out;
}

/**
 * WHO IS TOLD: the thing's owner when that is a person, else its goal's owner
 * (a goal's own signal goes to its owner) — and only a PERSON who can read
 * the thing. Anyone else: `null`, nobody is told (the event is still raised).
 */
async function recipientsOf(
  cs: readonly SignalCandidate[],
  places: Map<string, Place>
): Promise<Map<string, string | null>> {
  const goalIds = [
    ...new Set(
      cs.flatMap((c) => {
        const p = places.get(keyOf(c));
        return c.subjectType === "track"
          ? [c.subjectId]
          : p?.trackId
            ? [p.trackId]
            : [];
      })
    ),
  ];
  const [tracks, owners] = goalIds.length
    ? await Promise.all([
        db
          .select({ id: projectTracks.id, userId: projectTracks.userId })
          .from(projectTracks)
          .where(inArray(projectTracks.id, goalIds)),
        db
          .select()
          .from(trackParticipants)
          .where(
            and(
              inArray(trackParticipants.trackId, goalIds),
              eq(trackParticipants.role, "owner")
            )
          ),
      ])
    : [[], []];
  const goalOwnerOf = new Map(
    tracks.map((t) => [
      t.id,
      goalOwner(
        owners.filter((o) => o.trackId === t.id),
        t
      ),
    ])
  );
  const candidates = [
    ...new Set([
      ...[...places.values()].map((p) => p.holderId),
      ...goalOwnerOf.values(),
    ]),
  ];
  const people = new Set(
    candidates.length
      ? (
          await db
            .select({ id: users.id })
            .from(users)
            .where(
              and(inArray(users.id, candidates), eq(users.userType, "human"))
            )
        ).map((u) => u.id)
      : []
  );

  // The person each subject would go to, before the read check.
  const chosen = new Map<string, string>();
  for (const c of cs) {
    const key = keyOf(c);
    const place = places.get(key);
    if (!place || chosen.has(key)) continue;
    const person =
      c.subjectType === "track"
        ? goalOwnerOf.get(c.subjectId)
        : people.has(place.holderId)
          ? place.holderId
          : place.trackId
            ? goalOwnerOf.get(place.trackId)
            : undefined;
    if (person && people.has(person)) chosen.set(key, person);
  }

  // …and only if they can read it (the same rules `statusOf` reads by).
  const readable = new Set<string>();
  const byPerson = new Map<string, string[]>();
  for (const [key, person] of chosen) {
    byPerson.set(person, [...(byPerson.get(person) ?? []), key]);
  }
  for (const [person, keys] of byPerson) {
    const of = (t: string) =>
      keys
        .filter((k) => k.startsWith(`${t}:`))
        .map((k) => k.slice(t.length + 1));
    const [es, ts, ss] = [of("entity"), of("track"), of("focus_session")];
    const [eRows, tRows, sRows] = await Promise.all([
      es.length
        ? db
            .select({ id: entities.id })
            .from(entities)
            .where(
              and(inArray(entities.id, es), entityReadVisibleWhere(person))
            )
        : [],
      ts.length
        ? scopedDb(
            AccessContext.operator({ userId: person })
          ).findMany<ProjectTrack>(projectTracks, {
            where: inArray(projectTracks.id, ts),
          })
        : [],
      ss.length
        ? db
            .select({ id: focusSessions.id })
            .from(focusSessions)
            .where(
              and(
                inArray(focusSessions.id, ss),
                sessionReadableWhere({ userId: person, roster: true })
              )
            )
        : [],
    ]);
    for (const r of eRows) readable.add(`entity:${r.id}`);
    for (const r of tRows) readable.add(`track:${r.id}`);
    for (const r of sRows) readable.add(`focus_session:${r.id}`);
  }
  return new Map(
    [...places.keys()].map((key) => [
      key,
      readable.has(key) ? (chosen.get(key) ?? null) : null,
    ])
  );
}

// ── The words ───────────────────────────────────────────────────────────────

const days = (n: number) => (n === 1 ? "1 day" : `${n} days`);
/** A date's words, its day read in `zone` (a timestamp's local day there). */
const dateWords = (v: unknown, zone: string) => {
  const day = dueDayIn(v, zone) ?? String(v ?? "").slice(0, 10);
  return shortDate(day) ?? day;
};

/** The notification's two lines; every detail ends with a next step. */
export function signalWords(
  c: Pick<SignalCandidate, "signal" | "statusLabel" | "facts" | "timeZone">,
  name: string,
  now: Date = new Date()
): { headline: string; detail: string } {
  const f = c.facts;
  const property = humanizeToken(String(f.property ?? "")).toLowerCase();
  // The owner's zone, for a date signal; UTC for the others, as before.
  const zone = timeZoneOr(c.timeZone);
  switch (c.signal) {
    case "late":
      return {
        headline: `${name} is late`,
        detail: `The ${property} was ${dateWords(f.date, zone)} and the status is still ${c.statusLabel}. Update it or move it on.`,
      };
    case "approaching": {
      // Whole calendar days from today to the due day, both in the owner's
      // zone (a date is its own day; a timestamp falls on a day there).
      const dueDay = dueDayIn(f.date, zone);
      const ahead = dueDay
        ? dayNumber(dueDay) - dayNumber(todayInTimeZone(zone, now))
        : 0;
      return {
        headline:
          ahead <= 0
            ? `${name} is due today`
            : ahead === 1
              ? `${name} is due tomorrow`
              : `${name} is due in ${days(ahead)}`,
        detail: `The ${property} is ${dateWords(f.date, zone)} and the status is still ${c.statusLabel}. Move it on before then.`,
      };
    }
    case "stuck":
      return {
        headline: `${name} has been in ${c.statusLabel} for ${days(Number(f.forDays))}`,
        detail: `This step usually moves on within ${days(Number(f.afterDays))}. Move it on, or pause it with a reason.`,
      };
    case "quiet":
      return resolveQuietSignalWords({
        name,
        days: Number(f.forDays),
        date: dateWords(f.since, zone),
        never: f.measuredOn !== "lastInteractionAt",
      });
    case "hold_review_due":
      return {
        headline: `${name} has been paused longer than planned`,
        detail: `Paused since ${dateWords(f.pausedSince, zone)}${f.holdReason ? `: ${String(f.holdReason)}` : ""}. Resume it, or note what it is still waiting on.`,
      };
    // Dev work (`dev-signals.ts`): the words lead with the WORK — the PR's
    // title, else the session's name — and say its `label` (`backend#539`,
    // `backend main`) after it; `name` is the session that owns it.
    case "pr_green_unmerged":
    case "pr_red_idle": {
      const stuck = Number(f.repoStuck);
      if (Number.isFinite(stuck) && stuck > 0) {
        // D-R2: the repo's PRs read as one signal.
        const labels = Array.isArray(f.repoStuckLabels)
          ? f.repoStuckLabels.map(String)
          : [];
        const more = stuck > labels.length ? ", …" : "";
        return {
          headline: `${repoName(String(f.repo ?? ""))}: ${stuck} PRs are stuck`,
          detail: `${labels.join(", ")}${more} have been green and not merged, or red with no push, for over ${days(Math.floor(WORK_CLOCK.stuck / DAY_MS))}. Open each one, or pause the ones that wait on purpose.`,
        };
      }
      const work = String(f.title ?? "").trim() || name;
      const elapsed = formatElapsed(String(f.since), now.getTime());
      return c.signal === "pr_green_unmerged"
        ? {
            headline: `${work} is green and not merged`,
            detail: `${String(f.label)} passed its checks and nothing has changed it for ${elapsed}. Find what holds the merge, or pause the session with a reason.`,
          }
        : {
            headline: `${work} has been red for ${elapsed} with no push`,
            detail: `${String(f.label)} is failing its own checks. Fix it and push once, or hand it over.`,
          };
    }
    case "main_red_unowned": {
      const culprit = f.culpritLabel
        ? String(f.culpritTitle ?? "").trim()
          ? `"${String(f.culpritTitle).trim()}" (${String(f.culpritLabel)})`
          : String(f.culpritLabel)
        : null;
      return {
        headline: `${String(f.label)} has been red for ${formatElapsed(String(f.since), now.getTime())} and nobody owns the fix`,
        detail: `${culprit ? `It turned red with ${culprit}` : "It turned red"}${f.reason ? `: ${String(f.reason)}` : ""}. Ask an agent to fix it, or revert the change that broke it.`,
      };
    }
  }
}

// ── Raising ─────────────────────────────────────────────────────────────────

/** Each subject's registry type and source — `type:` written out for the producer scan. */
const SIGNAL_NOTIFICATION = {
  entity: { type: "entity.signal", sourceType: "entity" },
  track: { type: "track.signal", sourceType: "track" },
  focus_session: { type: "session.signal", sourceType: "session" },
} as const satisfies Record<
  SignalSubjectType,
  { type: string; sourceType: string }
>;

export interface StatusWatcherResult {
  /** Open episodes seen this tick, new or not (a `quiet` one: only when new). */
  noticed: number;
  /** Episodes raised this tick. */
  raised: number;
  /** Silences too old to tell, claimed without an event (`claimOldSilences`). */
  oldSilences: number;
  /** Raised with nobody to tell. */
  unowned: number;
  /** Dev signals that name no session to raise on (a red main's culprit unknown). */
  unrouted: number;
  /** Wait episodes opened and closed this tick (null: their write failed). */
  waitEpisodes: { opened: number; closed: number; unread: number } | null;
}

/** One tick. A read that fails is logged and skipped, never the whole tick. */
export async function runStatusWatcher(
  now: Date = new Date()
): Promise<StatusWatcherResult> {
  const read = (what: string, p: Promise<SignalCandidate[]>) =>
    p.catch((err) => {
      logger.error(
        { err },
        `status watcher: ${what} could not be read — their signals wait for the next tick`
      );
      return [] as SignalCandidate[];
    });
  const dev = { unrouted: 0 };
  const noticed = [
    ...(await read("lifecycles", lifecycleCandidates(now))),
    ...(await read("holds", holdCandidates(now))),
    ...(await read("dev work", devCandidates(now, dev))),
  ];
  // Wait episodes first: a failure there is logged, never the signals'.
  const waitEpisodes = await syncWaitEpisodesTick(
    now,
    // A silence is not a wait: it opens no episode.
    noticed
      .filter((c) => c.signal !== "quiet")
      .map((c) => ({
        subjectType: c.subjectType,
        subjectId: c.subjectId,
        facetId: c.facetId,
      }))
  ).catch((err) => {
    logger.error(
      { err },
      "status watcher: wait episodes could not be written — they catch up on the next tick"
    );
    return null;
  });
  const notRaised = await notRaisedYet(
    noticed.map((c) => ({
      subjectType: c.subjectType,
      subjectId: c.facetId ?? c.subjectId,
      signal: c.signal,
      episodeKey: c.episodeKey,
      candidate: c,
    }))
  );
  const result: StatusWatcherResult = {
    noticed: noticed.length,
    raised: 0,
    oldSilences: 0,
    unowned: 0,
    unrouted: dev.unrouted,
    waitEpisodes,
  };
  const old = notRaised.filter((e) => isOldSilence(e.candidate, now));
  const open = notRaised.filter((e) => !isOldSilence(e.candidate, now));
  result.oldSilences = await claimOldSilences(old);
  if (open.length === 0) return result;
  oneDevPushPerRepo(open.map((e) => e.candidate));

  // In chunks, so every `IN (…)` list downstream stays bounded.
  for (const part of chunks(open)) {
    const fresh = part.map((e) => e.candidate);
    const places = await resolvePlaces(fresh);
    const recipients = await recipientsOf(fresh, places);
    for (const episode of part) {
      const c = episode.candidate;
      const place = places.get(keyOf(c));
      if (!place) continue; // deleted since it was read
      const ownerId = recipients.get(keyOf(c)) ?? null;
      try {
        if (!(await raise(episode, place, ownerId, now))) continue;
        result.raised++;
        if (!ownerId) result.unowned++;
      } catch (err) {
        logger.warn(
          {
            err,
            signal: c.signal,
            subjectType: c.subjectType,
            subjectId: c.subjectId,
          },
          "status signal not raised: nothing was claimed, so the next tick raises it"
        );
      }
    }
  }
  if (result.raised > 0) logger.info(result, "Status signals raised");
  return result;
}

type OpenEpisode = StatusSignalEpisode & { candidate: SignalCandidate };

/**
 * A silence whose limit passed over a day before this tick: the backlog a new
 * rule finds, a thing moved into a ruled step long after its last exchange, or
 * a pod that was off. The rule a record's date follows (`date_reached`).
 */
const isOldSilence = (c: SignalCandidate, now: Date) =>
  c.signal === "quiet" &&
  now.getTime() - Date.parse(c.beganAt) > SIGNAL_BACKLOG_AFTER_MS;

/**
 * Claim the old silences with no event and no notice, so none is ever told
 * late. The next exchange opens a new silence, counted as any other. A failure
 * is logged: nothing is told, and the next tick claims them.
 */
async function claimOldSilences(old: readonly OpenEpisode[]): Promise<number> {
  if (old.length === 0) return 0;
  try {
    const claimed = await claimStatusSignals(db, old);
    logger.info({ claimed: claimed.length }, "Old silences claimed, not told");
    return claimed.length;
  } catch (err) {
    logger.error({ err }, "status watcher: old silences could not be claimed");
    return 0;
  }
}

/** The episodes nobody raised yet (a read: {@link raise} makes the claim). */
async function notRaisedYet(
  episodes: readonly OpenEpisode[]
): Promise<OpenEpisode[]> {
  const key = (e: StatusSignalEpisode) =>
    JSON.stringify([e.subjectType, e.subjectId, e.signal, e.episodeKey]);
  const open = new Map(episodes.map((e) => [key(e), e]));
  for (const part of chunks([...open.values()])) {
    const raised = await db
      .select({
        subjectType: statusSignalRaised.subjectType,
        subjectId: statusSignalRaised.subjectId,
        signal: statusSignalRaised.signal,
        episodeKey: statusSignalRaised.episodeKey,
      })
      .from(statusSignalRaised)
      .where(
        inArray(statusSignalRaised.subjectId, [
          ...new Set(part.map((e) => e.subjectId)),
        ])
      );
    for (const e of raised) open.delete(key(e));
  }
  return [...open.values()];
}

/**
 * Claim the episode and owe its fact in ONE transaction, then deliver it and
 * tell the owner. False: another tick claimed it first. A throw means nothing
 * was claimed and nothing owed.
 */
async function raise(
  episode: OpenEpisode,
  place: Place,
  ownerId: string | null,
  now: Date
): Promise<boolean> {
  const c = episode.candidate;
  const workspaceId = place.workspaceId ?? c.workspaceId ?? null;
  // The person the event is about: who is told, else the thing's holder
  // (possibly an agent). `source: "system"` records that the watcher raised it.
  const userId = ownerId ?? place.holderId;
  // The words travel with the event: the session feed (`signal_raised`)
  // hands them to the agent as the person reads them.
  const words = signalWords(c, place.name, now);
  const data = {
    signal: c.signal,
    subjectType: c.subjectType,
    subjectId: c.subjectId,
    facetId: c.facetId,
    role: c.role,
    lifecycleProfile: c.role ?? place.profileSlug,
    status: c.status,
    category: c.category,
    ownerId,
    projectId: place.projectId,
    trackId: place.trackId,
    beganAt: c.beganAt,
    ...c.facts,
    headline: words.headline,
    detail: words.detail,
  };
  const owed = await db.transaction(async (tx) => {
    const claimed = await claimStatusSignals(tx as unknown as typeof db, [
      episode,
    ]);
    if (claimed.length === 0) return null;
    return oweEvent(tx, {
      subjectType:
        c.subjectType === "entity"
          ? "entity"
          : c.subjectType === "track"
            ? "track"
            : "focus_session",
      action: "signal",
      subjectId: c.subjectId,
      userId,
      workspaceId,
      source: "system",
      at: now,
      data: { ...data, profileSlug: place.profileSlug },
      delivery: "full",
    });
  });
  if (!owed) return false;
  await dispatchOwed(owed);
  // Realtime: `status:signal:raised` to each user who may read this status
  // (statusOf's floor, `status-realtime.ts`). Fire-and-forget; never throws.
  void pushStatusSignal({
    signal: c.signal,
    subjectType: c.subjectType,
    subjectId: c.subjectId,
    facetId: c.facetId,
    role: c.role,
    beganAt: c.beganAt,
    raisedAt: now,
  });
  // A dev signal's first raise is the agent's (the feed above): no person.
  if (!ownerId || c.agentOnly) return true;
  // The notice names the record: not for somebody whose team role (0597) does
  // not read it. The signal stays raised for whoever does.
  if (
    c.subjectType === "entity" &&
    !(await canRead(userPrincipal(ownerId), {
      table: entities,
      id: c.subjectId,
    }))
  )
    return true;
  const { type, sourceType } = SIGNAL_NOTIFICATION[c.subjectType];
  // `create` logs its own failures and does not throw: a lost notification is
  // logged there, and not retried (the episode is raised).
  await NotificationService.create({
    type,
    userId: ownerId,
    workspaceId,
    sourceType,
    sourceId: c.subjectId,
    // One needs-you row per signal and kind of thing ("and 4 more like it").
    groupKey:
      c.groupKey ??
      `status-signal:${c.signal}:${c.role ?? place.profileSlug ?? c.subjectType}`,
    inAppOnly:
      c.inAppOnly === true ||
      now.getTime() - Date.parse(c.beganAt) > SIGNAL_BACKLOG_AFTER_MS,
    data: words,
  });
  return true;
}
