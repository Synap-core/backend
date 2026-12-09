/**
 * THE STATE OF A PULL REQUEST, as the pod knows it: folded from the dev-loop
 * facts it recorded (`dev.pr_opened` / `dev.pr_merged` / `dev.pr_closed`,
 * `dev.merge_queued`, `ci.started` / `ci.finished`, `dev.deployed`; the
 * contract is `./dev-loop.ts`). The pod
 * reads no GitHub of its own: what it knows is what a producer posted.
 *
 * PURE: the api reads the event rows (`services/dev-loop/pr-state.ts`), this
 * file decides what they say, so every surface that shows a PR row draws the
 * same state.
 *
 * What it never does:
 *  - guess a state with no fact: no PR event recorded → `null` (the reader
 *    draws nothing), never "Open";
 *  - say checks are running without a `ci.started` whose workflow has not
 *    finished on that sha since;
 *  - say "queued" for a PR that is not open, or that was (re)opened after it
 *    was queued. A DEQUEUE (removed from the queue, still open) is not a fact
 *    yet: such a PR reads as queued until it merges, closes or reopens;
 *  - say "not deployed": a build that does not show it contains the merge
 *    may still contain it. Deployed is stated when a deploy of the PR's repo
 *    was built from a commit made at or after the merge (`builtAt`), or
 *    names the PR's merge commit itself.
 *
 * `liveOnPod` is another fact: whether the build THIS pod runs contains the
 * merge (`liveOnPodOf`), measured from the producer's compare of that build
 * with main. It may say `false` (the compare lists the merge as missing), and
 * says `null` when it cannot be measured.
 */

import { record } from "./fact-record.js";
import {
  DEV_LOOP_EVENT_TYPES,
  ciVerdictOf,
  type CiFinishedStatus,
  type PullRequestRef,
  samePullRequest,
} from "./dev-loop.js";

/**
 * One spelling per PR, whatever the repo's case: `owner/name#n` — the key the
 * api's reader (`readPullRequestStates`) hands its facts back under.
 */
export function pullRequestKey(ref: PullRequestRef): string {
  return `${ref.repo.toLowerCase()}#${ref.number}`;
}

export const PULL_REQUEST_STATES = ["open", "merged", "closed"] as const;
export type PullRequestState = (typeof PULL_REQUEST_STATES)[number];

export const PULL_REQUEST_CHECKS = ["passed", "failed"] as const;
export type PullRequestChecks = (typeof PULL_REQUEST_CHECKS)[number];

/** What the recorded facts say about one PR. */
export interface PullRequestStateFacts {
  state: PullRequestState;
  /** The newest CI result on the PR's newest run sha; absent when none settles it. */
  checks?: PullRequestChecks;
  /** The sha `checks` is about — compare it with a newer head before trusting it. */
  checksOn?: string;
  /**
   * A check on `checksOn` is running: a `ci.started` with no later
   * `ci.finished` of its workflow on that sha. `checks` then holds a failure
   * already settled, never `passed`. Never `false`.
   */
  checksRunning?: true;
  /**
   * The PR is in its repository's merge queue: open, with a
   * `dev.merge_queued` at or after the fact that (re)opened it. Never `false`.
   */
  queued?: true;
  /**
   * A merge into the repository's default branch (the producer said so). Only
   * on `merged`; absent when the fact did not say (a stacked PR merged into
   * its parent branch is not on main).
   */
  intoDefault?: boolean;
  /**
   * A deploy contains the merge (built from a later commit of the repo, or
   * from the merge commit). Never `false`: see the file header.
   */
  deployed?: true;
  /**
   * The build THIS pod runs contains the merge (its merge commit is an
   * ancestor of the running build): a DERIVED mark, never a lifecycle step.
   * `true` / `false` only when measured, `null` when it cannot be told, and
   * then `liveOnPodUnknown` says why. On a PR merged into the default branch
   * of the repo the pod's build was made from (its stamped `repo`, else the
   * repo of the producer's measure that saw this very build); when neither
   * names the repo, on every such PR, as `null`. Absent only where it does
   * not apply: not merged into the default branch, a PR of another repo than
   * the pod's, or a reader that passed no running build. See
   * {@link liveOnPodOf}.
   */
  liveOnPod?: boolean | null;
  /** Only with `liveOnPod: null`: why it cannot be told. */
  liveOnPodUnknown?: LiveOnPodUnknown;
  /** When the fact that set `state` happened (ISO). */
  at: string;
}

/**
 * Why `liveOnPod` cannot be told:
 *  - `build_unstamped`: the image does not say which commit it runs
 *    (`SYNAP_GIT_SHA`);
 *  - `no_measure`: no producer measure of this pod's build was read (no
 *    snapshot recorded, none in the lookback, or the read failed);
 *  - `other_build`: the newest measure saw another build (another pod, or the
 *    pod before its last update);
 *  - `list_incomplete`: the measure did not list every commit the build lacks
 *    (cut short, or a producer that lists none);
 *  - `no_merge_sha`: the merge fact names no merge commit;
 *  - `merged_after_measure`: the PR merged after the measure began.
 */
export const LIVE_ON_POD_UNKNOWN = [
  "build_unstamped",
  "no_measure",
  "other_build",
  "list_incomplete",
  "no_merge_sha",
  "merged_after_measure",
] as const;
export type LiveOnPodUnknown = (typeof LIVE_ON_POD_UNKNOWN)[number];

/** The mark: measured, or not known and why. */
export type LiveOnPodMark =
  | { liveOnPod: boolean }
  | { liveOnPod: null; liveOnPodUnknown: LiveOnPodUnknown };

/** One recorded event, as the reader hands it over. */
export interface DevLoopEventRowLike {
  /** The `events` row's id, when the reader selected it. */
  id?: string;
  type: string;
  timestamp: Date | string;
  data: unknown;
}

/** The state each PR event records (the fold's reading of a row's type). */
export const PR_EVENT_STATE: Readonly<Record<string, PullRequestState>> = {
  [DEV_LOOP_EVENT_TYPES.prOpened]: "open",
  [DEV_LOOP_EVENT_TYPES.prMerged]: "merged",
  [DEV_LOOP_EVENT_TYPES.prClosed]: "closed",
};

/**
 * Two facts at the same instant: a merge is also a close (GitHub reports
 * both), and either ends an open.
 */
const SAME_INSTANT_RANK: Readonly<Record<PullRequestState, number>> = {
  merged: 2,
  closed: 1,
  open: 0,
};

function str(v: unknown): string | undefined {
  return typeof v === "string" && v.length > 0 ? v : undefined;
}

function time(row: DevLoopEventRowLike): number {
  return new Date(row.timestamp).getTime();
}

/** Two shas name one commit when the shorter is a prefix of the longer. */
export function sameCommit(a: string, b: string): boolean {
  const x = a.toLowerCase();
  const y = b.toLowerCase();
  return x.length <= y.length ? y.startsWith(x) : x.startsWith(y);
}

/** Is this PR event about `ref`? */
function isAbout(ref: PullRequestRef, data: Record<string, unknown>): boolean {
  const repo = str(data.repo);
  return (
    repo !== undefined &&
    typeof data.number === "number" &&
    samePullRequest(ref, { repo, number: data.number })
  );
}

/**
 * The build a pod runs, as its image stamps it (`SYNAP_GIT_SHA`,
 * `SYNAP_GIT_REPO`); `null` for what the image does not say.
 */
export interface RunningBuild {
  sha: string | null;
  /** `owner/name` of the repository it was built from. */
  repo: string | null;
}

/**
 * What a producer measured of a live build (its newest `dev.repo_snapshot`
 * of the repo: `observedAt` and `live`): the build it saw and, when complete,
 * the commits on main that build lacks (`live.notLive`).
 */
export interface LiveBuildMeasure {
  /** `owner/name` of the repository measured. */
  repo: string;
  /** When the producer began measuring (ISO): the compare ran after it. */
  observedAt: string;
  /** Where that build is live (`pod`, `image`...). */
  kind: string;
  /** The live build it saw; null when it could not tell. */
  sha: string | null;
  /** The commits on main that build lacks; absent when not complete. */
  notLive?: readonly string[];
}

export interface FoldStateOptions {
  /**
   * The build THIS pod runs. Absent: `liveOnPod` is not derived (the caller
   * is not answering for a pod).
   */
  runningBuild?: RunningBuild;
  /**
   * The producer's newest measure of that build: of its stamped repo, else
   * the newest one that saw its sha live on a pod. `null` = none read.
   */
  liveBuild?: LiveBuildMeasure | null;
}

/**
 * Fold the recorded facts about `ref` into its state. `rows` may hold events
 * about other PRs and other types: only this PR's are read. `null` when no
 * `dev.pr_*` fact about it was recorded.
 */
export function foldPullRequestState(
  ref: PullRequestRef,
  rows: readonly DevLoopEventRowLike[],
  options: FoldStateOptions = {}
): PullRequestStateFacts | null {
  let newest: {
    state: PullRequestState;
    at: number;
    sha?: string;
    intoDefault?: boolean;
  } | null = null;
  const prShas: string[] = [];
  let queuedAt: number | undefined;
  for (const row of rows) {
    if (row.type === DEV_LOOP_EVENT_TYPES.mergeQueued) {
      if (isAbout(ref, record(row.data))) {
        queuedAt = Math.max(queuedAt ?? -Infinity, time(row));
      }
      continue;
    }
    const state = PR_EVENT_STATE[row.type];
    if (!state) continue;
    const data = record(row.data);
    if (!isAbout(ref, data)) continue;
    const at = time(row);
    const sha = str(data.sha);
    if (sha && state === "open") prShas.push(sha);
    if (
      !newest ||
      at > newest.at ||
      (at === newest.at &&
        SAME_INSTANT_RANK[state] > SAME_INSTANT_RANK[newest.state])
    ) {
      newest = {
        state,
        at,
        ...(sha ? { sha } : {}),
        ...(typeof data.intoDefault === "boolean"
          ? { intoDefault: data.intoDefault }
          : {}),
      };
    }
  }
  if (!newest) return null;

  const checks = foldChecks(ref, rows, prShas);
  const merge = newest.state === "merged" ? newest : null;
  const deployed =
    merge !== null && rows.some((row) => containsMerge(ref, merge, row));
  const queued =
    newest.state === "open" && queuedAt !== undefined && queuedAt >= newest.at;
  const live =
    merge !== null && merge.intoDefault !== false
      ? liveOnPodMarkOf(ref.repo, merge, options)
      : undefined;

  return {
    state: newest.state,
    ...(checks
      ? {
          ...(checks.result ? { checks: checks.result } : {}),
          checksOn: checks.sha,
          ...(checks.running ? { checksRunning: true as const } : {}),
        }
      : {}),
    ...(queued ? { queued: true as const } : {}),
    ...(merge && merge.intoDefault !== undefined
      ? { intoDefault: merge.intoDefault }
      : {}),
    ...(deployed ? { deployed: true as const } : {}),
    ...(live ?? {}),
    at: new Date(newest.at).toISOString(),
  };
}

function sameRepo(a: string, b: string): boolean {
  return a.toLowerCase() === b.toLowerCase();
}

/**
 * The repo the pod's build was made from: its stamp, else the repo of the
 * producer's measure that saw this very build live on a pod (an image built
 * from source names no repo: `synap` builds it with `GIT_SHA` only). `null`
 * when neither tells.
 */
function podRepoOf(
  build: RunningBuild,
  measure: LiveBuildMeasure | null
): string | null {
  if (build.repo) return build.repo;
  if (
    build.sha &&
    measure !== null &&
    measure.kind === "pod" &&
    measure.sha !== null &&
    sameCommit(measure.sha, build.sha)
  ) {
    return measure.repo;
  }
  return null;
}

/**
 * The mark of a merged PR, or `undefined` where it does not apply (a reader
 * that answers for no pod, a PR of another repo than the pod's).
 */
function liveOnPodMarkOf(
  repo: string,
  merge: { at: number; sha?: string },
  options: FoldStateOptions
): LiveOnPodMark | undefined {
  const build = options.runningBuild;
  if (build === undefined) return undefined;
  const measure = options.liveBuild ?? null;
  // The running build IS this merge commit: it is live, and this PR is of
  // the repo the pod runs, whatever the stamps and measures say.
  if (
    build.sha &&
    merge.sha !== undefined &&
    sameCommit(merge.sha, build.sha)
  ) {
    return { liveOnPod: true };
  }
  const podRepo = podRepoOf(build, measure);
  if (podRepo === null) {
    // Which repo the pod runs is not known: every merge is "not known".
    return {
      liveOnPod: null,
      liveOnPodUnknown: build.sha ? "no_measure" : "build_unstamped",
    };
  }
  if (!sameRepo(podRepo, repo)) return undefined;
  return liveOnPodOf(repo, merge, build, measure);
}

function unknown(why: LiveOnPodUnknown): LiveOnPodMark {
  return { liveOnPod: null, liveOnPodUnknown: why };
}

/**
 * Is the merge in the build this pod runs? The pod has no git history, so the
 * ancestry is the producer's: its newest measure of the repo (`measure`, a
 * `dev.repo_snapshot`) saw the live build (`live.sha`) and listed the commits
 * main has that the build lacks (`live.notLive`, GitHub's compare of the live
 * sha with main, the call `behindBy` is read from).
 *  - `true`: the running build IS the merge commit; or the measure saw THIS
 *    build on this pod, its list is complete, does not name the merge, and
 *    the PR merged before the measure began (so the merge was on main when it
 *    was compared: on main and not missing = contained);
 *  - `false`: that measure lists the merge commit as missing;
 *  - `null` otherwise, with the reason ({@link LIVE_ON_POD_UNKNOWN}).
 */
export function liveOnPodOf(
  repo: string,
  merge: { at: number; sha?: string },
  build: RunningBuild,
  measure: LiveBuildMeasure | null
): LiveOnPodMark {
  if (!build.sha) return unknown("build_unstamped");
  if (merge.sha !== undefined && sameCommit(merge.sha, build.sha)) {
    return { liveOnPod: true };
  }
  if (measure === null) return unknown("no_measure");
  if (merge.sha === undefined) return unknown("no_merge_sha");
  if (
    !sameRepo(measure.repo, repo) ||
    measure.kind !== "pod" ||
    measure.sha === null ||
    !sameCommit(measure.sha, build.sha)
  ) {
    return unknown("other_build");
  }
  if (measure.notLive === undefined) return unknown("list_incomplete");
  const mergeSha = merge.sha;
  if (measure.notLive.some((s) => sameCommit(s, mergeSha))) {
    return { liveOnPod: false };
  }
  const observedAt = new Date(measure.observedAt).getTime();
  return merge.at < observedAt
    ? { liveOnPod: true }
    : unknown("merged_after_measure");
}

/**
 * Does this deploy contain the merge? Its build commit of the PR's repo was
 * made at or after the merge (`builtAt`), or it names the merge commit.
 */
function containsMerge(
  ref: PullRequestRef,
  merge: { at: number; sha?: string },
  row: DevLoopEventRowLike
): boolean {
  if (row.type !== DEV_LOOP_EVENT_TYPES.deployed) return false;
  const data = record(row.data);
  const repo = str(data.repo);
  const builtAt = str(data.builtAt);
  if (
    repo !== undefined &&
    builtAt !== undefined &&
    samePullRequest(ref, { repo, number: ref.number }) &&
    new Date(builtAt).getTime() >= merge.at
  ) {
    return true;
  }
  const sha = str(data.sha);
  return (
    merge.sha !== undefined && sha !== undefined && sameCommit(sha, merge.sha)
  );
}

/**
 * The checks on the PR's NEWEST run sha: the latest fact of each workflow on
 * that sha, `failed` when any finished failed, `passed` when every one
 * finished passed and none is running, absent otherwise (a cancelled or
 * skipped run settles nothing). `running` when a workflow's latest fact is
 * its `ci.started` (a start and a finish at one instant: the finish). A run
 * is the PR's when it names the PR number, or ran on a head sha a
 * `dev.pr_opened` named. A start and its finish are paired by `workflow`.
 */
function foldChecks(
  ref: PullRequestRef,
  rows: readonly DevLoopEventRowLike[],
  prShas: readonly string[]
): { result?: PullRequestChecks; running: boolean; sha: string } | undefined {
  const runs = rows.flatMap((row) => {
    const started = row.type === DEV_LOOP_EVENT_TYPES.ciStarted;
    if (!started && row.type !== DEV_LOOP_EVENT_TYPES.ciFinished) return [];
    const data = record(row.data);
    const repo = str(data.repo);
    const sha = str(data.sha);
    if (!repo || !sha) return [];
    if (!samePullRequest(ref, { repo, number: ref.number })) return [];
    const mine =
      data.pr === ref.number || prShas.some((s) => sameCommit(s, sha));
    if (!mine) return [];
    return [
      {
        at: time(row),
        sha,
        workflow: str(data.workflow) ?? "",
        started,
        status: started
          ? undefined
          : (str(data.status) as CiFinishedStatus | undefined),
      },
    ];
  });
  if (runs.length === 0) return undefined;
  const latest = runs.reduce((a, b) => (b.at > a.at ? b : a));
  const perWorkflow = new Map<string, (typeof runs)[number]>();
  for (const run of runs) {
    if (!sameCommit(run.sha, latest.sha)) continue;
    const seen = perWorkflow.get(run.workflow);
    if (
      !seen ||
      run.at > seen.at ||
      (run.at === seen.at && seen.started && !run.started)
    ) {
      perWorkflow.set(run.workflow, run);
    }
  }
  const newestPerWorkflow = [...perWorkflow.values()];
  const running = newestPerWorkflow.some((r) => r.started);
  const results = newestPerWorkflow
    .filter((r) => !r.started)
    .map((r) => ciVerdictOf(r.status));
  const result: PullRequestChecks | undefined = results.includes("failed")
    ? "failed"
    : !running && results.length > 0 && results.every((r) => r === "passed")
      ? "passed"
      : undefined;
  if (!result && !running) return undefined;
  return { ...(result ? { result } : {}), running, sha: latest.sha };
}
