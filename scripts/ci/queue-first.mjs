#!/usr/bin/env node
/**
 * queue-first.mjs: the merge queue's tests run before a draft's.
 * ==============================================================
 *
 * ── WHY ──────────────────────────────────────────────────────────────────────
 * Founder, 2026-12-31: "a system that always prioritizes the tests for merging
 * before the tests of drafts". GitHub-hosted runners have no priority, and the
 * plan runs at most 60 jobs at once; one merge-queue run is ~22 of them.
 *
 * ── HOW ──────────────────────────────────────────────────────────────────────
 * 1. HOLD (this file's CLI, first thing in ci.yml's "What changed" and in
 *    draft-tests.yml's "Merge queue first"). While main's merge queue has an
 *    entry, a DRAFT's run skips its other jobs before they take a runner, and
 *    leaves an artifact named HELD_ARTIFACT. Nothing is cancelled: a cancelled
 *    job reads as a red one. A draft job already running is left to finish.
 * 2. RELEASE (releaseHeldDrafts, called by every enqueue pass of the merge
 *    bot). Once the queue is empty, each run that left the artifact is run
 *    again, oldest first, at most MAX_RELEASES_PER_PASS per pass. The new
 *    attempt asks the queue again, so it can be held again.
 *
 * ── LIMITS ───────────────────────────────────────────────────────────────────
 * - No time limit: a queue that never empties holds drafts as long (28-31 Dec
 *   2026: it was busy 53 of 70 hours, once 13 h in a row). A PR marked ready
 *   is never held. DRAFTS_WAIT turns the whole rule off.
 * - A held run still uses one short job per workflow, and ci.yml's Preflight.
 * - A draft whose base is not main keeps its Release gate (ci.yml holds only
 *   what scripts/ci-changes.mjs calls "draft", never "stacked").
 * - A re-run tests the same test merge as the held run, not today's main.
 *
 * ── FAIL-SAFE ────────────────────────────────────────────────────────────────
 * A hold needs a queue read that succeeded AND an artifact that was uploaded
 * (the workflows check both): any doubt runs the draft's tests now.
 * The artifact is written by a PR's own code, so it is only a hint: a run is
 * run again only if GitHub's API says it is a finished pull_request run of one
 * of HELD_WORKFLOWS, at the head of an open draft of this repository.
 *
 * Usage: `node scripts/ci/queue-first.mjs` with GITHUB_TOKEN (contents: read,
 * pull-requests: read), GITHUB_REPOSITORY; writes `busy=true|false` to
 * GITHUB_OUTPUT and, when busy, the artifact's file to HELD_FILE.
 * Self-contained (node: builtins + global fetch): no install.
 */
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { pathToFileURL } from "node:url";

/**
 * THE KILL SWITCH: false = no draft waits, as before 2026-12-31 (the bot still
 * starts the runs already held). A constant, not a repository variable:
 * turning it off is a reviewed one-line PR.
 */
export const DRAFTS_WAIT = false;
/** The artifact a held run leaves (one name in both workflows). */
export const HELD_ARTIFACT = "waits-for-merge-queue";
/** The workflows that hold a draft's run. */
export const HELD_WORKFLOWS = [
  ".github/workflows/ci.yml",
  ".github/workflows/draft-tests.yml",
];
/** Runs started again per pass: ~5 drafts, so a burst leaves room for the queue. */
export const MAX_RELEASES_PER_PASS = 10;
/** Artifact pages read per pass (100 each, newest first). */
const MAX_ARTIFACT_PAGES = 5;

export const QUEUE_QUERY = `query($owner: String!, $name: String!) {
  repository(owner: $owner, name: $name) {
    mergeQueue(branch: "main") { entries(first: 1) { totalCount } }
  }
}`;

/** How many entries main's merge queue has, or null when the answer cannot be trusted. Pure. */
export function queueLength(body) {
  if (!body || body.errors?.length) return null;
  const n = body.data?.repository?.mergeQueue?.entries?.totalCount;
  return Number.isInteger(n) && n >= 0 ? n : null;
}

/** The queue's length, read live; null (and a warning) when it cannot be read. */
export async function readQueueLength({ repo, token, log, fetchFn = fetch }) {
  const [owner, name] = String(repo ?? "").split("/");
  try {
    const res = await fetchFn("https://api.github.com/graphql", {
      method: "POST",
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ query: QUEUE_QUERY, variables: { owner, name } }),
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const n = queueLength(await res.json());
    if (n === null) throw new Error("no entry count in the reply");
    return n;
  } catch (e) {
    log(
      `::warning::the merge queue could not be read (${e.message}): this draft does not wait`
    );
    return null;
  }
}

const time = (x) => Date.parse(x ?? "") || 0;

/**
 * The held runs worth a closer look: one per run (its newest artifact), at the
 * head of an open draft of this repository, oldest first. Pure.
 * @returns {Array<{ runId: number, heldAt: number, pr: Record<string, any> }>}
 */
export function heldCandidates(artifacts, prs) {
  const drafts = new Map(
    (prs ?? [])
      .filter((p) => p.isDraft && !p.isCrossRepository)
      .map((p) => [p.headRefOid, p])
  );
  const byRun = new Map();
  for (const a of artifacts ?? []) {
    const runId = a?.workflow_run?.id;
    const pr = drafts.get(a?.workflow_run?.head_sha);
    if (a?.name !== HELD_ARTIFACT || a.expired || !runId || !pr) continue;
    const heldAt = time(a.created_at);
    if (heldAt > (byRun.get(runId)?.heldAt ?? 0))
      byRun.set(runId, { runId, heldAt, pr });
  }
  return [...byRun.values()].sort((a, b) => a.heldAt - b.heldAt);
}

/**
 * Why a candidate is not run again, or null. `run`: the REST run; `live`: the
 * REST pull, read just before; `newestCi`: the newest CI run of that head
 * (ci.yml only: a re-run would cancel a newer one, they share a concurrency
 * group). Pure.
 */
export function notReleasedReason({ candidate, run, live, newestCi, repo }) {
  const { pr, heldAt } = candidate;
  const path = String(run?.path ?? "").split("@")[0];
  if (run?.event !== "pull_request" || !HELD_WORKFLOWS.includes(path))
    return "not a pull_request run of a workflow that waits";
  if (
    run.head_repository?.full_name !== repo ||
    run.head_sha !== pr.headRefOid ||
    run.head_branch !== pr.headRefName
  )
    return "not a run of this draft's head";
  if (run.status !== "completed") return "still running";
  // `run_started_at` is the LATEST attempt's start: an artifact older than it
  // was left by an attempt that has been run again since.
  const started = time(run.run_started_at);
  if (!started || heldAt < started) return "already run again";
  if (live?.state !== "open" || live.draft !== true)
    return "no longer an open draft";
  if (live.head?.sha !== pr.headRefOid) return "its head moved";
  if (path === HELD_WORKFLOWS[0] && newestCi?.id !== run.id)
    return "a newer CI run of this head exists";
  return null;
}

/**
 * Run again the drafts' runs that waited for the merge queue, once it is
 * empty. `prs`: EVERY open PR (the bot's listing); `queued`: how many PRs are
 * in the queue, this pass's enqueues included. A failure is a warning, never a
 * failed pass: the artifact stays, so the next pass tries again.
 * @returns {{ released: number[], would: number[], warnings: number }}
 */
export function releaseHeldDrafts({
  gh,
  repo,
  prs,
  queued,
  token,
  dryRun,
  log,
  max = MAX_RELEASES_PER_PASS,
}) {
  const res = { released: [], would: [], warnings: 0 };
  if (queued > 0) {
    log(`drafts wait: ${queued} PR(s) in the merge queue`);
    return res;
  }
  if (!prs.some((p) => p.isDraft)) return res;
  const warn = (l) => {
    res.warnings++;
    log(`::warning::${l}`);
  };
  const read = (path) => gh.rest(`repos/${repo}/${path}`, { token });
  const artifacts = [];
  try {
    for (let page = 1; page <= MAX_ARTIFACT_PAGES; page++) {
      const list =
        read(
          `actions/artifacts?name=${HELD_ARTIFACT}&per_page=100&page=${page}`
        )?.artifacts ?? [];
      artifacts.push(...list);
      if (list.length < 100) break;
    }
  } catch (e) {
    warn(`the drafts that wait could not be listed (${e.message})`);
    return res;
  }
  for (const candidate of heldCandidates(artifacts, prs)) {
    const { runId, pr } = candidate;
    if (res.released.length + res.would.length >= max) {
      log(`more drafts wait for the next pass (at most ${max} runs per pass)`);
      break;
    }
    try {
      const run = read(`actions/runs/${runId}`);
      const newestCi = read(
        `actions/workflows/ci.yml/runs?event=pull_request&head_sha=${pr.headRefOid}&per_page=1`
      )?.workflow_runs?.[0];
      const live = read(`pulls/${pr.number}`);
      const why = notReleasedReason({ candidate, run, live, newestCi, repo });
      if (why) {
        log(`#${pr.number} run ${runId} not run again: ${why}`);
        continue;
      }
      if (dryRun) {
        res.would.push(runId);
        log(`#${pr.number} WOULD run ${run.name} again (run ${runId})`);
        continue;
      }
      gh.rest(`repos/${repo}/actions/runs/${runId}/rerun`, {
        token,
        method: "POST",
      });
      res.released.push(runId);
      log(`#${pr.number} ${run.name} started again (run ${runId}): it waited`);
    } catch (e) {
      warn(`#${pr.number} run ${runId} could not be run again (${e.message})`);
    }
  }
  return res;
}

export async function main({
  env = process.env,
  log = console.log,
  fetchFn,
  wait = DRAFTS_WAIT,
} = {}) {
  if (!wait) {
    log("drafts do not wait (DRAFTS_WAIT is off)");
    appendFileSync(env.GITHUB_OUTPUT, "busy=false\n");
    return false;
  }
  const n = await readQueueLength({
    repo: env.GITHUB_REPOSITORY,
    token: env.GITHUB_TOKEN,
    log,
    ...(fetchFn ? { fetchFn } : {}),
  });
  const busy = n !== null && n > 0;
  const text = `The merge queue has ${n} PR(s): this draft's tests wait. The merge bot starts them again once the queue is empty (scripts/ci/queue-first.mjs). A PR marked ready does not wait.`;
  if (busy) {
    log(`::notice title=Not tested yet::${text}`);
    mkdirSync(dirname(env.HELD_FILE), { recursive: true });
    writeFileSync(env.HELD_FILE, `${text}\n`);
    if (env.GITHUB_STEP_SUMMARY)
      appendFileSync(
        env.GITHUB_STEP_SUMMARY,
        `### Not tested yet: merge queue first\n\n${text}\n`
      );
  } else log(`merge queue: ${n ?? "unknown"}: this draft does not wait`);
  appendFileSync(env.GITHUB_OUTPUT, `busy=${busy}\n`);
  return busy;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) await main();
