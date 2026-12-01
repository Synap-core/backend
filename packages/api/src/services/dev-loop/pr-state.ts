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
 * pod began. Identical reads in flight at once share one pair of queries.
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
import { db, events } from "@synap/database";
import type { LiveBuildMeasure, RunningBuild } from "@synap-core/types";
import { and, desc, eq, gte, inArray, or, sql, type SQL } from "drizzle-orm";

import {
  eventVisibleWhere,
  type EventReader,
} from "../../access/event-visibility.js";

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

/** Shas are matched on their first 7 characters in SQL, exactly in the fold. */
const SHORT = 7;

function shortSha(sha: unknown): string | null {
  return typeof sha === "string" && sha.length >= SHORT
    ? sha.slice(0, SHORT).toLowerCase()
    : null;
}

const repoOf = sql<string>`lower(${events.data}->>'repo')`;

const FACT_SELECT = {
  type: events.type,
  timestamp: events.timestamp,
  data: events.data,
};

/** The PR facts (`dev.pr_*`, `dev.merge_queued`) of these PRs, under `visible`. */
async function readPullRequestFactRows(
  refs: readonly PullRequestRef[],
  visible: SQL,
  database: typeof db
): Promise<DevLoopEventRowLike[]> {
  return database
    .select(FACT_SELECT)
    .from(events)
    .where(
      and(
        inArray(events.type, PR_TYPES),
        // ONE key per row matched against the asked keys, not one OR arm per
        // PR: with N PRs the arms re-read the row's JSON 2N times (work-release
        // asks ~60). Same match: lowercased repo and number, NULL matches none
        // (a repo name cannot hold `#`).
        inArray(
          sql`${repoOf} || '#' || (${events.data}->>'number')`,
          refs.map((r) => `${r.repo.toLowerCase()}#${r.number}`)
        ),
        visible
      )
    );
}
const shaOf = sql<string>`lower(left(${events.data}->>'sha', ${SHORT}))`;

/**
 * Reads running now, per database and per (reader floor, asked PRs). The
 * needs-you and session pages ask the same PRs from several requests at once
 * (measured on the founder's pod, 2026-11-26: 51 of 85 reads of one 12-PR set
 * started while an identical one was running). A joiner gets the running
 * read's answer; once it settles the entry is gone, so nothing is cached
 * past the read itself and a later call reads again.
 */
const inFlight = new WeakMap<
  object,
  Map<string, Promise<Map<string, PullRequestStateFacts>>>
>();

export async function readPullRequestStates(
  refs: readonly PullRequestRef[],
  reader: EventReader,
  database: typeof db = db,
  options: StatesReadOptions = {}
): Promise<Map<string, PullRequestStateFacts>> {
  const unique = new Map(refs.map((r) => [pullRequestKey(r), r]));
  if (unique.size === 0) return new Map();
  const build = options.runningBuild ?? runningBuild();
  const now = options.now ?? new Date();
  const key = JSON.stringify({
    build,
    userId: reader.userId,
    roster: reader.roster,
    // `undefined` (every event) and `null` (personal only) are two lenses.
    lens: reader.lens === undefined ? { all: true } : reader.lens,
    prs: [...unique.keys()].sort(),
  });
  let running = inFlight.get(database);
  if (!running) {
    running = new Map();
    inFlight.set(database, running);
  }
  let read = running.get(key);
  if (!read) {
    const reads = running;
    read = readStates(unique, reader, database, build, now).finally(() => {
      reads.delete(key);
    });
    running.set(key, read);
  }
  // Each caller gets its own map: one caller's edits never reach another.
  return new Map(await read);
}

async function readStates(
  unique: ReadonlyMap<string, PullRequestRef>,
  reader: EventReader,
  database: typeof db,
  build: RunningBuild,
  now: Date
): Promise<Map<string, PullRequestStateFacts>> {
  const out = new Map<string, PullRequestStateFacts>();
  const visible = eventVisibleWhere(reader);

  const prRows = await readPullRequestFactRows(
    [...unique.values()],
    visible,
    database
  );
  if (prRows.length === 0) return out;

  const repos = [
    ...new Set([...unique.values()].map((r) => r.repo.toLowerCase())),
  ];
  const numbers = [
    ...new Set([...unique.values()].map((r) => String(r.number))),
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

  const ciMatch: SQL[] = [inArray(sql<string>`${events.data}->>'pr'`, numbers)];
  if (headShas.size > 0) ciMatch.push(inArray(shaOf, [...headShas]));
  const followUps: SQL[] = [
    and(
      inArray(events.type, CI_TYPES),
      inArray(repoOf, repos),
      or(...ciMatch)
    )!,
  ];
  if (merged) {
    const deployMatch: SQL[] = [
      and(inArray(repoOf, repos), sql`${events.data}->>'builtAt' is not null`)!,
    ];
    if (mergeShas.size > 0) deployMatch.push(inArray(shaOf, [...mergeShas]));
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
  const since = new Date(firstFactAt - FOLLOW_UP_LEAD_MS);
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
    database
      .select(FACT_SELECT)
      .from(events)
      .where(and(gte(events.timestamp, since), or(...followUps), visible)),
    measureBy
      ? readLiveBuild(measureBy, visible, now, database)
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
 */
async function readLiveBuild(
  match: LiveBuildMatch,
  visible: SQL,
  now: Date,
  database: typeof db
): Promise<LiveBuildMeasure | null> {
  const which =
    "repo" in match
      ? eq(repoOf, match.repo)
      : and(
          sql`${events.data}->'live'->>'kind' = 'pod'`,
          sql`lower(left(${events.data}->'live'->>'sha', ${SHORT})) = ${match.sha
            .slice(0, SHORT)
            .toLowerCase()}`
        );
  try {
    const [row] = await database
      .select({
        repo: sql<unknown>`${events.data}->>'repo'`,
        observedAt: sql<unknown>`${events.data}->>'observedAt'`,
        live: sql<unknown>`${events.data}->'live'`,
      })
      .from(events)
      .where(
        and(
          eq(events.type, DEV_LOOP_EVENT_TYPES.repoSnapshot),
          gte(
            events.timestamp,
            new Date(now.getTime() - LIVE_BUILD_LOOKBACK_MS)
          ),
          which,
          visible
        )
      )
      .orderBy(desc(events.timestamp))
      .limit(1);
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
  const prRows = await readPullRequestFactRows(
    [...unique.values()],
    eventVisibleWhere(reader),
    database
  );
  if (prRows.length === 0) return [];
  const rows = [...prRows, deploy];
  return [...unique.values()].filter(
    (ref) => foldPullRequestState(ref, rows)?.deployed === true
  );
}
