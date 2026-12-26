#!/usr/bin/env node
/**
 * release-gate-wait.mjs — may a pod get this commit?
 *
 *   release-gate-wait.mjs <owner/repo> <sha>             wait, then exit 0|1
 *   release-gate-wait.mjs --once <owner/repo> <sha>      one read: exit 0 pass,
 *                                                        1 fail, 3 still running,
 *                                                        2 a GitHub read failed
 *   release-gate-wait.mjs --culprits <owner/repo> <sha>  red main: name the
 *                                                        commits since the last
 *                                                        all-green main commit
 *
 * ── THE RULE (founder, 2026-10-29, "One trunk, three CI tiers") ─────────────
 * A pull request runs only the tests of what it can break; main runs
 * everything after the merge. So a pod updates only to a main commit whose
 * POST-MERGE run was ALL green: one CI run of that commit triggered by the
 * push (`event=push`, main or a release/** branch) on which every required
 * check ("Release gate", "Full suite", "API e2e", "Reference docs are
 * current"; scripts/apply-main-protection.sh REQUIRED_CHECKS, pinned equal by
 * the tripwire) concluded `success` on its latest attempt. Until 2026-10-29
 * this read the "Release gate" alone ("Full suite red is a backlog, not a
 * release blocker").
 *
 * THE QUEUE VERDICT (founder, 2026-12-18; reverses "a queue verdict never
 * stands in for the post-merge run"): the merge queue's run has the SAME
 * commit sha (main fast-forwards to the queue's commit) and, since
 * 2026-12-02, runs the whole Full suite on it. So a push run of main may take
 * its Full suite from that run (scripts/ci/queue-verdict.mjs: same sha, all 5
 * required checks green, a safety net that still runs it in full one push in
 * FULL_EVERY+1 and after a red); every other required check still runs in
 * the push run. Such a run names the queue run in a "What changed" step
 * (`Queue verdict <id>`), and here it counts only if that run, read again, is
 * a completed, green merge_group run of THIS sha with all 5 required checks
 * `success` (queueRunProblem); otherwise the push run reads red. A pod still
 * never gets a commit without one all-green verdict on its exact sha.
 *
 *   pass  some push run of the commit has all 5 required checks `success`
 *         (and, when it took the queue's Full suite, that queue run is too).
 *   wait  a push run is queued or running and none of its required checks has
 *         ended without success yet.
 *   fail  no push run at all (a commit superseded before its run started, or
 *         never on main), or every push run ended with a required check not
 *         `success` (failure, cancelled, skipped, neutral, timed_out...).
 *
 * Doors that read it (.github/workflows/docker-publish.yml): the v* tag
 * (stable) and "Run workflow" (fast) WAIT on the exact commit; the nightly
 * fast release PICKS the newest first-parent main commit that passes
 * (deploy/release/nightly-fast-pick.sh, `--once`), and the per-commit fast
 * release (workflow_run) checks the commit whose run just finished
 * (nightly-fast-pick.sh --commit, `--once`). ci.yml's "Red main" job
 * names the culprit range (`--culprits`).
 *
 * Polls every RELEASE_GATE_POLL_SECONDS (default 60) for at most
 * RELEASE_GATE_TIMEOUT_MINUTES (default 90: a post-merge run that runs the
 * full suite is ~35-50 min plus its runner wait; one that takes the queue's
 * is the Release gate's ~15 min). Reads GitHub only, through `gh api`
 * (GH_TOKEN). A failed read is a failure, never taken for "no run".
 */
import { execFileSync } from "node:child_process";
import { appendFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { queueRunProblem, takenFrom } from "./queue-verdict.mjs";

/** The ruleset's required checks; all must pass on one post-merge run. */
export const REQUIRED_CHECKS = [
  "Release gate",
  "Full suite",
  "API e2e",
  "Reference docs are current",
  "Dependent repos typecheck",
];
export const CI_WORKFLOW = "ci.yml";

/** Statuses of a check run or a workflow run that has not finished yet. */
const IN_FLIGHT = new Set([
  "queued",
  "in_progress",
  "requested",
  "waiting",
  "pending",
]);

/**
 * One push run's state: "green" | "pending" | "red", and a line per check.
 * `run` = { status, html_url, checks: [{ name, status, conclusion }], queue? }
 * where checks are the LATEST attempt of each check run of the run's check
 * suite, and `queue` (a run whose Full suite was taken from the merge queue)
 * = that queue run read again ({ id, event, head_sha, status, conclusion,
 * checks }); `sha` = the commit being judged.
 */
export function runState(run, sha) {
  const lines = [];
  let red = false;
  let pending = false;
  for (const name of REQUIRED_CHECKS) {
    const c = (run.checks ?? []).find((x) => x.name === name);
    if (!c) {
      if (IN_FLIGHT.has(run.status)) pending = true;
      else red = true;
      lines.push(`${name}: not run`);
    } else if (c.conclusion === "success") {
      lines.push(`${name}: success`);
    } else if (IN_FLIGHT.has(c.status)) {
      pending = true;
      lines.push(`${name}: ${c.status}`);
    } else {
      red = true;
      lines.push(`${name}: ${c.conclusion ?? c.status}`);
    }
  }
  if (!red && !pending && run.queue) {
    const problem = queueRunProblem(run.queue, sha, REQUIRED_CHECKS);
    if (problem) {
      red = true;
      lines.push(
        `Full suite taken from merge-queue run ${run.queue.id}, which is not an all-green merge-queue run of this commit (${problem})`
      );
    } else lines.push(`Full suite taken from merge-queue run ${run.queue.id}`);
  }
  return { state: red ? "red" : pending ? "pending" : "green", lines };
}

/**
 * The verdict for one read of the commit.
 * @param {{ pushRuns: Array<{status: string, html_url?: string, checks: Array<{name: string, status: string, conclusion: string|null}>}> }} read
 * @returns {{ verdict: "pass"|"wait"|"fail", reason: string }}
 */
export function decide({ pushRuns, sha }) {
  if (!pushRuns?.length)
    return {
      verdict: "fail",
      reason:
        "No post-merge CI run (event push) of this commit. Only a main commit whose push run went all green can reach a pod.",
    };
  const states = pushRuns.map((r) => ({ r, ...runState(r, sha) }));
  const green = states.find((s) => s.state === "green");
  if (green)
    return {
      verdict: "pass",
      reason: `the post-merge run is all green (${green.r.html_url ?? "run"}): ${green.lines.join(", ")}`,
    };
  const pending = states.find((s) => s.state === "pending");
  if (pending)
    return {
      verdict: "wait",
      reason: `the post-merge run is ${pending.r.status} (${pending.r.html_url ?? "run"}): ${pending.lines.join(", ")}`,
    };
  const last = states[0];
  return {
    verdict: "fail",
    reason: `the post-merge run is not all green (run ${last.r.conclusion ?? last.r.status}, ${last.r.html_url ?? "run"}): ${last.lines.join(", ")}. Only a success on all ${REQUIRED_CHECKS.length} required checks counts; fix main and release a commit whose post-merge run is green.`,
  };
}

/**
 * Poll until a verdict other than "wait", or until the time runs out.
 * @returns {Promise<{ ok: boolean, reason: string }>}
 */
export async function waitForReleaseGate({
  read,
  sleep,
  now,
  intervalMs,
  timeoutMs,
  log = () => {},
}) {
  const deadline = now() + timeoutMs;
  for (;;) {
    let d;
    try {
      d = decide(read());
    } catch (err) {
      return {
        ok: false,
        reason: `GitHub read failed, so the post-merge run is unknown (not taken as absent): ${err instanceof Error ? err.message : String(err)}`,
      };
    }
    if (d.verdict === "pass") return { ok: true, reason: d.reason };
    if (d.verdict === "fail") return { ok: false, reason: d.reason };
    if (now() + intervalMs > deadline) {
      return {
        ok: false,
        reason: `Waited ${Math.round(timeoutMs / 60000)} min and the post-merge run has not finished: ${d.reason} Release again once it is green.`,
      };
    }
    log(`waiting: ${d.reason}`);
    await sleep(intervalMs);
  }
}

/** One `gh api` read, parsed. Throws on any gh error (auth, network, 404). */
function ghJson(path) {
  const out = execFileSync("gh", ["api", path], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
  return JSON.parse(out);
}

/** A check suite's latest check runs, as runState reads them. */
function suiteChecks(repo, suiteId) {
  return ghJson(
    `repos/${repo}/check-suites/${suiteId}/check-runs?filter=latest&per_page=100`
  ).check_runs.map((c) => ({
    id: c.id,
    name: c.name,
    status: c.status,
    conclusion: c.conclusion,
    app: c.app,
  }));
}

/**
 * The push runs of a commit, each with the latest check runs of its suite.
 * A push run whose required checks are all green is also read for the queue
 * run its Full suite was taken from ("What changed" › `Queue verdict <id>`),
 * which is read again in full (THE QUEUE VERDICT); any failed read throws.
 */
export function githubReader(repo, sha) {
  return () => ({
    sha,
    pushRuns: ghJson(
      `repos/${repo}/actions/workflows/${CI_WORKFLOW}/runs?head_sha=${sha}&event=push&per_page=100`
    ).workflow_runs.map((r) => {
      const run = {
        status: r.status,
        conclusion: r.conclusion,
        html_url: r.html_url,
        checks: suiteChecks(repo, r.check_suite_id),
      };
      if (runState(run, sha).state !== "green") return run;
      const queueId = takenFrom(
        ghJson(
          `repos/${repo}/actions/runs/${r.id}/jobs?filter=latest&per_page=100`
        ).jobs
      );
      if (!queueId) return run;
      const q = ghJson(`repos/${repo}/actions/runs/${queueId}`);
      return {
        ...run,
        queue: {
          id: q.id,
          event: q.event,
          head_sha: q.head_sha,
          status: q.status,
          conclusion: q.conclusion,
          checks: suiteChecks(repo, q.check_suite_id),
        },
      };
    }),
  });
}

/**
 * The red-main culprit range: walk `commits` (newest first, the first-parent
 * line BEFORE the red commit) until one passes. `verdictOf(sha)` is one read.
 * Returns { lastGreen: sha|null, suspects: [sha] } — suspects are the red
 * commit's predecessors that are not all green, newest first.
 */
export function culpritRange(commits, verdictOf) {
  const suspects = [];
  for (const sha of commits) {
    if (verdictOf(sha).verdict === "pass") return { lastGreen: sha, suspects };
    suspects.push(sha);
  }
  return { lastGreen: null, suspects };
}

function usage() {
  console.error(
    "usage: release-gate-wait.mjs [--once | --culprits] <owner/repo> <40-hex sha>"
  );
  process.exit(1);
}

async function main() {
  const args = process.argv.slice(2);
  const mode = args[0]?.startsWith("--") ? args.shift() : "--wait";
  const [repo, sha] = args;
  if (!repo || !/^[0-9a-f]{40}$/.test(sha ?? "")) usage();

  if (mode === "--once") {
    let d;
    try {
      d = decide(githubReader(repo, sha)());
    } catch (err) {
      console.error(`::error::GitHub read failed: ${err.message}`);
      process.exit(2);
    }
    console.error(`${sha.slice(0, 7)}: ${d.verdict}: ${d.reason}`);
    process.exit(d.verdict === "pass" ? 0 : d.verdict === "wait" ? 3 : 1);
  }

  if (mode === "--culprits") {
    const limit = Number(process.env.CULPRIT_LIMIT || 30);
    // The red commit, then its first-parent line (a checkout with history).
    const line = execFileSync(
      "git",
      [
        "log",
        "--first-parent",
        "--format=%H%x09%h %an: %s",
        `-n${limit + 1}`,
        sha,
      ],
      { encoding: "utf8" }
    )
      .split("\n")
      .filter(Boolean)
      .map((l) => l.split("\t"));
    const subject = new Map(line);
    // A failed read is a suspect, never a green.
    const r = culpritRange(
      line.slice(1).map(([h]) => h),
      (c) => {
        try {
          return decide(githubReader(repo, c)());
        } catch {
          return { verdict: "fail" };
        }
      }
    );
    const own = subject.get(sha) ?? sha.slice(0, 9);
    const lines = [
      "### Red main: the commits since the last all-green main",
      "",
      r.lastGreen
        ? `Last main commit whose post-merge run was all green: \`${r.lastGreen.slice(0, 9)}\`. The red is in \`${r.lastGreen.slice(0, 9)}..${sha.slice(0, 9)}\`:`
        : `No all-green main commit in the last ${limit}. Every commit below is a suspect:`,
      "",
      `- \`${own}\` (this run)`,
      ...r.suspects.map(
        (c) =>
          `- \`${subject.get(c) ?? c.slice(0, 9)}\` (its own post-merge run is not all green, or still running)`
      ),
      "",
      "One owner per red main (.claude/rules/github-ci.md): look for an open `main red: backend` session before writing a fix.",
      "",
    ];
    console.log(lines.join("\n"));
    if (process.env.GITHUB_STEP_SUMMARY)
      appendFileSync(process.env.GITHUB_STEP_SUMMARY, lines.join("\n"));
    return;
  }

  if (mode !== "--wait") usage();
  const intervalMs = Number(process.env.RELEASE_GATE_POLL_SECONDS || 60) * 1000;
  const timeoutMs =
    Number(process.env.RELEASE_GATE_TIMEOUT_MINUTES || 90) * 60 * 1000;
  const r = await waitForReleaseGate({
    read: githubReader(repo, sha),
    sleep: (ms) => new Promise((res) => setTimeout(res, ms)),
    now: () => Date.now(),
    intervalMs,
    timeoutMs,
    log: (line) => console.log(`${new Date().toISOString()} ${line}`),
  });
  if (r.ok) {
    console.log(`Post-merge run all green on ${sha}: ${r.reason}`);
    return;
  }
  console.log(`::error::${r.reason}`);
  process.exit(1);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  await main();
}
