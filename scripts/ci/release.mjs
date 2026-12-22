#!/usr/bin/env node
/**
 * release.mjs — where backend releases stand, cut a stable one, and say so
 * when releases are blocked. `pnpm release` from the backend checkout.
 *
 *   pnpm release status [--json]
 *       The fast and stable heads, how far each is behind main (pull requests and
 *       new migrations), the last automatic release runs, what blocks them,
 *       and any run waiting for the founder's approval.
 *   pnpm release stable [--bump patch|minor|major | --version vX.Y.Z] [--dry-run] [--yes]
 *       Cut a stable release: tag the commit of the newest FAST release that
 *       passed the security review (security-review.mjs; it already passed
 *       main's post-merge CI and the release checks), with a changelog of the pull requests since the last stable tag, push the
 *       tag and print the run to approve. The founder's act (decision
 *       ffaafe15): once approved, every client pod that is not pinned updates.
 *   node scripts/ci/release.mjs blocked          (release-blocked.yml)
 *       After an automatic release run of docker-publish.yml has finished
 *       (RUN_ID = that run): when BLOCKED_THRESHOLD automatic runs in a row
 *       failed their checks, open ONE pod session "release blocked: backend"
 *       with a card for the founder (Needs you); when a release publishes
 *       again, say so in that session's room. Its own workflow, triggered by
 *       `workflow_run` on docker-publish.yml's completion: a job inside
 *       docker-publish.yml would need `always()`, which no release door may
 *       carry (security-audit.tripwire.test.ts).
 *
 * ── HOW BACKEND RELEASES WORK (all in .github/workflows/docker-publish.yml) ─
 *   fast, automatic  every green main commit (workflow_run, decision ce5fb987)
 *                    and a nightly backstop (schedule, 18:30 UTC). No approval,
 *                    no Control Plane notice: channel-fast, the dogfood pod.
 *   fast, manual     "Run workflow" on main. `production` approval AND the
 *                    Control Plane notice: unpinned client pods take it.
 *   stable           a v* tag (this script's `stable`). `production` approval,
 *                    then the Control Plane notice: unpinned client pods roll.
 * Every door builds only a commit whose post-merge CI run was all green
 * (release-gate-wait.mjs) and that passes the release checks (deploy tests,
 * image smoke, security audit).
 *
 * ── WHY `blocked` EXISTS (finding f1868734) ─────────────────────────────────
 * From 2026-12-04 to 2026-12-07 every release door failed its security
 * audit; the issue it opened stayed unowned for three days and nobody saw it:
 * a red release is no PR check, no card and no room post. A run is
 *   released  its publish-release job succeeded;
 *   blocked   a job other than ci-gate FAILED (ci-gate only decides whether
 *             the commit may be built at all: a red or superseded commit is not
 *             a blocked release);
 *   neutral   anything else (skipped, cancelled, still running).
 * The streak counts the blocked automatic runs since the last released one;
 * neutral runs neither count nor break it.
 *
 * Reads GitHub through `gh` (GH_TOKEN in CI) and the local git checkout. A
 * failed GitHub read is an error, never taken for "nothing there". Pod: the
 * same secrets as red-main.yml (SYNAP_POD_URL, SYNAP_OBS_KEY with
 * hub-protocol.read + write, SYNAP_POD_WORKSPACE_ID); without them `blocked`
 * logs what it would post. A refused pod write is a warning, never a red run.
 */
import { execFileSync } from "node:child_process";
import { createInterface } from "node:readline/promises";
import { pathToFileURL } from "node:url";
import { podClient } from "./culprit-finder.mjs";
import { readReview } from "./security-review.mjs";

export const WORKFLOW = "docker-publish.yml";
export const AUTOMATIC_EVENTS = new Set(["schedule", "workflow_run"]);
export const BLOCKED_THRESHOLD = 2;
export const BLOCKED_TITLE = "release blocked: backend";
/** Constant on purpose: the session door dedupes an open session with the same goal. */
export const BLOCKED_GOAL =
  "Unblock backend releases: the automatic releases keep failing their checks";
export const MIGRATIONS_DIR = "packages/database/migrations";
/** Jobs whose failure is not a failed release: ci-gate decides whether the commit may be built. */
export const NOT_A_RELEASE_STEP = new Set(["ci-gate"]);

// ── pure rules (pinned by release.tripwire.test.ts) ─────────────────────────

/** "v1.2.9" → [1, 2, 9]; anything else → null. */
export function parseVersion(tag) {
  const m = /^v(\d+)\.(\d+)\.(\d+)$/.exec(String(tag ?? "").trim());
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

/** The next stable tag after `last` for a patch | minor | major bump. */
export function nextVersion(last, bump = "patch") {
  const v = parseVersion(last);
  if (!v) throw new Error(`not a stable tag: ${last}`);
  const [maj, min, pat] = v;
  if (bump === "major") return `v${maj + 1}.0.0`;
  if (bump === "minor") return `v${maj}.${min + 1}.0`;
  if (bump === "patch") return `v${maj}.${min}.${pat + 1}`;
  throw new Error(`unknown bump: ${bump} (patch, minor or major)`);
}

/**
 * Pull requests from `git log --format=%s%x1f%b%x1e`: a merge
 * commit ("Merge pull request #N from …", title on the body's first line) or a
 * squash commit ("title (#N)"). Other commits are not pull requests.
 */
export function pullRequestsFromLog(raw) {
  const prs = [];
  for (const rec of String(raw ?? "").split("\x1e")) {
    const [subject = "", body = ""] = rec.replace(/^\n+/, "").split("\x1f");
    const merge = /^Merge pull request #(\d+) from \S+/.exec(subject);
    if (merge) {
      const title =
        body
          .split("\n")
          .find((l) => l.trim())
          ?.trim() ?? "";
      prs.push({ number: Number(merge[1]), title });
      continue;
    }
    const squash = /^(.*\S)\s+\(#(\d+)\)$/.exec(subject.trim());
    if (squash) prs.push({ number: Number(squash[2]), title: squash[1] });
  }
  return prs;
}

/** released | blocked | neutral, from a run's jobs (see the header). */
export function classifyRun(jobs) {
  const list = Array.isArray(jobs) ? jobs : [];
  if (
    list.some((j) => j.name === "publish-release" && j.conclusion === "success")
  )
    return "released";
  if (
    list.some(
      (j) => !NOT_A_RELEASE_STEP.has(j.name) && j.conclusion === "failure"
    )
  )
    return "blocked";
  return "neutral";
}

/**
 * Runs newest first, each { event, verdict }. Counts the blocked AUTOMATIC
 * runs before the newest released one (any door's release ends a streak:
 * a tag that publishes proves the checks pass). Neutral runs are skipped.
 */
export function blockedStreak(runs) {
  let streak = 0;
  for (const r of runs) {
    if (r.verdict === "released") break;
    if (r.verdict === "blocked" && AUTOMATIC_EVENTS.has(r.event)) streak++;
  }
  return streak;
}

/** The first real error of a job log ("##[error]…"), without its timestamp. */
export function firstError(log) {
  for (const line of String(log ?? "").split("\n")) {
    const i = line.indexOf("##[error]");
    if (i < 0) continue;
    const text = line.slice(i + "##[error]".length).trim();
    if (!text || /^Process completed with exit code/.test(text)) continue;
    return text.length > 300 ? `${text.slice(0, 297)}...` : text;
  }
  return null;
}

/** What `blocked` does now: open | resolved | quiet, and why. */
export function blockedAction({ currentVerdict, streak, openSession }) {
  if (currentVerdict === "released")
    return openSession
      ? { do: "resolved", why: "a release published again" }
      : { do: "quiet", why: "released; nothing was blocked" };
  if (streak < BLOCKED_THRESHOLD)
    return {
      do: "quiet",
      why: `${streak} blocked in a row (card at ${BLOCKED_THRESHOLD})`,
    };
  if (openSession)
    return { do: "quiet", why: `already open: session ${openSession.id}` };
  return {
    do: "open",
    why: `${streak} automatic releases in a row failed their checks`,
  };
}

/** The POST /focus-sessions body of the founder's card. */
export function blockedCard({
  workspaceId,
  userId,
  streak,
  blocker,
  lastRelease,
  firstBlockedRunId,
}) {
  const where = blocker?.step
    ? `"${blocker.job} / ${blocker.step}"`
    : `"${blocker?.job ?? "a release job"}"`;
  const why = [
    `${streak} automatic releases in a row failed at ${where}`,
    blocker?.error ? `: ${blocker.error}` : "",
    `. Last release: ${lastRelease?.id ?? "none found"}`,
    lastRelease?.createdAt ? ` (${lastRelease.createdAt.slice(0, 10)})` : "",
    ". No pod gets a fix until this is green.",
  ].join("");
  return {
    workspaceId,
    userId,
    title: BLOCKED_TITLE,
    goal: BLOCKED_GOAL,
    correlationId: `release-blocked-${firstBlockedRunId}`,
    outcomes: [
      {
        key: "releases-flow",
        kind: "fact",
        label: "A release publishes again",
        verify: {
          kind: "judge",
          hint: `gh release list -R Synap-core/backend shows a release newer than ${lastRelease?.id ?? "the last one"}`,
        },
      },
      {
        key: "fix-owner",
        label: "Someone owns the fix",
        owner: "human",
        blockedReason: "decision",
        why: why.slice(0, 500),
        unblocks: "the next fast release and every stable tag",
        ask: {
          mode: "act",
          urgency: "today",
          url: blocker?.url,
          steps: [
            "Read the failing step (link)",
            "Hand it to an agent, or fix it (a main-red fix when it is main's red)",
            "Check that `pnpm release status` shows releases flowing again",
          ],
        },
      },
    ],
  };
}

// ── GitHub and git reads ────────────────────────────────────────────────────

function gh(args) {
  return execFileSync("gh", args, {
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
}
const ghJson = (path) => JSON.parse(gh(["api", path]));
function git(args) {
  return execFileSync("git", args, {
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  }).trim();
}

export function repoName() {
  if (process.env.GITHUB_REPOSITORY) return process.env.GITHUB_REPOSITORY;
  return "Synap-core/backend";
}

/** A channel's releases, newest first: fast = main-<sha7>, stable = vX.Y.Z. */
function releasesOf(repo, channel) {
  const rows = ghJson(`repos/${repo}/releases?per_page=50`);
  const match = (t) =>
    channel === "fast" ? /^main-[0-9a-f]{7}$/.test(t) : !!parseVersion(t);
  return rows
    .filter((x) => !x.draft && match(x.tag_name))
    .sort((a, b) => b.created_at.localeCompare(a.created_at))
    .map((r) => ({
      id: r.tag_name,
      createdAt: r.created_at,
      target: r.target_commitish,
      url: r.html_url,
    }));
}
const latestRelease = (repo, channel) => releasesOf(repo, channel)[0] ?? null;

/**
 * The newest of `releases` (newest first) whose commit passed the security
 * review, how many newer ones it skips, and the newest one's own verdict.
 * A failed review stops the search: what it found is in the older commits
 * too until someone shows otherwise, so an older pass must not hide it.
 */
export function pickReviewed(releases, review) {
  for (const [skipped, release] of releases.entries()) {
    const r = review(release.target);
    if (r.verdict === "passed") return { release, skipped, review: r };
    if (r.verdict === "failed")
      return { release: null, failed: release, review: r };
  }
  return { release: null };
}

/** Recent runs of the release workflow, newest first, each with its verdict and blocker. */
function recentRuns(repo, limit = 15) {
  const runs = ghJson(
    `repos/${repo}/actions/workflows/${WORKFLOW}/runs?per_page=${limit}`
  ).workflow_runs;
  return runs.map((run) => {
    const jobs = ghJson(
      `repos/${repo}/actions/runs/${run.id}/jobs?per_page=50`
    ).jobs;
    const verdict = classifyRun(jobs);
    let blocker = null;
    if (verdict === "blocked") {
      const job = jobs.find(
        (j) => !NOT_A_RELEASE_STEP.has(j.name) && j.conclusion === "failure"
      );
      const step =
        job.steps?.find((s) => s.conclusion === "failure")?.name ?? null;
      let error = null;
      try {
        error = firstError(
          gh(["api", `repos/${repo}/actions/jobs/${job.id}/logs`])
        );
      } catch {
        error = "(the job log could not be read: open the link)";
      }
      blocker = { job: job.name, step, error, url: job.html_url };
    }
    return {
      id: run.id,
      event: run.event,
      status: run.status,
      conclusion: run.conclusion,
      createdAt: run.created_at,
      branch: run.head_branch,
      url: run.html_url,
      verdict,
      blocker,
    };
  });
}

/**
 * The pull requests in `to` and not in `from`, merged after `from`'s commit.
 * The date floor is load-bearing: main also holds an older history merged in
 * later, whose commits are not ancestors of v1.2.9, so `v1.2.9..main` alone
 * (first-parent or not) counts #1 onwards: 1,425 "new" pull requests where 498
 * were merged (measured 2026-12-07).
 */
export function prsBetween(from, to) {
  const since = git(["log", "-1", "--format=%cI", from]);
  return pullRequestsFromLog(
    git(["log", `--since=${since}`, "--format=%s%x1f%b%x1e", `${from}..${to}`])
  );
}

/** Migration files added between two commits (a tree diff: immune to the merged-in history). */
function migrationsBetween(from, to) {
  return git([
    "diff",
    "--name-only",
    "--diff-filter=A",
    from,
    to,
    "--",
    MIGRATIONS_DIR,
  ])
    .split("\n")
    .filter((f) => f.endsWith(".sql")).length;
}

function behind(ref) {
  return {
    prs: prsBetween(ref, "origin/main").length,
    migrations: migrationsBetween(ref, "origin/main"),
  };
}

const lastStableTag = () =>
  git(["tag", "-l", "v*", "--sort=-v:refname"])
    .split("\n")
    .find((t) => parseVersion(t)) ?? null;

// ── commands ────────────────────────────────────────────────────────────────

async function status(argv) {
  const repo = repoName();
  git(["fetch", "--quiet", "--tags", "origin", "main"]);
  const fast = latestRelease(repo, "fast");
  const stableTag = lastStableTag();
  const runs = recentRuns(repo);
  const streak = blockedStreak(runs);
  const newestBlocked = runs.find((r) => r.verdict === "blocked");
  const waiting = runs.filter((r) => r.status === "waiting");
  const out = {
    fast: fast && { ...fast, behind: behind(fast.target) },
    stable: stableTag && {
      id: stableTag,
      date: git(["log", "-1", "--format=%cs", stableTag]),
      behind: behind(stableTag),
    },
    blocked: streak > 0 ? { streak, ...newestBlocked.blocker } : null,
    waitingForApproval: waiting.map((r) => ({
      event: r.event,
      branch: r.branch,
      url: r.url,
    })),
    runs: runs.map(({ blocker: _b, ...r }) => r),
  };
  if (argv.includes("--json")) return console.log(JSON.stringify(out, null, 2));

  const line = (label, rel) =>
    rel
      ? `${label.padEnd(7)} ${rel.id.padEnd(13)} ${rel.date ?? rel.createdAt.slice(0, 16).replace("T", " ")}   ${rel.behind.prs} pull requests, ${rel.behind.migrations} migrations behind main`
      : `${label.padEnd(7)} none found`;
  console.log(line("fast", out.fast));
  console.log(line("stable", out.stable));
  console.log("");
  if (out.blocked) {
    console.log(
      `BLOCKED: ${streak} automatic release(s) in a row failed at "${out.blocked.job} / ${out.blocked.step}"`
    );
    if (out.blocked.error) console.log(`  ${out.blocked.error}`);
    console.log(`  ${out.blocked.url}`);
  } else {
    console.log(
      "Releases flow: the newest automatic runs did not fail their checks."
    );
  }
  for (const w of out.waitingForApproval)
    console.log(`WAITING FOR YOUR APPROVAL (${w.event} ${w.branch}): ${w.url}`);
  console.log("\nLast runs:");
  for (const r of runs.slice(0, 8))
    console.log(
      `  ${r.createdAt.slice(0, 16).replace("T", " ")}  ${r.event.padEnd(17)} ${r.branch.padEnd(8)} ${r.verdict}`
    );
  console.log("\nCut a stable release: pnpm release stable --dry-run");
}

function flag(argv, name) {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : undefined;
}

async function stable(argv) {
  const repo = repoName();
  const dryRun = argv.includes("--dry-run");
  git(["fetch", "--quiet", "--tags", "origin", "main"]);
  const fasts = releasesOf(repo, "fast");
  if (fasts.length === 0)
    throw new Error(
      "no fast release found: nothing has passed the release checks to tag"
    );
  const picked = pickReviewed(fasts, (sha) => readReview(repo, sha));
  if (picked.failed)
    throw new Error(
      `the security review of ${picked.failed.id} failed: ${picked.review.note} ${picked.review.report ?? ""}`
    );
  if (!picked.release)
    throw new Error(
      `no recent fast release passed the security review. Run the pod playbook "Review security before a release" on ${fasts[0].id} (${fasts[0].target}).`
    );
  const fast = picked.release;
  const sha = fast.target;
  if (!/^[0-9a-f]{40}$/.test(sha))
    throw new Error(`fast release ${fast.id} names no commit (${sha})`);
  try {
    git(["merge-base", "--is-ancestor", sha, "origin/main"]);
  } catch {
    throw new Error(`${fast.id} (${sha}) is not on origin/main`);
  }
  const last = lastStableTag();
  if (!last) throw new Error("no stable tag v*.*.* found to continue from");
  try {
    git(["merge-base", "--is-ancestor", sha, last]);
    console.log(`${last} already contains ${fast.id}: nothing new to release.`);
    return;
  } catch {
    // not contained: there is something to release
  }
  const version =
    flag(argv, "--version") ??
    nextVersion(last, flag(argv, "--bump") ?? "patch");
  if (!parseVersion(version)) throw new Error(`not a stable tag: ${version}`);
  if (git(["tag", "-l", version])) throw new Error(`${version} already exists`);

  const prs = prsBetween(last, sha);
  const migrations = migrationsBetween(last, sha);
  const runs = recentRuns(repo);
  const streak = blockedStreak(runs);

  const message = [
    version,
    "",
    `${prs.length} pull requests and ${migrations} new migrations since ${last}. Commit ${sha} (fast release ${fast.id}).`,
    "",
    ...prs.map((p) => `- #${p.number} ${p.title}`),
  ].join("\n");

  console.log(
    `Release ${version} = ${fast.id} (${sha.slice(0, 9)}, ${fast.createdAt.slice(0, 10)})`
  );
  console.log(
    `Security review: passed. ${picked.review.note} ${picked.review.report ?? ""}`
  );
  if (picked.skipped > 0)
    console.log(
      `${picked.skipped} newer fast release(s) are not reviewed and stay out of this one.`
    );
  console.log(
    `Since ${last}: ${prs.length} pull requests, ${migrations} new migrations.`
  );
  for (const p of prs.slice(0, 25)) console.log(`  #${p.number} ${p.title}`);
  if (prs.length > 25)
    console.log(`  ...and ${prs.length - 25} more (all in the tag message)`);
  if (streak > 0)
    console.log(
      `\nWARNING: releases are blocked (${streak} in a row): the tag's run will likely fail the same check. See: pnpm release status`
    );
  console.log(
    "\nOnce you approve the `production` deployment of its run, every client pod that is not pinned updates to it."
  );
  if (dryRun) return console.log("\n--dry-run: nothing tagged.");

  if (!argv.includes("--yes")) {
    const rl = createInterface({
      input: process.stdin,
      output: process.stdout,
    });
    const answer = (await rl.question(`\nTag and push ${version}? [y/N] `))
      .trim()
      .toLowerCase();
    rl.close();
    if (answer !== "y" && answer !== "yes")
      return console.log("Nothing tagged.");
  }
  git(["tag", "-a", version, sha, "-m", message]);
  git(["push", "origin", `refs/tags/${version}`]);
  console.log(`Pushed ${version}.`);
  for (let i = 0; i < 12; i++) {
    const run = ghJson(
      `repos/${repo}/actions/workflows/${WORKFLOW}/runs?event=push&per_page=5`
    ).workflow_runs.find((r) => r.head_branch === version);
    if (run)
      return console.log(
        `Approve its \`production\` deployment here when it asks: ${run.html_url}`
      );
    await new Promise((r) => setTimeout(r, 5000));
  }
  console.log(
    `Its run has not shown yet: https://github.com/${repo}/actions/workflows/${WORKFLOW}`
  );
}

async function blocked(env = process.env, fetchImpl = globalThis.fetch) {
  const repo = repoName();
  const runId = Number(env.RUN_ID);
  if (!runId) throw new Error("RUN_ID is not set");
  const runs = recentRuns(repo, 20);
  // RUN_ID is the release run that just finished (release-blocked.yml passes
  // github.event.workflow_run.id): it must be one of docker-publish.yml's.
  const current = runs.find((r) => r.id === runId);
  if (!current)
    throw new Error(
      `run ${runId} is not among the last 20 runs of ${WORKFLOW}`
    );
  const streak = blockedStreak(runs);
  const pod = podClient(env, fetchImpl);
  let open = null;
  let sessions = [];
  if (pod) {
    try {
      sessions = await pod.activeSessions();
      open = sessions.find((s) => s.title === BLOCKED_TITLE) ?? null;
    } catch (err) {
      console.log(
        `::warning::pod sessions could not be read (${err.message}): nothing posted`
      );
      return;
    }
  }
  const action = blockedAction({
    currentVerdict: current.verdict,
    streak,
    openSession: open,
  });
  console.log(
    `run ${runId}: ${current.verdict}; streak ${streak}; ${action.do} (${action.why})`
  );
  if (action.do === "quiet") return;
  if (!pod) {
    console.log(
      "No pod configured (SYNAP_POD_URL / SYNAP_OBS_KEY / SYNAP_POD_WORKSPACE_ID): nothing posted."
    );
    return;
  }
  try {
    if (action.do === "resolved") {
      const rel = latestRelease(repo, "fast");
      await pod.postToSession(
        open.id,
        `Releases flow again: ${rel?.id ?? "a release"} published (${current.url}). Close this session once you have read it.`
      );
      console.log(`posted to session ${open.id}`);
      return;
    }
    const userId =
      env.SYNAP_POD_USER_ID || sessions.find((s) => s.userId)?.userId;
    if (!userId)
      throw new Error(
        "the founder's user id is unknown: set SYNAP_POD_USER_ID"
      );
    const blockedRuns = runs.filter(
      (r) => r.verdict === "blocked" && AUTOMATIC_EVENTS.has(r.event)
    );
    const body = blockedCard({
      workspaceId: env.SYNAP_POD_WORKSPACE_ID,
      userId,
      streak,
      blocker: (current.verdict === "blocked" ? current : blockedRuns[0])
        .blocker,
      lastRelease: latestRelease(repo, "fast"),
      firstBlockedRunId: blockedRuns.slice(0, streak).at(-1)?.id ?? runId,
    });
    const res = await pod.createSession(body);
    console.log(
      `opened ${BLOCKED_TITLE}: ${JSON.stringify(res?.session?.id ?? res?.status ?? res)?.slice(0, 120)}`
    );
  } catch (err) {
    console.log(`::warning::the pod refused the post (${err.message})`);
  }
}

function usage() {
  console.log(
    "pnpm release status [--json]\npnpm release stable [--bump patch|minor|major | --version vX.Y.Z] [--dry-run] [--yes]\nnode scripts/ci/release.mjs blocked   (CI)"
  );
}

async function main() {
  const [cmd, ...argv] = process.argv.slice(2);
  if (cmd === "status") return status(argv);
  if (cmd === "stable") return stable(argv);
  if (cmd === "blocked") return blocked();
  usage();
  process.exitCode = cmd ? 2 : 0;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  main().catch((err) => {
    console.error(`release: ${err.message}`);
    process.exit(1);
  });
}
