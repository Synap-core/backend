/**
 * readPullRequestStates — THE read of what the pod knows about pull requests:
 * the dev-loop facts it recorded (`dev.pr_*`, `dev.merge_queued`,
 * `ci.started` / `ci.finished`, `dev.deployed`),
 * under the reader's event floor (`eventVisibleWhere`), folded by the ONE rule
 * (`foldPullRequestState`, `@synap-core/types`).
 *
 * A PR with no recorded fact is ABSENT from the map (an older pod, a repo with
 * no producer): the caller draws nothing, never a guessed "Open". A failed
 * read THROWS, so the caller can say `unavailable` instead of absent.
 *
 * Two queries, both bounded by the PRs asked about: the PR facts (a merge
 * queue entry is one: it names repo and number) first, then
 * the CI runs and deploys that can only be matched once the PR's head and
 * merge shas are known. A deploy is read when it names a merge sha, or, once
 * some PR merged, when it is a build of one of the PRs' repos that says when
 * its commit was made (`builtAt`): the fold decides which merges it contains.
 *
 * The second query is BOUNDED IN TIME (`FOLLOW_UP_LEAD_MS` before the asked
 * PRs' earliest fact), so the `events` hypertable plans and scans only the
 * chunks that can hold those runs and deploys, never every week since the
 * pod began. The FIRST query is bounded too, always: `since` is required
 * (finding bd8582d0: the reads that left it unset were 109,185 calls and
 * 3,564 s over 7-14 Dec 2026, 1.2% of database time, each also planning
 * every chunk). A reader derives it from when the asking sessions began
 * ({@link prFactsSinceFor}), or, asking about PRs no session names, from
 * {@link prFactsSinceUnanchored}. Both read only the
 * JSON keys the fold uses ({@link FACT_DATA}), never the whole payload. A read
 * in flight answers any later read of the same floor that asks a SUBSET of its
 * PRs with a bound no earlier than its own (one read per request, however
 * many sections ask).
 *
 * LIVE ON THIS POD (`liveOnPod`): when a PR of the repo this pod's build was
 * made from merged, a third query runs beside the second: the producer's
 * newest measure of that repo's live build (the `live` part of its newest
 * `dev.repo_snapshot`, projected, from the last {@link LIVE_BUILD_LOOKBACK_MS}),
 * which the fold compares with the build this process runs
 * ({@link runningBuild}). An image that names no repo (built from source:
 * `synap` passes `GIT_SHA` only) reads the newest measure that saw its sha on
 * a pod instead, which names the repo. That read failing leaves `liveOnPod`
 * null with `liveOnPodUnknown: "no_measure"`, never false, and never fails the
 * PR states.
 */

import {
  DEV_LOOP_EVENT_TYPES,
  foldPullRequestState,
  pullRequestKey,
  type DevLoopEventRowLike,
  type PullRequestRef,
  type PullRequestStateFacts,
} from "@synap-core/types";
import { createLogger } from "@synap-core/core";
import {
  actingTrustWhere,
  db,
  DEV_SHA_KEY_LENGTH,
  devPrKeyOf,
  devRunPrKeyOf,
  devSha7Of,
  events,
  podRecordedWhere,
  repoState,
} from "@synap/database";
import { readEvents } from "@synap/database/read-events";
import type { LiveBuildMeasure, RunningBuild } from "@synap-core/types";
import { and, desc, eq, inArray, or, sql, type SQL } from "drizzle-orm";

import {
  eventVisibleWhere,
  type EventReader,
} from "../../access/event-visibility.js";
import { SESSION_READ_JOIN_MAX_MS } from "../focus-sessions/session-read-flight.js";

export { pullRequestKey };

const logger = createLogger({ module: "live-on-pod" });

/**
 * The build this process runs, as its image stamps it (deploy/Dockerfile:
 * `SYNAP_GIT_SHA`, `SYNAP_GIT_REPO`); `null` for what it does not say (a
 * local run, an older image).
 */
export function runningBuild(): RunningBuild {
  return {
    sha: process.env.SYNAP_GIT_SHA?.trim() || null,
    repo: process.env.SYNAP_GIT_REPO?.trim() || null,
  };
}

/**
 * How old the producer's newest measure of the live build may be. It posts
 * every few minutes while anything changes; a measure older than this is not
 * read (the mark is then null, not measured).
 */
export const LIVE_BUILD_LOOKBACK_MS = 24 * 60 * 60 * 1000;

export interface StatesReadOptions {
  /** The build to answer `liveOnPod` for; default: this process's. */
  runningBuild?: RunningBuild;
  /** The clock the measure's lookback is judged against (default: now). */
  now?: Date;
  /**
   * The earliest moment a fact of the asked PRs can be recorded
   * ({@link prFactsSinceFor} over the sessions that recorded them, or
   * {@link prFactsSinceUnanchored}). Required: a constant lower bound, so the
   * hypertable plans and scans only the chunks from it on.
   */
  since: Date;
  /** Read only the facts the pod may grade a check on (`podRecordedWhere`). */
  podRecorded?: boolean;
}

const PR_TYPES = [
  DEV_LOOP_EVENT_TYPES.prOpened,
  DEV_LOOP_EVENT_TYPES.prMerged,
  DEV_LOOP_EVENT_TYPES.prClosed,
  DEV_LOOP_EVENT_TYPES.mergeQueued,
];

/** A run's start and its end: the fold pairs them per workflow. */
const CI_TYPES = [
  DEV_LOOP_EVENT_TYPES.ciStarted,
  DEV_LOOP_EVENT_TYPES.ciFinished,
];

/**
 * How long before a PR's earliest recorded fact one of its CI runs or deploys
 * can be recorded. A run on the head sha may precede `dev.pr_opened` (the
 * branch's own CI); a deploy's timestamp may precede its `builtAt` and the
 * merge fact by hours. Measured on the founder's pod (2026-11-26, 1121 PRs
 * with CI): the longest lead was 1 day 20 h, none over 7 days. The fold reads
 * nothing older, so this bound changes no state; it lets the hypertable skip
 * every older chunk (planning 19 ms → 1 ms, execution 49 ms → 15 ms).
 */
export const FOLLOW_UP_LEAD_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * How long before the session that records a PR the PR's first fact can be
 * recorded. Measured on the founder's pod (2026-12-04, every session outcome
 * naming a PR, 1,839 with a recorded fact): the earliest first fact was 3.03
 * days before its session began, none over 7 days. A session records the PR
 * it opens or works, so its facts follow the session's start by design; the
 * lead covers a PR adopted a few days after it was opened.
 */
export const PR_FACT_LEAD_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * How far back the facts of a PR that no session anchors are read: the open
 * and merged PRs of a repo snapshot (`work-release`), or a session whose start
 * is unknown. Measured on the founder's pod (14 Dec 2026, the newest snapshot
 * of each repo): the oldest open PR's first fact was 35 days old (37 open
 * PRs, 7 merged today). A PR whose first fact is older than this reads as
 * unrecorded (absent), never as another state.
 */
export const PR_FACT_UNANCHORED_LOOKBACK_MS = 90 * 24 * 60 * 60 * 1000;

/** The `since` of a read of PRs no session start anchors. */
export function prFactsSinceUnanchored(now: Date = new Date()): Date {
  return new Date(now.getTime() - PR_FACT_UNANCHORED_LOOKBACK_MS);
}

/**
 * The `since` of a PR-state read asked for these sessions' PRs: the earliest
 * session's start less {@link PR_FACT_LEAD_MS}. A start that is unknown (none
 * on a stored session: `created_at` is NOT NULL) counts as
 * {@link prFactsSinceUnanchored}, so the read is still bounded and a missing
 * date never cuts a recent PR's facts.
 */
export function prFactsSinceFor(
  createdAts: ReadonlyArray<Date | string | null | undefined>,
  now: Date = new Date()
): Date {
  let earliest = Infinity;
  for (const c of createdAts) {
    const t = c ? new Date(c).getTime() - PR_FACT_LEAD_MS : NaN;
    earliest = Math.min(
      earliest,
      Number.isFinite(t) ? t : prFactsSinceUnanchored(now).getTime()
    );
  }
  return Number.isFinite(earliest)
    ? new Date(earliest)
    : prFactsSinceUnanchored(now);
}

/**
 * Shas are matched on their first 7 characters in SQL, exactly in the fold:
 * the length the sha index (0522, `devSha7Of`) is built on.
 */
const SHORT = DEV_SHA_KEY_LENGTH;

function shortSha(sha: unknown): string | null {
  return typeof sha === "string" && sha.length >= SHORT
    ? sha.slice(0, SHORT).toLowerCase()
    : null;
}

const repoOf = sql<string>`lower(${events.data}->>'repo')`;

/**
 * The keys of a dev-loop fact the fold reads (`foldPullRequestState`: a PR
 * fact's repo, number, sha and intoDefault; a CI run's repo, sha, pr,
 * workflow and status; a deploy's repo, sha and builtAt). A `dev.pr_opened`
 * carries the PR's whole body (~3 KB); a page asks ~3,000 facts, so the read
 * projects these keys and never ships the payload.
 */
export const FACT_DATA = [
  "repo",
  "number",
  "sha",
  "intoDefault",
  "pr",
  "workflow",
  "status",
  "builtAt",
] as const;

const FACT_SELECT = {
  type: events.type,
  timestamp: events.timestamp,
  data: sql<unknown>`jsonb_strip_nulls(jsonb_build_object(${sql.join(
    FACT_DATA.map(
      (k) => sql`${sql.raw(`'${k}'`)}, ${events.data}->${sql.raw(`'${k}'`)}`
    ),
    sql`, `
  )}))`,
};

/** The PR facts (`dev.pr_*`, `dev.merge_queued`) of these PRs, under `visible`. */
async function readPullRequestFactRows(
  /** The asked PRs' keys (`pullRequestKey`): the index key, verbatim. */
  keys: readonly string[],
  visible: SQL,
  database: typeof db,
  since: Date
): Promise<DevLoopEventRowLike[]> {
  return readEvents({ types: PR_TYPES, since }, (ev) =>
    database
      .select(FACT_SELECT)
      .from(ev.from)
      .where(
        and(
          ev.where,
          // ONE key per row matched against the asked keys, not one OR arm
          // per PR: with N PRs the arms re-read the row's JSON 2N times
          // (work-release asks ~60). Same match: lowercased repo and number,
          // NULL matches none (a repo name cannot hold `#`). The key is
          // `idx_events_dev_pr_key`'s expression (0522): the read probes the
          // asked PRs' rows, never every fact of these types (finding 274f6225).
          inArray(devPrKeyOf(ev.c.data), [...keys]),
          // An ASSERTED fact (a source holding only a shared secret) is not a
          // merge, a queue entry or a close the pod reads: not in a deploy,
          // not in a display, not in an agent's brief. It is the accept
          // proposal's to settle (`accept-unverified-fact.ts`). Allow-list.
          actingTrustWhere(ev.c.data),
          visible
        )
      )
  );
}

/** One read running now: the PRs it asks, its bound, and its answer. */
interface RunningRead {
  prs: ReadonlySet<string>;
  /** Its `since` in ms. */
  since: number;
  /** When it began: a read that never settles is not joined for ever. */
  startedAt: number;
  answer: Promise<Map<string, PullRequestStateFacts>>;
}

/**
 * Reads running now, per database and per reader floor. The needs-you and
 * session pages ask the same PRs from several requests at once (measured on
 * the founder's pod, 2026-11-26: 51 of 85 reads of one 12-PR set started
 * while an identical one was running), and one work graph asks its PRs from
 * four sections (the next move, the open-PR count, the holder's waits, the
 * PR nodes). A read joins a running one of the same floor that asks every PR
 * it asks, bounded no later than it (`since`): the fold of a PR reads only
 * that PR's facts, which the running read holds, so the answer is the same.
 * Once a read settles its entry is gone, so nothing is cached past the read
 * itself and a later call reads again.
 */
const inFlight = new WeakMap<object, Map<string, RunningRead[]>>();

export async function readPullRequestStates(
  refs: readonly PullRequestRef[],
  reader: EventReader,
  database: typeof db = db,
  options: StatesReadOptions
): Promise<Map<string, PullRequestStateFacts>> {
  const unique = new Map(refs.map((r) => [pullRequestKey(r), r]));
  if (unique.size === 0) return new Map();
  const build = options.runningBuild ?? runningBuild();
  const now = options.now ?? new Date();
  const since = options.since.getTime();
  const floor = JSON.stringify({
    build,
    podRecorded: options.podRecorded === true,
    userId: reader.userId,
    roster: reader.roster,
    // `undefined` (every event) and `null` (personal only) are two lenses.
    lens: reader.lens === undefined ? { all: true } : reader.lens,
  });
  const byFloor = inFlight.get(database) ?? new Map<string, RunningRead[]>();
  inFlight.set(database, byFloor);
  const running = (byFloor.get(floor) ?? []).filter(
    (r) => Date.now() - r.startedAt <= SESSION_READ_JOIN_MAX_MS
  );
  let read = running.find(
    (r) => r.since <= since && [...unique.keys()].every((k) => r.prs.has(k))
  );
  if (!read) {
    const entry: RunningRead = {
      prs: new Set(unique.keys()),
      since,
      startedAt: Date.now(),
      answer: readStates(
        unique,
        reader,
        database,
        build,
        now,
        options.since,
        options.podRecorded === true
      ).finally(() => {
        const left = (byFloor.get(floor) ?? []).filter((r) => r !== entry);
        if (left.length) byFloor.set(floor, left);
        else byFloor.delete(floor);
      }),
    };
    byFloor.set(floor, [...running, entry]);
    read = entry;
  }
  // Each caller gets its own map, of the PRs it asked: one caller's edits
  // never reach another.
  const all = await read.answer;
  const out = new Map<string, PullRequestStateFacts>();
  for (const k of unique.keys()) {
    const facts = all.get(k);
    if (facts) out.set(k, facts);
  }
  return out;
}

async function readStates(
  unique: ReadonlyMap<string, PullRequestRef>,
  reader: EventReader,
  database: typeof db,
  build: RunningBuild,
  now: Date,
  since: Date,
  podRecorded: boolean
): Promise<Map<string, PullRequestStateFacts>> {
  const out = new Map<string, PullRequestStateFacts>();
  const floor = eventVisibleWhere(reader);
  const visible = podRecorded
    ? and(floor, podRecordedWhere(events.data))!
    : floor;

  const prRows = await readPullRequestFactRows(
    [...unique.keys()],
    visible,
    database,
    since
  );
  if (prRows.length === 0) return out;

  const repos = [
    ...new Set([...unique.values()].map((r) => r.repo.toLowerCase())),
  ];
  const headShas = new Set<string>();
  const mergeShas = new Set<string>();
  /** Repos (lowercased) with a merge among the asked PRs. */
  const mergedRepos = new Set<string>();
  for (const row of prRows) {
    const data = row.data as { sha?: unknown; repo?: unknown } | null;
    const sha = shortSha(data?.sha);
    if (row.type === DEV_LOOP_EVENT_TYPES.prMerged) {
      if (typeof data?.repo === "string") {
        mergedRepos.add(data.repo.toLowerCase());
      }
      if (sha) mergeShas.add(sha);
    } else if (sha && row.type === DEV_LOOP_EVENT_TYPES.prOpened) {
      headShas.add(sha);
    }
  }
  const merged = mergedRepos.size > 0;

  // A run of an asked PR: it names the PR (repo and number, the key of
  // `idx_events_dev_run_pr_key`), or it ran on the PR's head sha in its repo
  // (`idx_events_dev_sha7`). Each arm probes its index (0522); the fold
  // keeps the same runs (same repo, and the PR's number or a head sha).
  const ciMatch: SQL[] = [
    inArray(devRunPrKeyOf(events.data), [...unique.keys()]),
  ];
  if (headShas.size > 0) {
    ciMatch.push(
      and(
        inArray(repoOf, repos),
        inArray(devSha7Of(events.data), [...headShas])
      )!
    );
  }
  const followUps: SQL[] = [
    and(inArray(events.type, CI_TYPES), or(...ciMatch))!,
  ];
  if (merged) {
    const deployMatch: SQL[] = [
      and(inArray(repoOf, repos), sql`${events.data}->>'builtAt' is not null`)!,
    ];
    if (mergeShas.size > 0) {
      deployMatch.push(inArray(devSha7Of(events.data), [...mergeShas]));
    }
    followUps.push(
      and(
        sql`${events.type} = ${DEV_LOOP_EVENT_TYPES.deployed}`,
        or(...deployMatch)
      )!
    );
  }
  // No run or deploy of these PRs is recorded long before their first fact
  // (`FOLLOW_UP_LEAD_MS`): the bound lets the hypertable skip older chunks.
  const firstFactAt = prRows.reduce(
    (min, row) => Math.min(min, new Date(row.timestamp).getTime()),
    Infinity
  );
  const followUpSince = new Date(firstFactAt - FOLLOW_UP_LEAD_MS);
  // The live build is measured only when a merge can carry the mark: a PR of
  // the repo the image names, or, when it names none (a build from source),
  // any merge: the measure that saw this very sha then names the repo.
  const builtFrom = build.repo?.toLowerCase();
  const builtSha = build.sha;
  const measureBy: LiveBuildMatch | null =
    builtSha === null
      ? null
      : builtFrom !== undefined
        ? mergedRepos.has(builtFrom)
          ? { repo: builtFrom }
          : null
        : merged
          ? { sha: builtSha }
          : null;
  const [laterRows, liveBuild] = await Promise.all([
    readEvents({ since: followUpSince }, (ev) =>
      database
        .select(FACT_SELECT)
        .from(ev.from)
        .where(and(ev.where, or(...followUps), visible))
    ),
    measureBy
      ? readLiveBuild(measureBy, visible, podRecorded, now, database)
      : Promise.resolve(null),
  ]);

  const rows = [...prRows, ...laterRows];
  for (const [key, ref] of unique) {
    const facts = foldPullRequestState(ref, rows, {
      runningBuild: build,
      liveBuild,
    });
    if (facts) out.set(key, facts);
  }
  return out;
}

/** Which measure to read: of a repo, or the one that saw a build sha on a pod. */
type LiveBuildMatch = { repo: string } | { sha: string };

/**
 * The producer's newest measure of a live build: its newest snapshot's
 * `repo`, `observedAt` and `live`, projected (never the whole payload), under
 * the reader's floor, from the last {@link LIVE_BUILD_LOOKBACK_MS}: of the
 * stamped repo, or (an image that names no repo) the newest whose `live` is
 * this sha on a pod. `null` when none was recorded, or the read FAILED
 * (logged): the fold then says `liveOnPod: null`, `no_measure`.
 *
 * Of a repo, it reads the repo's projection (`repo_state`, 0548: the newest
 * snapshot per repo, writer, space and session, the columns the floor reads)
 * joined to its event by (id, timestamp) inside the lookback: every event of
 * a key is visible or none is, so the newest visible pointer is the newest
 * visible snapshot, as the log answers (MEASURED on the founder's pod, 19 Dec
 * 2026, read-only: the log scan 0.6-3.9 ms with 8-20 ms planning, the join
 * 0.24 ms with 1.4-6.8 ms planning). `podRecorded` is a floor on each event's
 * own trust, which a key's events do not share: the newest pointer may fail
 * it while an older snapshot passes, so it reads the log. Of a sha, it reads the log: the sha is
 * no key of the projection, and an OLDER snapshot of a key may be the newest
 * that saw it (a pod measured on several builds in one day).
 */
async function readLiveBuild(
  match: LiveBuildMatch,
  visible: SQL,
  podRecorded: boolean,
  now: Date,
  database: typeof db
): Promise<LiveBuildMeasure | null> {
  const lookback = {
    types: [DEV_LOOP_EVENT_TYPES.repoSnapshot],
    since: new Date(now.getTime() - LIVE_BUILD_LOOKBACK_MS),
  };
  const measure = {
    repo: sql<unknown>`${events.data}->>'repo'`,
    observedAt: sql<unknown>`${events.data}->>'observedAt'`,
    live: sql<unknown>`${events.data}->'live'`,
  };
  try {
    const [row] = await readEvents(lookback, (ev) =>
      "repo" in match && !podRecorded
        ? database
            .select(measure)
            .from(repoState)
            .innerJoin(
              ev.from,
              and(
                eq(ev.c.id, repoState.eventId),
                eq(ev.c.timestamp, repoState.eventAt)
              )
            )
            .where(and(eq(repoState.repo, match.repo), ev.where, visible))
            .orderBy(desc(ev.c.timestamp), desc(ev.c.id))
            .limit(1)
        : database
            .select(measure)
            .from(ev.from)
            .where(
              and(
                ev.where,
                ...("repo" in match
                  ? [sql`lower(${ev.c.data}->>'repo') = ${match.repo}`]
                  : [
                      sql`${ev.c.data}->'live'->>'kind' = 'pod'`,
                      sql`lower(left(${ev.c.data}->'live'->>'sha', ${SHORT})) = ${match.sha
                        .slice(0, SHORT)
                        .toLowerCase()}`,
                    ]),
                visible
              )
            )
            .orderBy(desc(ev.c.timestamp))
            .limit(1)
    );
    return row ? liveBuildOf(row.repo, row.observedAt, row.live) : null;
  } catch (err) {
    logger.warn({ err, match }, "the live build measure could not be read");
    return null;
  }
}

/** A commit sha as the producer writes it (a prefix never shorter than 7). */
const SHA_RE = /^[0-9a-f]{7,40}$/i;

/**
 * A recorded `live` part, read defensively; null when it names no build. A
 * list holding anything but shas is not a complete list: it is dropped.
 */
function liveBuildOf(
  repo: unknown,
  observedAt: unknown,
  live: unknown
): LiveBuildMeasure | null {
  if (
    typeof repo !== "string" ||
    typeof observedAt !== "string" ||
    !live ||
    typeof live !== "object"
  ) {
    return null;
  }
  const l = live as Record<string, unknown>;
  if (typeof l.kind !== "string") return null;
  const listed = l.notLive;
  const notLive =
    Array.isArray(listed) &&
    listed.every((s) => typeof s === "string" && SHA_RE.test(s))
      ? (listed as string[])
      : undefined;
  return {
    repo,
    observedAt,
    kind: l.kind,
    sha: typeof l.sha === "string" ? l.sha : null,
    ...(notLive ? { notLive } : {}),
  };
}

/**
 * The PRs among `refs` that ONE deploy contains — the fold's own `deployed`
 * (`foldPullRequestState`: the PR merged, and the deploy is a build of its
 * repo made at or after the merge, or names the merge commit), read over the
 * PRs' recorded facts and this deploy alone. One derivation: never a second
 * containment check. Used to name, on a `dev.deployed` fact, the sessions
 * whose PR the build carries (`pr-session-resolver.ts` `sessionsInDeploy`).
 * A failed read THROWS.
 */
export async function pullRequestsInDeploy(
  refs: readonly PullRequestRef[],
  deploy: DevLoopEventRowLike,
  reader: EventReader,
  database: typeof db = db
): Promise<PullRequestRef[]> {
  const unique = new Map(refs.map((r) => [pullRequestKey(r), r]));
  if (unique.size === 0 || deploy.type !== DEV_LOOP_EVENT_TYPES.deployed) {
    return [];
  }
  // A deploy carries merges made before it: the PRs' facts are read over the
  // unanchored lookback before the deploy (no session start anchors them).
  const prRows = await readPullRequestFactRows(
    [...unique.keys()],
    eventVisibleWhere(reader),
    database,
    prFactsSinceUnanchored(new Date(deploy.timestamp))
  );
  if (prRows.length === 0) return [];
  const rows = [...prRows, deploy];
  return [...unique.values()].filter(
    (ref) => foldPullRequestState(ref, rows)?.deployed === true
  );
}
