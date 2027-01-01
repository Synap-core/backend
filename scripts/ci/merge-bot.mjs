#!/usr/bin/env node
/**
 * merge-bot.mjs: the backend merge bot (founder, 2026-10-29 ~11:35Z).
 * ===================================================================
 *
 * ── WHY ──────────────────────────────────────────────────────────────────────
 * Measured 2026-10-29: 0 of 292 backend merges since 20 Oct went through the
 * merge queue (0 of 73 merge_group head shas are on main). Every merge was an
 * admin bypass by the founder, the only person allowed to land. Overnight
 * 28→29 Oct, 5 PRs bypass-merged at 01:00Z made main red; the fix (#489) was
 * green at 01:55Z and waited 8 h for the founder to wake (merged 09:54Z). In
 * that window 33 PR CI runs ran and 0 were green, and once main was fixed
 * nothing re-ran the PRs that were red only because of main.
 *
 * ── WHAT IT DOES ─────────────────────────────────────────────────────────────
 * A. ENQUEUE. A PR enters the merge queue (GraphQL `enqueuePullRequest`, with
 *    `expectedHeadOid` = the head the checks judged) when ALL hold
 *    (enqueueReasons):
 *      - the shared PR gates (prGates): open, base main, not a draft, not a
 *        `negctl/*` branch, not from a fork;
 *      - its body names a pod session (podSessionFromBody,
 *        scripts/pod-observation.mjs: the one parser of that line), or it
 *        is Dependabot's (isDependabotAuthor: opened by Dependabot, and
 *        every commit made and signed by Dependabot, dependabotOnly; a PR on
 *        a `dependabot/*` branch that fails either waits for the founder);
 *      - a PR titled `fix…` names the problem it closes: `Fixes-finding:
 *        <id>`, `Fixes-report: <id>` or `Fixes-finding: none (<reason>)`
 *        (needsProblemName, reading fix-names.mjs; founder, 1 Jan 2027).
 *        Not asked of a main-red fix, a revert, a bot's PR, or a PR already
 *        in the queue (the queue keeps it; if it drops out, it is asked);
 *      - it is not CONFLICTING and not already queued (a conflict GitHub
 *        finds only at the enqueue is a skip too, never a red pass:
 *        NOT_MERGEABLE);
 *      - it carries no commit of another OPEN PR that is older than it
 *        (sharedCommitOf): 29 Oct 2026, all 5 `invalid_merge_commit` queue
 *        removals were PRs carrying the commits of another PR still unmerged
 *        in the queue (#515 and #516 carried #503's 2be3cd7fd; #335 carried
 *        #332's), while PRs sharing commits only with an already-merged PR
 *        were never removed. It waits for that PR to land. The commits come
 *        with the open-PR listing (GraphQL, the oldest 100 of each PR: a
 *        stacked branch's borrowed commits are its oldest), so the check
 *        costs no extra call. A dependent that rides (C) and carries its
 *        dependency's commits waits for it to land like any other;
 *      - every live required check of main (at least release-gate-wait.mjs
 *        REQUIRED_CHECKS), posted by GitHub Actions, is `success` on its head;
 *      - every `Depends-On:` line has landed, or rides (C);
 *      - every `Companion:` line that names app-bases is on app-bases main:
 *        the app lands first (founder, 2026-12-27, plan 5870b941 §1.4: twice
 *        a companion that was to follow never landed and main stayed red
 *        16-27 h). Read as a Depends-On is (evaluateDependency): a read that
 *        fails holds. A line that does not parse holds too. The held PR is
 *        told why, once (COMPANION_MARKER). Companions in other repos do not
 *        hold;
 *      - if it touches CI or test infrastructure (INFRA_PATHS): a PR that
 *        edits what judges it could certify itself, so it waits
 *        INFRA_HOLD_HOURS after its required checks went green (greenSince).
 *        The founder's `prcheck` enqueues it at once;
 *        Dependabot's PRs do not wait (founder, 2026-10-30: 4 green action
 *        bumps waited a night for him; dependabot.yml bumps only actions);
 *      - no maintainer holds it: their latest `/hold` or `/unhold` comment
 *        (on its own line) is not `/hold` (holdOf);
 *      - main is not red, unless the PR jumps (B): while main's latest
 *        finished push run failed, only jumpers are enqueued (founder default,
 *        2026-10-29; MERGE_BOT_ENQUEUE_WHILE_RED=true overrides it).
 *    It never merges, never uses admin, never calls `gh pr merge`.
 * B. JUMP (jumpReason): enqueued with `jump: true` (front of the queue; GitHub
 *    rebuilds the groups in flight):
 *      - while main is red: a main-red fix (branch `fix/main-red-*`, the
 *        culprit finder's `fix/main-red-revert-*` included; or a title
 *        `fix: main red` / `fix(<scope>): main red`) or a revert (a title
 *        starting `Revert "`, GitHub's revert button);
 *      - at any time: a PR labelled `security` (labels need triage rights; a
 *        branch or a title anyone can write does not count).
 *    If GitHub refuses the jump, it is enqueued without it, and said. A PR
 *    that rides behind its dependency (C) never jumps ahead of it.
 * C. DEPENDENTS RIDE WITH THEIR DEPENDENCY. A PR whose only unmet Depends-On
 *    is an open PR of THIS repo already IN the merge queue is enqueued (behind
 *    it: the queue appends). The hold (scripts/layout/hold.mjs) lets its queue
 *    run pass only when the group's first-parent line merges the dependency's
 *    head, so both are tested together and land in order. Safe only when
 *    "Dependencies merged" is a REQUIRED check: riding is ON only when main's
 *    live rules say so (liveRequiredChecks); otherwise a dependent waits for
 *    its dependency to merge.
 * D. MAIN'S VICTIMS RUN AGAIN. After main's latest red→green transition of
 *    the last 24 h (mainRedWindow), or a main-red fix merged in the last 24 h
 *    (mainRedFixWindow, below), every open, non-draft, non-queued PR whose
 *    latest CI run FAILED and was CREATED in the window (from the first red
 *    push to the green run's end; for a fix, before it merged) gets ONE fresh
 *    CI run (victimReasons), at most MAX_TOGGLES_PER_SWEEP per sweep.
 *    NOT `gh run rerun --failed`: a re-run reuses the run's GITHUB_SHA, which
 *    for a pull_request run is GitHub's test merge AS IT WAS, red main
 *    included. Seen on run 40594912129: attempt 1 (22:31Z) and attempt 2
 *    (00:23Z) both checked out `8ffc467 Merge 9052fa2 into bc1ac5e`, while
 *    main had moved on to 9969f07. A draft→ready toggle alone does not do
 *    either: GitHub does not rebuild an idle PR's test merge when main moves.
 *    30 Oct: #561 went red at 20:48Z on main's red, main was green at
 *    22:01Z, and five sweeps (22:01-22:42Z) all logged "test merge not yet
 *    rebuilt on main's tip" for every victim; hours later #564's test merge
 *    still sat on the red 724f54be5. So for a branch BEHIND main the bot
 *    brings main in: the REST update-branch (a merge, never a rebase, with
 *    `expected_head_sha` = the head it judged, so a PR pushed meanwhile is
 *    left alone), which pushes a merge commit and starts a fresh CI on a head
 *    that holds main's fix. Only a branch already up to date (its head holds
 *    main's tip, so any test merge has the head's tree) is toggled draft →
 *    ready instead (`ready_for_review` is a ci.yml trigger). A conflicting
 *    PR, or one whose mergeability GitHub is still computing, is left for the
 *    next sweep. A queued PR is never touched: a draft leaves the queue.
 *    The app has no `workflows` permission, so GitHub may refuse an update
 *    that brings in a change under .github/workflows/. Any refused update is
 *    told once, on the marker, and a person runs `gh pr update-branch <n>`.
 *    ONCE per window: after the run it posts a neutral check run
 *    "Re-run after main green" on the PR's head with external_id
 *    `main-green-<green run id>` (or `main-red-fix-<PR number>`); a PR
 *    carrying it for that window is skipped. (A re-run PR's newest run is also created after the window, so
 *    it no longer reads as a victim either.)
 *    A MAIN-RED FIX OPENS A WINDOW TOO (mainRedFixWindow), whatever made the
 *    PRs red. 1-2 Dec 2026: a security advisory turned Preflight's audit red
 *    on every PR while main's push CI stayed green, so no red→green window
 *    existed; after the fix (#1503, merged 13:42:11Z) the 13:42Z sweep logged
 *    "no red→green transition to answer" and #1500-#1502 stayed red until a
 *    person merged main into each by hand at 13:53Z. So when a main-red fix
 *    (isMainRedFix: `fix/main-red-*`, the culprit finder's reverts included,
 *    or a `fix: main red` title) merged into main in the last
 *    WINDOW_MAX_AGE_HOURS, and main is not red, every PR whose latest CI run
 *    FAILED and was CREATED before that merge is a victim the same way, once
 *    per fix (external_id `main-red-fix-<PR number>`). A PR red for its own
 *    reason is run again too, and stays red: it was tested on today's main.
 *    Both windows share one sweep: one cap, a PR is run again once per sweep,
 *    and a marker of either open window on its head keeps it from the other.
 *    The marker sits on the head the bot judged: after an update-branch the
 *    new head carries none, so a PR whose fresh run fails on its own, created
 *    before a LATER fix merged, is run again once for that fix. One run per
 *    fix merge, by design.
 * E. A /hold TAKES A QUEUED PR OUT (dequeueReason). A `/hold` only kept a PR
 *    from being enqueued: #1080 (16 Nov) was enqueued at 22:56Z, held at
 *    22:58Z and merged at 23:08Z. Every pass now takes out of the queue
 *    (GraphQL `dequeuePullRequest`) each queued PR whose maintainer's latest
 *    `/hold` or `/unhold` is `/hold` (holdOf), and comments on it. Only a
 *    PERSON's enqueue AFTER the hold keeps it in: the founder's prcheck lets
 *    a held PR go; the bot's own enqueue never does (it raced the hold). An
 *    `/unhold` lets the next pass enqueue it again (A).
 * F. STALE PRs DO NOT ROT (sweepDecisions, staleSweep; lane H9, 11 Dec 2026).
 *    10 Dec 2026: eight PRs of dead lanes sat conflicting, or red on a stale
 *    base, for up to a week, and only hours of hand update-branch and merge
 *    work cleared them; the rule "a draft with no push for 48 h is closed"
 *    had no enforcer. On sweeps only, after A-E, oldest activity first:
 *      - STALE = the newest of its head commit's date and its author's last
 *        comment is over STALE_HOURS old. GitHub signals only: the pod
 *        session's own activity cannot be read from the workflow.
 *      - stale, MERGEABLE, its checks red (statusCheckRollup FAILURE/ERROR)
 *        and behind main (compare behind_by > 0), main green: ONE
 *        update-branch, with one comment carrying `<!-- stale-sweep: updated
 *        <head> -->`. Never again at that head, nor at the merge commit the
 *        update made (its first parent is a marked head): one update per
 *        push. A green or pending stale PR is left alone (the merge queue
 *        tests it with main anyway).
 *      - stale and CONFLICTING: ONE comment per head (`conflict <head>`)
 *        naming the conflict and the `Pod session:` line; nothing pushed.
 *      - a DRAFT idle STALE_DRAFT_HOURS: ONE comment per head saying where
 *        its work stands; CLOSED (after its comment) only when the
 *        repository variable STALE_DRAFT_CLOSE is `true` (default off).
 *      - never on: /hold, a `hold` or `security` label, a negctl branch, a
 *        main-red fix, Dependabot, a fork, a base other than main, a queued
 *        PR, a PR this pass already acted on.
 *      - G (lane H9b, 14 Dec 2026): a PR the merge queue failed
 *        MAX_QUEUE_FAILURES_PER_HEAD times at its head (the same
 *        queueFailureTimesSince derivation that holds it from enqueue) gets
 *        ONE comment per head (`queue-failed <head>`), at once (no staleness
 *        threshold), BEFORE the other comments, naming the failed queue runs
 *        and steps when readable. #1869 sat 3 days green and rejected twice
 *        with only a log line. Not when its author commented after the last
 *        failure; shares the comment budget.
 *    Bounded: MAX_SWEEP_UPDATES updates and MAX_SWEEP_COMMENTS comments per
 *    pass, and no update while more than MAX_QUEUED_RUNS_FOR_UPDATES
 *    workflow runs are queued. Markers are read from the last 50 comments.
 *    A failure is a warning, never a red pass.
 * H. DRAFTS WAIT FOR THE QUEUE (scripts/ci/queue-first.mjs, founder
 *    2026-12-31). While the merge queue has an entry a draft's CI skips its
 *    jobs; every enqueue pass that finds the queue empty (and enqueued
 *    nothing) starts those runs again, with the job's GITHUB_TOKEN.
 * I. A GREEN PR IS TOLD WHY IT IS NOT QUEUED (notQueuedWhy). 31 Dec 2026:
 *    #3204, #3213 and #3215 sat outside the queue for a missing
 *    `Pod session:` line that only this log named. A PR whose required checks
 *    are green gets ONE comment per set of reasons of NOT_QUEUED_KINDS: those
 *    the PR page does not show and no other comment says (not a red check, a
 *    conflict, a draft, a hold, a companion or a red main). At most
 *    MAX_WHY_COMMENTS per pass; a failed comment is a warning.
 * J. A QUEUE FAILURE IS SORTED FIRST (scripts/ci/queue-failure.mjs; founder,
 *    31 Dec 2026). GitHub removes a PR with the same `failed_checks` for a type
 *    error and for a Docker Hub outage. Each removal at the PR's head is read:
 *      - infrastructure: it does not count toward MAX_QUEUE_FAILURES_PER_HEAD,
 *        so A lets the PR back in, at most MAX_INFRA_RETRIES_PER_HEAD times;
 *      - a real failure: the PR gets one comment (the failing test, the run,
 *        the `Pod session:` line), THEN goes back to draft (draftQueueFailed).
 *        In that order: the pod ignores a draft's red checks, so a conversion
 *        nobody was told of would lose the signal. No comment, no draft. The
 *        marker names the queue run: said once, while a refused conversion is
 *        tried again by the next pass. Marked ready again, the PR is judged
 *        anew. Never while main is red, nor on what the sweep leaves alone
 *        (sweepExclusion: /hold, the `hold` and `security` labels, a main-red
 *        fix, Dependabot);
 *      - unknown: as before J, it counts and nothing more is said (G still
 *        speaks at the second).
 *    A draft keeps its green checks and its branch; nothing is cancelled (only
 *    a closed PR's runs are). It starts "Early tripwires" (draft-tests.yml),
 *    and marking it ready starts its CI. The 48 h of F count from the comment.
 * K. A /hold MAY SAY WHY AND UNTIL WHEN (holdTerms, settleHolds), on its own
 *    line: `/hold: <reason>`, `/hold until #<n> merged`, `/hold until
 *    2027-01-15` or `2027-01-15T14:00Z` (UTC), each end with an optional
 *    `: <reason>`. Once #<n> is merged into main, or the time has come, the
 *    hold counts as not written (an earlier `/hold` still stands) and the PR
 *    is told once. An end that cannot be read holds until `/unhold`. A bare
 *    `/hold` is unchanged.
 * L. TWO PRs ON THE SAME FILES (sameFiles). On sweeps, while the queue holds an
 *    entry, a ready PR that changes a file a queued PR changes gets ONE comment
 *    per head: a warning, never a gate. Read in one GraphQL listing (the first
 *    100 files of each PR); generated files do not count.
 *
 * ── IDENTITY ─────────────────────────────────────────────────────────────────
 * Events made with the Actions GITHUB_TOKEN start no workflow run (except
 * workflow_dispatch and repository_dispatch; docs "GITHUB_TOKEN"). A
 * merge_group run is attributed to whoever enqueued (74 of 74 merge_group CI
 * runs on 29 Oct name the enqueuer as actor), so a GITHUB_TOKEN enqueue would
 * queue a PR whose required checks never start; the same holds for a
 * GITHUB_TOKEN ready_for_review. Every WRITE that must start CI therefore uses
 * the "Synap Merge Bot" GitHub App's installation token (MERGE_BOT_TOKEN:
 * contents + pull requests write, installed on backend only, NOT on the
 * ruleset's bypass list; its secrets live only in environment `ci-bots`,
 * deployable from main only). Reads, and the marker check run, use the job's
 * GITHUB_TOKEN (GH_TOKEN).
 * FAIL-SAFE: no MERGE_BOT_TOKEN (the app or its secrets absent, or the mint
 * failed) = judge and log everything, write nothing, exit 0.
 *
 * ── WHEN ─────────────────────────────────────────────────────────────────────
 * .github/workflows/merge-bot.yml: on every completed CI run (a PR's run
 * judges that PR only; a main push run sweeps), every 15 min and on demand
 * (sweep). One concurrency group, so two passes never run at once. Its one
 * pending slot goes to the newest pass, so on a busy day every waiting sweep
 * is replaced by a PR's pass (30 Dec: none finished for 2 h, green PRs waited
 * outside the queue): a PR's pass judges every PR when no sweep has finished
 * in the last 15 min (sweepIsDue). A sweep
 * runs E, D, A, then F over every open PR. A maintainer's comment holding a
 * `/hold` line starts a pass at once (issue_comment) that runs E ONLY: it has
 * its own concurrency group (one per PR, so an unrelated comment's skipped
 * run never replaces an enqueue pass), and therefore never enqueues.
 *
 * Env: GITHUB_REPOSITORY, GITHUB_EVENT_NAME, GITHUB_EVENT_PATH, GH_TOKEN
 * (reads, checks: write), MERGE_BOT_TOKEN (writes), LAYOUT_TOKEN (optional:
 * the Reader App, to read a private repo's Depends-On target),
 * MERGE_BOT_DRY_RUN=true|1 (judge, write nothing; `--dry-run` likewise),
 * MERGE_BOT_ENQUEUE_WHILE_RED=true (override the red-main default of A),
 * STALE_DRAFT_CLOSE=true (F closes stale drafts; from the repository
 * variable), GITHUB_STEP_SUMMARY (F's decisions go to the job summary).
 * Transport: the `gh` CLI (`gh api`), so the tripwire drives it with a fake.
 */
import { execFileSync } from "node:child_process";
import { appendFileSync, readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import {
  CHECK_NAME as HOLD_CHECK,
  requiredContextsOf,
  rideTheQueue,
} from "../layout/hold.mjs";
import {
  evaluateAll,
  githubClient,
  loadLayout,
  parseCompanions,
  parseDependsOn,
  repoNamed,
  verdictOf,
} from "../layout/layout.mjs";
import { podSessionFromBody } from "../pod-observation.mjs";
import { releaseHeldDrafts } from "./queue-first.mjs";
import {
  FIX_NAMES_HELD,
  isFixTitle,
  namesItsProblem,
  sayFixNames,
} from "./fix-names.mjs";
import { queueReader, shown } from "./queue-failure.mjs";
import { CI_WORKFLOW, REQUIRED_CHECKS } from "./release-gate-wait.mjs";

/** The GitHub Actions app: the only integration whose checks the ruleset reads. */
export const GITHUB_ACTIONS_APP_ID = 15368;
/** The once-only marker posted on a re-run PR's head. */
export const RERUN_CHECK_NAME = "Re-run after main green";
/** A red window older than this is history: no victim is looked for. */
export const WINDOW_MAX_AGE_HOURS = 24;
/** A sweep must have finished within this time, else a PR's own pass is one. */
export const SWEEP_EVERY_MS = 15 * 60_000;
/** The events whose pass is always a sweep (merge-bot.yml). */
const SWEEP_EVENTS = new Set(["schedule", "workflow_dispatch", "push"]);
/** At most this many victims get a fresh run per sweep (~6 jobs each, 20-job cap). */
export const MAX_TOGGLES_PER_SWEEP = 5;
/**
 * A green PR that touches CI or test infrastructure is enqueued this long
 * after its required checks went green, unless a maintainer comments `/hold`
 * (founder, 2026-10-30: #520 and #522 waited a night for his prcheck). Two
 * hours to read what it changes in the checks that judge it.
 */
export const INFRA_HOLD_HOURS = 2;
/** The reason a green PR that touches CI or test infrastructure is not enqueued yet. */
export const INFRA_REASON = "touches CI/test infrastructure";
/** The once-only marker of the comment a companion hold posts on the PR. */
export const COMPANION_MARKER = "<!-- companion-hold -->";
/** At most this many "why it is not queued" comments per pass (section I). */
export const MAX_WHY_COMMENTS = 5;
/** Queue failures that were the machine's let a head back in this many times; the next one stops it (section J). */
export const MAX_INFRA_RETRIES_PER_HEAD = 3;
/** At most this many PRs go back to draft per pass (section J). */
export const MAX_QUEUE_DRAFTS = 5;
/** A queue failure older than this moves nothing to draft: its author has seen it, or G speaks. */
export const QUEUE_DRAFT_HOURS = 24;
/** At most this many "same files" warnings per pass (section L). */
export const MAX_SAME_FILES_COMMENTS = 5;
/** Files many PRs regenerate: two PRs changing one say nothing about each other. */
export const SHARED_FILES = [
  /(^|\/)pnpm-lock\.yaml$/,
  /(^|\/)generated\.d\.ts$/,
  /\.generated\.[a-z]+$/,
  /(^|\/)generated\//,
  /^docs\/reference\//,
];
/** Who may hold a PR with a `/hold` comment: people with write access. */
export const HOLD_ASSOCIATIONS = ["OWNER", "MEMBER", "COLLABORATOR"];

/**
 * CI and test infrastructure: a PR touching any of these edits what judges it
 * (the workflows, the change-aware skips, the ratchet and its baseline, the
 * tripwire set, the verdict scripts, the test configs, the hooks), so it could
 * certify itself; it is left to the founder. One list, matched by
 * isInfraPath. The tripwire derives every script the workflows run and fails
 * on one this list does not classify.
 */
export const INFRA_PATHS = [
  /^\.github\//,
  /^\.husky\//,
  /^ci\//,
  /^scripts\/ci\//,
  /^scripts\/ci-changes\.mjs$/,
  /^scripts\/test-ratchet/, // the ratchet, its shards, retry and baseline
  /^scripts\/test-floors?\.[a-z]+$/, // the per-package test floors and their reader
  /^scripts\/layout\//, // the Depends-On hold and the CI sibling layout
  /^scripts\/tripwires?[^/]*\.mjs$/, // which tripwires run
  /^scripts\/preflight\.mjs$/, // the "Preflight red" hold
  /^scripts\/check-[^/]+\.mjs$/, // check-* verdict scripts CI runs
  /^scripts\/strip-comments\.mjs$/, // the import graph reads code through it (which tests a PR runs)
  /^scripts\/smoke-test\.sh$/,
  /(^|\/)vitest[^/]*\.config\.[^/]+$/,
  /^turbo\.json$/,
];

export const isInfraPath = (path) =>
  INFRA_PATHS.some((re) => re.test(String(path ?? "")));

/** The infrastructure paths among a PR's files (REST pulls/<n>/files; a rename counts both names). */
export function infraFilesOf(files) {
  const hits = new Set();
  for (const f of files ?? [])
    for (const p of [f?.filename, f?.previous_filename])
      if (p && isInfraPath(p)) hits.add(p);
  return [...hits];
}

/** A main-red fix: branch `fix/main-red-*`, or title `fix: main red…` / `fix(x): main red…`. */
export function isMainRedFix(pr) {
  if (/^fix\/main-red-/i.test(pr?.headRefName ?? "")) return true;
  return /^fix(\([^)]*\))?!?:[ \t]*main red\b/i.test(
    String(pr?.title ?? "").trim()
  );
}

/** A revert: GitHub's button (title `Revert "…"`, branch `revert-<n>-…`) or a `fix: revert …` title. */
export function isRevert(pr) {
  const title = String(pr?.title ?? "").trim();
  return (
    /^Revert "/.test(title) ||
    /^fix(\([^)]*\))?!?:[ \t]*revert\b/i.test(title) ||
    /^revert-\d+-/.test(pr?.headRefName ?? "")
  );
}

/**
 * Must this PR name the problem it closes, and does it not? A `fix` title with
 * no such line. Never a main-red repair or a revert (they cannot wait), nor a
 * bot's PR (GraphQL `__typename`, or a `[bot]` login; Dependabot's branch too).
 */
export function needsProblemName(pr) {
  const bot =
    pr?.author?.__typename === "Bot" ||
    /\[bot\]$/i.test(pr?.author?.login ?? "") ||
    isDependabot(pr);
  return (
    !bot &&
    isFixTitle(pr?.title) &&
    !isMainRedFix(pr) &&
    !isRevert(pr) &&
    !namesItsProblem(pr?.body)
  );
}

/**
 * Why a PR goes to the FRONT of the queue, or null: "main-red fix" or
 * "revert" (only while main is red), "security fix" (the `security` label,
 * at any time). `mainRed` is true only when main is KNOWN red.
 */
export function jumpReason(pr, { mainRed = false } = {}) {
  const labels = (pr?.labels?.nodes ?? []).map((l) =>
    String(l?.name ?? "").toLowerCase()
  );
  if (labels.includes("security")) return "security fix";
  if (!mainRed) return null;
  if (isMainRedFix(pr)) return "main-red fix";
  if (/^Revert "/.test(String(pr?.title ?? "").trim())) return "revert";
  return null;
}

/** Opened by Dependabot itself (GraphQL names the bot `dependabot`). A branch name proves nothing: anyone with write access can push `dependabot/x`. */
export function isDependabotAuthor(pr) {
  const login = String(pr?.author?.login ?? "").toLowerCase();
  return login === "dependabot" || login === "dependabot[bot]";
}

/**
 * Every commit of a Dependabot PR made by Dependabot and signed (REST
 * pulls/<n>/commits): a person who pushed to its branch makes it a PR like
 * any other. Null = could not be read. Pure.
 */
export function dependabotOnly(commits) {
  if (!Array.isArray(commits) || !commits.length) return null;
  return commits.every(
    (c) =>
      String(c?.author?.login ?? "").toLowerCase() === "dependabot[bot]" &&
      c?.commit?.verification?.verified === true
  );
}

/** A PR's commit oids from the listing (GraphQL `commits`), or null when it was not read. Pure. */
export function commitOidsOf(pr) {
  const nodes = pr?.commits?.nodes;
  if (!Array.isArray(nodes)) return null;
  return nodes.map((n) => n?.commit?.oid).filter(Boolean);
}

/**
 * Every commit oid of the OPEN PRs → the numbers of the PRs carrying it,
 * oldest first. A merged or closed PR carries nothing: its commits are on
 * main or nowhere. Pure.
 */
export function commitCarriers(prs) {
  const carriers = new Map();
  for (const p of prs ?? []) {
    if (p?.state !== "OPEN") continue;
    for (const oid of commitOidsOf(p) ?? []) {
      const list = carriers.get(oid) ?? [];
      list.push(p.number);
      carriers.set(oid, list);
    }
  }
  for (const list of carriers.values()) list.sort((a, b) => a - b);
  return carriers;
}

/**
 * The first commit of `pr` that an OLDER open PR also carries, as
 * { owner, oid } (owner = the oldest open PR carrying it: the one the commit
 * belongs to), null when it carries none, "unread" when its own commits were
 * not read. The older PR is the one enqueued: the newer waits for it to
 * land. `carriers` (commitCarriers) holds OPEN PRs only, so a commit shared
 * with an already-merged PR never holds anything. Pure.
 */
export function sharedCommitOf(pr, carriers) {
  const oids = commitOidsOf(pr);
  if (!oids) return "unread";
  for (const oid of oids) {
    const owner = (carriers?.get(oid) ?? []).find((n) => n !== pr.number);
    if (owner !== undefined && owner < pr.number) return { owner, oid };
  }
  return null;
}

/**
 * Open PRs with a HIGHER number that carry a commit of `pr`. Those are
 * descendants: they cannot enter the merge queue while `pr` is open (the
 * queue removes a PR that holds another open PR's commits), so a Depends-On
 * from `pr` onto one of them can never be satisfied first. `[]` when this
 * PR's commits were not read — the caller already refuses an unread list.
 * Pure.
 */
export function descendantNumbers(pr, carriers) {
  const oids = commitOidsOf(pr);
  if (!oids) return [];
  const seen = new Set();
  const out = [];
  for (const oid of oids) {
    for (const n of carriers?.get(oid) ?? []) {
      if (n > pr.number && !seen.has(n)) {
        seen.add(n);
        out.push(n);
      }
    }
  }
  return out;
}

const HOLD_UNTIL_RE =
  /^\/hold until (?:#(\d+) merged|(\d{4}-\d\d-\d\d(?:T\d\d:\d\dZ)?))(?:\s*:\s*(.+))?$/i;

/**
 * What one line says of a hold, or null when it is not one: {} for a bare
 * `/hold`, else { reason?, pr? | time?, unread? } (section K). `unread`: it
 * asks for an end nobody can read, so it holds until `/unhold`. Pure.
 */
export function holdTerms(line) {
  const l = String(line ?? "").trim();
  if (l === "/hold") return {};
  const reason = /^\/hold\s*:\s*(.+)$/i.exec(l)?.[1];
  if (reason) return { reason };
  if (!/^\/hold until\b/i.test(l)) return null;
  const m = HOLD_UNTIL_RE.exec(l);
  const time = m?.[2] ? Date.parse(m[2]) : null;
  if (!m || Number.isNaN(time)) return { unread: true };
  return {
    ...(m[1] ? { pr: Number(m[1]) } : { time }),
    ...(m[3] ? { reason: m[3] } : {}),
  };
}

const commentLines = (c) =>
  String(c?.body ?? "")
    .split(/\r?\n/)
    .map((l) => l.trim());

/** The hold a comment asks for ({@link holdTerms}; a bare `/hold` line wins), or null. Pure. */
const holdAsked = (c) => {
  const lines = commentLines(c);
  if (lines.includes("/hold")) return {};
  return lines.map(holdTerms).find(Boolean) ?? null;
};

/** A comment's own-line command, "hold" or "unhold" (a hold wins), else null. Pure. */
const holdCommand = (c) =>
  holdAsked(c) ? "hold" : commentLines(c).includes("/unhold") ? "unhold" : null;

/**
 * The `/hold` on a PR: the latest comment by someone with write access whose
 * own line is `/hold` or `/unhold`, newest wins. Write access is the comment's
 * authorAssociation (HOLD_ASSOCIATIONS) or `canHold` (markHolders): the
 * association reads CONTRIBUTOR to a token that is not in the org when the
 * author's membership is private.
 * A hold whose end has come (`holdEnded`, settleHolds) counts as not written.
 * Returns { by, at, ...holdTerms } while held, else null. Pure.
 */
export function holdOf(pr) {
  const last = lastHoldComment(pr);
  return last?.cmd === "hold"
    ? { by: last.by, at: last.at, ...holdAsked(last.comment) }
    : null;
}

function lastHoldComment(pr) {
  let last = null;
  for (const c of pr?.comments?.nodes ?? []) {
    if (!HOLD_ASSOCIATIONS.includes(c?.authorAssociation) && !c?.canHold)
      continue;
    const cmd = holdCommand(c);
    if (!cmd || c.holdEnded) continue;
    const at = Date.parse(c.createdAt ?? "");
    if (!last || at >= last.at)
      last = { cmd, at, by: c?.author?.login ?? "?", comment: c };
  }
  return last;
}

/** What a hold said of itself, for a log or a comment: ", until #12 is merged: reason", or "". Pure. */
export function holdSaid(held) {
  const until = held?.pr
    ? `, until #${held.pr} is merged`
    : held?.time !== undefined
      ? `, until ${new Date(held.time).toISOString().slice(0, 16)}Z`
      : held?.unread
        ? ", its end was not understood (`/hold until #<number> merged`, or a UTC date such as 2027-01-15T14:00Z)"
        : "";
  return `${until}${held?.reason ? `: ${shown(held.reason)}` : ""}`;
}

/**
 * End the holds whose end has come (section K): the comment is marked
 * `holdEnded`, so every reader of holdOf sees the PR released. A PR in the
 * open list is not merged; another is read once. A read that fails, or a PR
 * closed without merging, keeps the hold. Returns [{ pr, by, at, why }].
 */
export function settleHolds(gh, repo, prs, token, now, log = () => {}) {
  const open = new Set(prs.map((p) => p.number));
  const merged = new Map();
  const isMerged = (n) => {
    if (open.has(n)) return false;
    if (!merged.has(n))
      try {
        const p = gh.rest(`repos/${repo}/pulls/${n}`, { token });
        merged.set(n, p?.merged === true && p?.base?.ref === "main");
      } catch (e) {
        log(
          `::warning::could not read #${n} (${e.message}); the holds waiting for it stay`
        );
        merged.set(n, false);
      }
    return merged.get(n);
  };
  const ended = [];
  for (const pr of prs)
    for (;;) {
      const last = lastHoldComment(pr);
      const t = last?.cmd === "hold" ? holdAsked(last.comment) : null;
      const why =
        t?.pr && isMerged(t.pr)
          ? `#${t.pr} is merged`
          : t?.time !== undefined && now >= t?.time
            ? `it is past ${new Date(t.time).toISOString().slice(0, 16)}Z`
            : null;
      if (!why) break;
      last.comment.holdEnded = true;
      log(`#${pr.number} the /hold by ${last.by} ended: ${why}`);
      ended.push({ pr, by: last.by, at: last.at, why });
    }
  return ended;
}

/**
 * Mark `canHold` on every hold/unhold comment whose author the association
 * does not vouch for, from the author's permission on the repo (one lookup per
 * login). A lookup that fails counts as write access: a hold is honoured
 * rather than lost.
 */
export function markHolders(gh, repo, prs, token, log = () => {}) {
  const writers = new Map();
  for (const pr of prs)
    for (const c of pr?.comments?.nodes ?? []) {
      const login = c?.author?.login;
      if (
        !login ||
        HOLD_ASSOCIATIONS.includes(c.authorAssociation) ||
        !holdCommand(c)
      )
        continue;
      if (!writers.has(login))
        try {
          const r = gh.rest(
            `repos/${repo}/collaborators/${encodeURIComponent(login)}/permission`,
            { token }
          );
          writers.set(login, ["admin", "write"].includes(r?.permission));
        } catch (e) {
          log(
            `::warning::could not read ${login}'s permission (${e.message}); their /hold counts`
          );
          writers.set(login, true);
        }
      c.canHold = writers.get(login);
    }
}

/**
 * When the head's required checks were all green: the latest finish among
 * the latest run of each, or null (one missing, not green, or no finish
 * time). Same reading as requiredChecksState. Pure.
 */
export function greenSince(checkRuns, headSha, names = REQUIRED_CHECKS) {
  const latest = new Map();
  const order = (x) =>
    `${x.started_at ?? ""}|${String(x.id).padStart(20, "0")}`;
  for (const c of checkRuns ?? []) {
    if (c?.app?.id !== GITHUB_ACTIONS_APP_ID) continue;
    if (headSha && c.head_sha && c.head_sha !== headSha) continue;
    if (!names.includes(c.name)) continue;
    const prev = latest.get(c.name);
    if (!prev || order(c) > order(prev)) latest.set(c.name, c);
  }
  let since = null;
  for (const name of names) {
    const c = latest.get(name);
    if (!c || c.status !== "completed" || c.conclusion !== "success")
      return null;
    const t = Date.parse(c.completed_at ?? "");
    if (!Number.isFinite(t)) return null;
    if (since === null || t > since) since = t;
  }
  return since;
}

const hhmm = (ms) => new Date(ms).toISOString().slice(11, 16) + "Z";

/** Why a green infrastructure PR is not enqueued yet, or null when its hold is over. Pure. */
export function infraHold({ green, now }) {
  if (green === undefined || green === null)
    return "the time its checks went green is unknown";
  const from = green + INFRA_HOLD_HOURS * 3600_000;
  if (now < from)
    return `enqueued from ${hhmm(from)}, ${INFRA_HOLD_HOURS} h after its checks went green, unless a maintainer comments /hold (the founder's prcheck enqueues it now)`;
  return null;
}

/** The merge bot app's login, as an AddedToMergeQueueEvent's `enqueuer` names it. */
export const MERGE_BOT_LOGIN = "synap-merge-bot";
const isMergeBot = (login) =>
  String(login ?? "").replace(/\[bot\]$/, "") === MERGE_BOT_LOGIN;

/** The PR's latest entry into the merge queue: { by, at }, or null. Pure. */
export function latestEnqueueOf(pr) {
  let last = null;
  for (const e of pr?.enqueues?.nodes ?? []) {
    const at = Date.parse(e?.createdAt ?? "");
    if (!Number.isFinite(at)) continue;
    if (!last || at >= last.at) last = { at, by: e?.enqueuer?.login ?? "?" };
  }
  return last;
}

/**
 * Why a QUEUED PR must leave the queue (E), or null. A maintainer's `/hold`
 * (holdOf) takes it out, whether it came after the bot's enqueue (#1080,
 * 16 Nov: enqueued 22:56Z, `/hold` 22:58Z, merged 23:08Z) or the bot's
 * enqueue raced it. Only a PERSON's enqueue after the hold (the founder's
 * prcheck, which lets a held PR go) keeps it in. Pure.
 */
export function dequeueReason(pr) {
  if (!pr?.isInMergeQueue) return null;
  const held = holdOf(pr);
  if (!held) return null;
  const entered = latestEnqueueOf(pr);
  if (entered && !isMergeBot(entered.by) && entered.at > held.at) return null;
  return `/hold by ${held.by} at ${hhmm(held.at)}${holdSaid(held)}${entered ? `, after ${isMergeBot(entered.by) ? "the merge bot" : entered.by} enqueued it at ${hhmm(entered.at)}` : ""}`;
}

export function isDependabot(pr) {
  const login = String(pr?.author?.login ?? "").toLowerCase();
  return (
    login === "dependabot" ||
    login === "dependabot[bot]" ||
    /^dependabot\//.test(pr?.headRefName ?? "")
  );
}

/** The gates every action of the bot shares: open, base main, not a draft, not negctl, not a fork. */
export function prGates(pr) {
  const r = [];
  if (pr.state && pr.state !== "OPEN") r.push(`state: ${pr.state}`);
  if (pr.baseRefName !== "main") r.push(`base: ${pr.baseRefName}, not main`);
  if (pr.isDraft) r.push("draft");
  if (/^negctl\//.test(pr.headRefName ?? "")) r.push("negctl branch");
  if (pr.isCrossRepository) r.push("from a fork");
  return r;
}

/**
 * The required checks on one head sha. `checkRuns` = the check runs GitHub
 * returns for that commit; only GitHub Actions' (app 15368) count, the latest
 * of each name. Returns { ok, missing: [name], notGreen: ["name: state"] }.
 */
export function requiredChecksState(
  checkRuns,
  headSha,
  names = REQUIRED_CHECKS
) {
  const latest = new Map();
  const order = (x) =>
    `${x.started_at ?? ""}|${String(x.id).padStart(20, "0")}`;
  for (const c of checkRuns ?? []) {
    if (c?.app?.id !== GITHUB_ACTIONS_APP_ID) continue;
    if (headSha && c.head_sha && c.head_sha !== headSha) continue;
    if (!names.includes(c.name)) continue;
    const prev = latest.get(c.name);
    if (!prev || order(c) > order(prev)) latest.set(c.name, c);
  }
  const missing = [];
  const notGreen = [];
  for (const name of names) {
    const c = latest.get(name);
    if (!c) missing.push(name);
    else if (c.status !== "completed" || c.conclusion !== "success")
      notGreen.push(
        `${name}: ${c.status === "completed" ? c.conclusion : c.status}`
      );
  }
  return { ok: !missing.length && !notGreen.length, missing, notGreen };
}

/**
 * A PR the merge queue took out on a red ("failed_checks") is held once the
 * queue has failed it MAX_QUEUE_FAILURES_PER_HEAD times at its current head:
 * its own checks stay green, so without this the bot enqueued the same head
 * again after every red. 29 Oct 2026: #310 was enqueued at an unchanged head
 * three times (20:15, 20:35, 20:58Z) on a real type error, and each red
 * restarted the builds behind it. One failure is retried (a flake, like #310's
 * at 20:15); a push resets the count. A failure sorted as infrastructure does
 * not count (section J, countedFailures).
 */
export const MAX_QUEUE_FAILURES_PER_HEAD = 2;

/** When the head's CI began: the earliest GitHub Actions check run on it, or null. Pure. */
export function headCiSince(checkRuns, headSha) {
  let since = null;
  for (const c of checkRuns ?? []) {
    if (c?.app?.id !== GITHUB_ACTIONS_APP_ID) continue;
    if (headSha && c.head_sha && c.head_sha !== headSha) continue;
    const t = Date.parse(c.started_at ?? "");
    if (Number.isFinite(t) && (since === null || t < since)) since = t;
  }
  return since;
}

/** The queue's red removals of a PR since `since` (ms), from its GraphQL timeline. Pure. */
export function queueFailuresSince(pr, since) {
  return queueFailureTimesSince(pr, since).length;
}

/** The times (ms) of the queue's red removals of a PR since `since` (ms). Pure. The ONE derivation: the count above and the sweep's queue-failed comment both read it. */
export function queueFailureTimesSince(pr, since) {
  if (since === null) return [];
  return (pr?.timelineItems?.nodes ?? [])
    .filter((e) => e?.reason === "failed_checks")
    .map((e) => Date.parse(e.createdAt ?? ""))
    .filter((t) => Number.isFinite(t) && t > since);
}

/**
 * How many of a head's queue failures count toward the stop: all but
 * infrastructure's, until those pass MAX_INFRA_RETRIES_PER_HEAD (an outage
 * that never ends must not take a queue slot for ever). Pure.
 */
export function countedFailures(failures) {
  const infra = failures.filter((f) => f.class === "infra").length;
  const others = failures.length - infra;
  return infra > MAX_INFRA_RETRIES_PER_HEAD
    ? Math.max(others, MAX_QUEUE_FAILURES_PER_HEAD)
    : others;
}

/**
 * A head's queue failures, each sorted (queue-failure.mjs): { head, since,
 * list: [{ at, class, what, run?, url? }], failures (countedFailures), infra,
 * lastFailureAt }. ONE derivation for the enqueue, the draft and the sweep.
 */
export function queueFailureFacts(pr, checkRuns, reader) {
  const since = headCiSince(checkRuns, pr.headRefOid);
  const times = queueFailureTimesSince(pr, since).sort((a, b) => a - b);
  const list = times.map((at, i) => ({
    at,
    ...reader.judge(pr.number, at, i ? times[i - 1] : since),
  }));
  return {
    head: pr.headRefOid,
    since,
    list,
    failures: countedFailures(list),
    infra: list.filter((f) => f.class === "infra").length,
    lastFailureAt: times.length ? times[times.length - 1] : null,
  };
}

/** The marker of the comment that goes with a draft (section J): one per head and queue run. */
export const queueDraftMarker = (head, run) =>
  `<!-- queue-draft: ${head} ${run} -->`;

/** When the bot last told this head that a queue failure drafts it (ms), or null. Pure. */
export function queueDraftToldAt(pr) {
  const times = (pr?.comments?.nodes ?? [])
    .filter((c) =>
      String(c?.body ?? "").startsWith(`<!-- queue-draft: ${pr.headRefOid} `)
    )
    .map((c) => Date.parse(c.createdAt ?? ""))
    .filter(Number.isFinite);
  return times.length ? Math.max(...times) : null;
}

/** The queue failure that sends this PR back to draft, or null (section J). Pure. */
export function queueDraftCause(pr, facts, now) {
  const last = facts?.list?.[facts.list.length - 1];
  if (last?.class !== "real" || !last.run) return null;
  if (now - last.at > QUEUE_DRAFT_HOURS * 3600_000) return null;
  // Marked ready after the failure: someone answered it.
  const readied = Date.parse(pr?.readied?.nodes?.[0]?.createdAt ?? "");
  return readied > last.at ? null : last;
}

/** The comment that goes before the draft (marker first). Pure. */
export function queueDraftComment(pr, cause) {
  const sid = podSessionFromBody(pr.body);
  return [
    queueDraftMarker(pr.headRefOid, cause.run),
    "The merge queue failed this PR on its own code, so the merge bot moves it back to draft. It is not queued again until it is marked ready.",
    "",
    `- What failed: ${shown(cause.what, 600)}`,
    `- Queue run: ${cause.url ?? cause.run}`,
    `- ${sid ? `Pod session: ${sid}` : "The description has no `Pod session:` line, so no session is named."}`,
    "",
    `What to do: merge main into the branch, fix it, push once, then \`gh pr ready ${pr.number}\`. The branch and its checks are untouched. If the failure was not this PR's, mark it ready as it is: the bot queues it again, up to ${MAX_QUEUE_FAILURES_PER_HEAD} failures at one commit. (scripts/ci/merge-bot.mjs.)`,
  ].join("\n");
}

/** How many red removals the PR's timeline holds, at any head: the cheap test before the sweep reads its head's CI start. Pure. */
export function queueFailedCandidates(pr) {
  return (pr?.timelineItems?.nodes ?? []).filter(
    (e) => e?.reason === "failed_checks"
  ).length;
}

/**
 * One Depends-On state from the resolver's results (layout.mjs evaluateAll).
 * A waiting dependency on a PR of `repo` that is in `queued` (Map of PR number
 * -> head sha) RIDES (hold.mjs rideTheQueue, the one copy of the rule).
 * Returns { state: "landed" | "rides" | "waiting" | "blocked", behind: [n],
 * waived?: [n] }. `waive` is the caller's descendant PR numbers
 * ({@link descendantNumbers}): a waiting dependency on one of them is treated
 * as landed. A blocked line is never waived. `waived` is present only when a
 * line was skipped, so a caller that compares the whole object stays stable
 * when nothing was.
 */
export function dependsState(results, { repo, queued, waive = [] } = {}) {
  const waiveSet = new Set(waive);
  const waived = [];
  const adjusted = (results ?? []).map((r) => {
    if (
      r?.status === "waiting" &&
      r?.dep?.kind === "pr" &&
      waiveSet.has(r.dep.number)
    ) {
      waived.push(r.dep.number);
      return { ...r, status: "landed" };
    }
    return r;
  });
  const ridden = rideTheQueue(adjusted, { repo, queued });
  const behind = ridden.filter((r) => r.rides).map((r) => r.dep.number);
  const v = verdictOf(ridden);
  const out = { state: v === "landed" && behind.length ? "rides" : v, behind };
  if (waived.length) out.waived = waived;
  return out;
}

/**
 * The `Companion:` results that hold a PR: an app-bases one that has not
 * landed (waiting, blocked, or unreadable), and a line that did not parse (no
 * `dir`: never read as "none"). Pure.
 */
export function companionHolds(results) {
  return (results ?? []).filter(
    (r) => r?.status !== "landed" && (!r?.dep?.dir || r.dep.dir === "synap-app")
  );
}

/** The comment of a companion hold (marker first). Pure. */
export function companionComment(held) {
  return `${COMPANION_MARKER}
So that app-bases main does not turn red waiting for an app change, the merge bot enqueues this PR only once its app change is on app-bases main:
${held.map((h) => `- \`${h.dep.line}\`: ${h.detail}`).join("\n")}

What to do: land that change on app-bases main. If it landed as another commit (cherry-pick, squash) or its branch is gone, point the line at the commit on main (\`Companion: app-bases@<sha>\`). The bot checks again every 15 minutes and says this once. (scripts/ci/merge-bot.mjs.)`;
}

/**
 * Why a PR is NOT enqueued (empty = enqueue). Pure. `pr` is the GraphQL
 * PullRequest shape read by listOpenPrs. `checks` (requiredChecksState),
 * `depends` (dependsState), `companions` (companionHolds) and `files` (REST pulls/<n>/files) are judged only
 * when given: the driver reads them for the PRs that pass the cheap gates.
 * `riding`: "Dependencies merged" is required (C). `mainRed`: "red" | "green"
 * | "unknown". `whileRed`: the founder's override of the red-main default.
 */
export function enqueueReasons({
  pr,
  checks,
  depends,
  companions,
  files,
  riding = false,
  mainRed = "green",
  whileRed = false,
  queueFailures = 0,
  green,
  commits,
  shared,
  now = Date.now(),
}) {
  const r = prGates(pr);
  const bot = isDependabotAuthor(pr);
  if (isDependabot(pr) && !bot)
    r.push(
      "dependabot branch not opened by Dependabot: needs the founder (prcheck)"
    );
  if (bot && commits !== undefined && commits !== true)
    r.push(
      commits === null
        ? "its commits could not be read"
        : "a commit not made and signed by Dependabot: needs the founder (prcheck)"
    );
  if (!bot && !podSessionFromBody(pr.body))
    r.push("no `Pod session: <uuid>` line");
  // One already in the queue is left there, and not judged again.
  if (!pr.isInMergeQueue && needsProblemName(pr)) r.push(FIX_NAME_REASON);
  const held = holdOf(pr);
  if (held)
    r.push(
      `on hold: /hold by ${held.by} at ${hhmm(held.at)}${holdSaid(held)} (an /unhold comment or the founder's prcheck lets it go)`
    );
  if (pr.mergeable === "CONFLICTING") r.push("conflicting");
  if (pr.isInMergeQueue) r.push("already queued");
  if (shared === "unread") r.push("its commits could not be read");
  else if (shared)
    r.push(
      `carries #${shared.owner}'s commit ${shared.oid.slice(0, 8)}; waits for #${shared.owner} to land (the merge queue removes a PR holding another open PR's commits)`
    );
  if (queueFailures >= MAX_QUEUE_FAILURES_PER_HEAD)
    r.push(
      `the merge queue failed it ${queueFailures} times at this head: push a fix (a new head is enqueued again)`
    );
  if (
    mainRed !== "green" &&
    !whileRed &&
    !jumpReason(pr, { mainRed: mainRed === "red" })
  )
    r.push(
      mainRed === "red"
        ? "main is red: only main-red fixes, reverts and security fixes are enqueued"
        : "main's state is unknown: only security fixes are enqueued"
    );
  if (depends && depends.state === "rides" && !riding)
    r.push(
      `Depends-On: #${depends.behind.join(", #")} is in the merge queue, but riding is off ("${HOLD_CHECK}" is not a required check, so nothing would hold this PR if it left the queue)`
    );
  else if (depends && depends.state !== "landed" && depends.state !== "rides")
    r.push(`Depends-On: ${depends.state}`);
  for (const h of companions ?? [])
    r.push(`Companion: ${h.dep.label}: ${h.detail}`);
  if (checks !== undefined && !checks.ok)
    r.push(
      `required checks: ${[...checks.missing.map((n) => `${n}: none`), ...checks.notGreen].join(", ")}`
    );
  if (files !== undefined) {
    const infra = files === null ? null : infraFilesOf(files);
    if (infra === null) r.push("its files could not be read");
    else if (infra.length && !bot) {
      const hold = infraHold({ green, now });
      if (hold)
        r.push(
          `${INFRA_REASON} (${infra.slice(0, 3).join(", ")}${infra.length > 3 ? ", …" : ""}): ${hold}`
        );
    }
  }
  return r;
}

const FIX_NAME_REASON =
  "a `fix` title with no `Fixes-finding:` or `Fixes-report:` line";

/**
 * The reasons of {@link enqueueReasons} a green PR is told in a comment: what
 * each looks like, and what gets the PR queued. Any other reason only reaches
 * the log.
 */
export const NOT_QUEUED_KINDS = [
  {
    kind: "session",
    re: /^no `Pod session: <uuid>` line$/,
    fix: "Add a line `Pod session: <uuid>` to this PR's description.",
  },
  {
    kind: "fix-name",
    re: new RegExp(`^${FIX_NAME_REASON}$`),
    fix: "Add a line `Fixes-finding: <id>` (or `Fixes-report: <id>`) to this PR's description, or `Fixes-finding: none (<reason>)`. A private problem is never named here: `Fixes-finding: none (private)`.",
  },
  {
    kind: "shared-commit",
    re: /^carries #\d+'s commit /,
    fix: "Nothing to do if that PR is to land first: this one is queued after it. Otherwise, take its commits out of this branch.",
  },
  {
    kind: "depends-on",
    re: /^Depends-On: /,
    fix: "It is queued once each `Depends-On:` line of the description has landed.",
  },
  {
    kind: "infra",
    re: new RegExp(`^${INFRA_REASON} `),
    fix: "It is queued by itself once that time has passed.",
  },
  {
    kind: "dependabot",
    re: /^(dependabot branch not opened|a commit not made and signed) /,
    fix: "The founder decides.",
  },
];

/**
 * What a green PR that was not queued is told, or null: { kinds, marker, body }.
 * Null when any reason is not one of NOT_QUEUED_KINDS: that one comes first
 * (a hold, a conflict, a red check), and the PR says it already. Pure.
 */
export function notQueuedWhy(reasons) {
  const found = (reasons ?? []).map((reason) => ({
    reason,
    k: NOT_QUEUED_KINDS.find((x) => x.re.test(reason)),
  }));
  if (!found.length || found.some((f) => !f.k)) return null;
  const kinds = [...new Set(found.map((f) => f.k.kind))].sort();
  const marker = `<!-- not-queued: ${kinds.join(",")} -->`;
  return {
    kinds,
    marker,
    body: [
      marker,
      "The required checks are green, but the merge bot did not put this PR in the merge queue:",
      "",
      ...found.map((f) => `- ${f.reason}. ${f.k.fix}`),
      "",
      "The bot looks again on every pass (scripts/ci/merge-bot.mjs). It says this once.",
    ].join("\n"),
  };
}

/**
 * The enqueue verdict once every input is read. Pure.
 * @returns {{ enqueue: boolean, jump: boolean, jumpReason: string | null,
 *             rides: number[], reasons: string[] }}
 */
export function enqueueDecision(input) {
  const reasons = enqueueReasons(input);
  if (input.checks === undefined) reasons.push("required checks: not read");
  if (input.depends === undefined) reasons.push("Depends-On: not read");
  if (input.files === undefined) reasons.push("files: not read");
  if (input.companions === undefined) reasons.push("Companion: not read");
  if (input.shared === undefined)
    reasons.push("commits of the open PRs: not read");
  if (isDependabotAuthor(input.pr) && input.commits === undefined)
    reasons.push("commits: not read");
  const rides = input.depends?.behind ?? [];
  // A PR riding behind its dependency never jumps ahead of it.
  const why = rides.length
    ? null
    : jumpReason(input.pr, { mainRed: input.mainRed === "red" });
  return {
    enqueue: reasons.length === 0,
    jump: Boolean(why),
    jumpReason: why,
    rides,
    reasons,
  };
}

const at = (x) => Date.parse(x ?? "") || 0;

/** CI push runs on main that finished green or red, newest first. */
export function finishedMainRuns(runs) {
  return (runs ?? [])
    .filter(
      (r) =>
        r.event === "push" &&
        r.head_branch === "main" &&
        r.status === "completed" &&
        (r.conclusion === "success" || r.conclusion === "failure")
    )
    .sort((a, b) => at(b.created_at) - at(a.created_at));
}

/** Main's state from its CI push runs: "red" | "green" | "unknown" (no finished run). */
export function mainState(runs) {
  const latest = finishedMainRuns(runs)[0];
  if (!latest) return "unknown";
  return latest.conclusion === "failure" ? "red" : "green";
}

/**
 * Main's latest red→green transition of the last WINDOW_MAX_AGE_HOURS, or
 * null. `runs` = CI push runs on main (any order, any status); only finished
 * runs that succeeded or failed count (a cancelled or skipped run says nothing
 * about main). Null while main is red again (a fresh run would test a red
 * main), when no transition is in the list, or when it is older.
 * Window: [the first red run's created_at (the red push), the green run's end].
 */
export function mainRedWindow(
  runs,
  { now = Date.now(), maxAgeHours = WINDOW_MAX_AGE_HOURS } = {}
) {
  const done = finishedMainRuns(runs);
  if (!done.length || done[0].conclusion !== "success") return null;
  const g = done.findIndex(
    (r, i) =>
      r.conclusion === "success" && done[i + 1]?.conclusion === "failure"
  );
  if (g < 0) return null;
  const green = done[g];
  const streak = [];
  for (const r of done.slice(g + 1)) {
    if (r.conclusion !== "failure") break;
    streak.push(r);
  }
  const end = green.updated_at ?? green.created_at;
  if (now - at(end) > maxAgeHours * 3600_000) return null;
  const firstRed = streak[streak.length - 1];
  return {
    green,
    firstRed,
    lastRed: streak[0],
    start: firstRed.created_at,
    end,
    key: `main-green-${green.id}`,
  };
}

/**
 * The newest main-red fix merged into main in the last WINDOW_MAX_AGE_HOURS,
 * as a victim window, or null. `pulls` = closed PRs into main (REST
 * pulls?state=closed); a fix is isMainRedFix on its head branch or title,
 * whatever made main's PRs red (1-2 Dec 2026: a security advisory reddened
 * every PR while main's push CI stayed green). `runs` = main's CI push runs:
 * null while main is red (a fresh run would test a red main), as
 * mainRedWindow. Window: (no lower bound, the merge]: a victim's failed run
 * was created before the fix landed.
 */
export function mainRedFixWindow(
  pulls,
  runs,
  { now = Date.now(), maxAgeHours = WINDOW_MAX_AGE_HOURS } = {}
) {
  if (mainState(runs) !== "green") return null;
  const fix = (Array.isArray(pulls) ? pulls : [])
    .filter(
      (p) =>
        p?.merged_at &&
        p.base?.ref === "main" &&
        at(p.merged_at) <= now &&
        now - at(p.merged_at) <= maxAgeHours * 3600_000 &&
        isMainRedFix({ headRefName: p.head?.ref, title: p.title })
    )
    .sort((a, b) => at(b.merged_at) - at(a.merged_at))[0];
  if (!fix) return null;
  return {
    fix: { number: fix.number, title: fix.title, mergedAt: fix.merged_at },
    start: null,
    end: fix.merged_at,
    key: `main-red-fix-${fix.number}`,
  };
}

/** What opened a victim window, for the log and the marker. Pure. */
export function windowCause(window) {
  if (window.fix)
    return `main-red fix #${window.fix.number} merged at ${window.fix.mergedAt}`;
  const reds =
    window.firstRed.id === window.lastRed.id
      ? `red run ${window.lastRed.id}`
      : `red runs ${window.firstRed.id}…${window.lastRed.id}`;
  return `main went green in run ${window.green.id} after ${reds}`;
}

/**
 * Why a PR is NOT a victim to run again (empty = run it again). Pure. Each
 * input is judged only when given (`undefined` = not read yet), so the driver
 * reads lazily; victimDecision judges them all.
 *   latestRun  the PR's latest ci.yml pull_request run of its head (or null);
 *   markers    the "Re-run after main green" check runs on its head;
 *   merge      { mergeable, behindBy }: whether GitHub can merge the PR, and
 *              how many of main's commits its head lacks (compare API).
 * NOT a reason: a test merge built on an old main. GitHub does not rebuild
 * it while the PR is idle, so that wait never ended (30 Oct, #561).
 */
export function victimReasons({ pr, window, latestRun, markers, merge }) {
  const r = prGates(pr);
  if (!window) r.unshift("main is not just back to green");
  // A draft toggle takes a queued PR out of the queue.
  if (pr.isInMergeQueue) r.push("in the merge queue");
  if (latestRun === null) r.push("no CI run of its head");
  if (latestRun) {
    if (latestRun.head_sha !== pr.headRefOid)
      r.push("its latest run is of another commit");
    if (latestRun.status !== "completed")
      r.push(`its run is ${latestRun.status}`);
    else if (latestRun.conclusion !== "failure")
      r.push(`its run ended ${latestRun.conclusion}`);
    if (
      window &&
      ((window.start && at(latestRun.created_at) < at(window.start)) ||
        at(latestRun.created_at) > at(window.end))
    )
      r.push(
        window.fix
          ? `its run was not created before main-red fix #${window.fix.number} merged`
          : "its run was not created while main was red"
      );
  }
  if (markers && window && markers.some((m) => m.external_id === window.key))
    r.push(`already run again for ${window.key}`);
  if (merge) {
    if (merge.mergeable !== true)
      r.push(`test merge not ready (mergeable: ${merge.mergeable})`);
    else if (!Number.isInteger(merge.behindBy) || merge.behindBy < 0)
      r.push("could not compare its head with main");
  }
  return r;
}

/**
 * The victim verdict once every input is read. Pure. `how`: "update-branch"
 * (its head lacks main's commits: bring main in) or "toggle" (it holds them).
 */
export function victimDecision(input) {
  const reasons = victimReasons(input);
  for (const k of ["latestRun", "markers", "merge"])
    if (input[k] === undefined) reasons.push(`${k}: not read`);
  if (reasons.length) return { rerun: false, reasons };
  return {
    rerun: true,
    reasons,
    how: input.merge.behindBy > 0 ? "update-branch" : "toggle",
  };
}

/** An enqueue refused because the PR is already queued (a concurrent pass got there first). */
export const ALREADY_QUEUED =
  /already (in the merge queue|queued|enqueued)|is already in (a|the) merge queue/i;

/**
 * An enqueue refused because the PR cannot be merged as it stands: GitHub
 * found a conflict that the listing still read as MERGEABLE or UNKNOWN (a
 * push to main makes GitHub recompute every PR's mergeability, so the pass a
 * landing starts reads most of them UNKNOWN). The PR is SKIPPED, like one the
 * listing read as CONFLICTING: only its author can fix it, so it is not a
 * failed write and never turns the pass red. Founder, 2026-12-14: from 30
 * Nov to 14 Dec, 140 of the 381 finished passes a push to main started were
 * red, and 58 of the latest 60 red passes failed on GitHub's message "Pull
 * request has merge conflicts and Pull request not in mergeable state". Any
 * other refusal (a required check GitHub still expects, a token, an outage)
 * stays a failed write.
 */
export const NOT_MERGEABLE = /merge conflicts|not in mergeable state/i;

// ── F. the stale-PR sweep (pure) ────────────────────────────────────────────

/** A ready PR with no push and no author comment for this long is stale. */
export const STALE_HOURS = 24;
/** A draft with no push and no author comment for this long is told (or closed). */
export const STALE_DRAFT_HOURS = 48;
/** At most this many update-branch calls per pass: each one costs a CI run. */
export const MAX_SWEEP_UPDATES = 3;
/** At most this many sweep comments (a close counts as one) per pass. */
export const MAX_SWEEP_COMMENTS = 5;
/** Above this many queued workflow runs, the sweep updates no branch (rule github-ci, "look before you add load"). */
export const MAX_QUEUED_RUNS_FOR_UPDATES = 15;
/** At most this many compare reads per pass (one per update candidate). */
export const MAX_SWEEP_COMPARES = 10;
/** At most this many PRs get their queue-failure facts read per pass (one check-runs read each). */
export const MAX_SWEEP_QUEUE_READS = 10;

/** The once-per-head marker a sweep comment carries. */
export const sweepMarker = (kind, sha) =>
  `<!-- stale-sweep: ${kind} ${sha} -->`;
const SWEEP_MARKER_RE =
  /<!-- stale-sweep: (updated|conflict|draft|queue-failed) ([0-9a-f]{7,40}) -->/g;

/** Every sweep marker in the PR's comments, as "kind sha" strings. Pure. */
export function sweepMarkersOf(pr) {
  const seen = new Set();
  for (const c of pr?.comments?.nodes ?? [])
    for (const m of String(c?.body ?? "").matchAll(SWEEP_MARKER_RE))
      seen.add(`${m[1]} ${m[2]}`);
  return seen;
}

/** The head commit as the listing read it (`lastCommit`): { oid, at, parent, checks }, or null. Pure. */
export function lastCommitOf(pr) {
  const c = pr?.lastCommit?.nodes?.[0]?.commit;
  if (!c?.oid) return null;
  const t = Date.parse(c.committedDate ?? "");
  return {
    oid: c.oid,
    at: Number.isFinite(t) ? t : null,
    parent: c.parents?.nodes?.[0]?.oid ?? null,
    checks: c.statusCheckRollup?.state ?? null,
  };
}

/** The newest comment of the PR's author that is not a sweep comment (ms), or null. Pure. */
export function lastAuthorCommentAt(pr) {
  const author = String(pr?.author?.login ?? "").toLowerCase();
  if (!author) return null;
  let last = null;
  for (const c of pr?.comments?.nodes ?? []) {
    if (String(c?.author?.login ?? "").toLowerCase() !== author) continue;
    if (String(c?.body ?? "").includes("<!-- stale-sweep:")) continue;
    const t = Date.parse(c?.createdAt ?? "");
    if (Number.isFinite(t) && (last === null || t > last)) last = t;
  }
  return last;
}

/** The PR's last sign of life: the newest of its head commit's date, its author's last comment and the bot's queue-draft comment (ms), or null when the head was not read. Pure. */
export function lastActivityOf(pr) {
  const head = lastCommitOf(pr);
  if (!head || head.at === null) return null;
  // The bot's own draft (J) starts the draft's clock: its commit may be old.
  return Math.max(
    head.at,
    lastAuthorCommentAt(pr) ?? 0,
    queueDraftToldAt(pr) ?? 0
  );
}

/** Why the sweep never touches this PR, or null. Pure. */
export function sweepExclusion(pr, skip = new Set()) {
  const gates = prGates(pr).filter((g) => g !== "draft");
  if (gates.length) return gates.join(", ");
  const labels = (pr?.labels?.nodes ?? []).map((l) =>
    String(l?.name ?? "").toLowerCase()
  );
  if (labels.includes("security")) return "labelled security";
  if (labels.includes("hold")) return "labelled hold";
  if (isDependabot(pr)) return "a Dependabot PR";
  if (isMainRedFix(pr)) return "a main-red fix";
  const held = holdOf(pr);
  if (held) return `/hold by ${held.by}`;
  if (pr.isInMergeQueue) return "in the merge queue";
  if (skip.has(pr.number)) return "already acted on in this pass";
  return null;
}

const RED_ROLLUP = ["FAILURE", "ERROR"];
const hoursSince = (t, now) => Math.floor((now - t) / 3600_000);

/**
 * What the stale-PR sweep does with each open PR (F). Pure. Returns one
 * decision per PR, oldest activity first: { number, action, reason, head,
 * idleHours?, behindBy?, needs? }. action: "update" (bring main in once,
 * with a comment), "comment-conflict", "comment-draft", "close-draft"
 * (comment, then close), or "none".
 * `needs` ("behindBy" | "queuedRuns") names a read the driver still owes;
 * it reads it and calls again.
 * env: closeDrafts (repository variable STALE_DRAFT_CLOSE == "true"),
 * mainRed ("green" | "red" | "unknown"), queuedRuns (number; null = could
 * not be read; undefined = not read), behindBy ({ [number]: n | null }),
 * skip (PR numbers this pass already acted on), and the limits.
 */
export function sweepDecisions(prs, now, env = {}) {
  // Closing is outward-facing: only a strict `true` closes.
  const closeDrafts = env.closeDrafts === true;
  const {
    mainRed = "green",
    queuedRuns,
    behindBy = {},
    skip = [],
    staleHours = STALE_HOURS,
    draftHours = STALE_DRAFT_HOURS,
    maxUpdates = MAX_SWEEP_UPDATES,
    maxComments = MAX_SWEEP_COMMENTS,
    maxQueued = MAX_QUEUED_RUNS_FOR_UPDATES,
  } = env;
  const skipSet = new Set(skip);
  const ordered = [...(prs ?? [])].sort((a, b) => {
    const ta = lastActivityOf(a) ?? Infinity;
    const tb = lastActivityOf(b) ?? Infinity;
    return ta - tb || a.number - b.number;
  });
  let updates = 0;
  let comments = 0;
  const out = [];
  // G. The merge queue failed it MAX_QUEUE_FAILURES_PER_HEAD times at this
  // head (the bot's own `queueFailures` rule holds it, silently): say so ONCE
  // per head, at once (no staleness threshold), BEFORE every other comment
  // because it blocks a ready PR. Facts come from the driver, as `queueFailed`
  // ({ [number]: { head, failures, lastFailureAt } | null }): never read here.
  const queueFailed = env.queueFailed ?? {};
  const handled = new Set();
  for (const pr of ordered) {
    if (sweepExclusion(pr, skipSet)) continue;
    if (queueFailedCandidates(pr) < MAX_QUEUE_FAILURES_PER_HEAD) continue;
    const d = { number: pr.number, action: "none", head: pr.headRefOid };
    const fact = queueFailed[pr.number];
    if (fact === undefined) {
      handled.add(pr.number);
      out.push({
        ...d,
        reason:
          "the merge queue failed it more than once: its failure facts are not read",
        needs: "queueFailed",
      });
      continue;
    }
    // Not at this head, or read failed: the ordinary rules judge it.
    if (
      !fact ||
      fact.head !== pr.headRefOid ||
      fact.failures < MAX_QUEUE_FAILURES_PER_HEAD
    )
      continue;
    handled.add(pr.number);
    if (sweepMarkersOf(pr).has(`queue-failed ${pr.headRefOid}`)) {
      out.push({
        ...d,
        reason: `the merge queue failed it ${fact.failures} times at this head, already told`,
      });
      continue;
    }
    if (queueDraftToldAt(pr) > (fact.lastFailureAt ?? Infinity)) {
      out.push({
        ...d,
        reason: `the merge queue failed it ${fact.failures} times at this head, told when it went back to draft`,
      });
      continue;
    }
    const said = lastAuthorCommentAt(pr);
    if (said !== null && said > (fact.lastFailureAt ?? -Infinity)) {
      out.push({
        ...d,
        reason: `the merge queue failed it ${fact.failures} times at this head; its author commented after the last failure`,
      });
      continue;
    }
    if (comments >= maxComments) {
      out.push({
        ...d,
        reason: `the merge queue failed it ${fact.failures} times at this head: comment budget spent (${maxComments}), next pass`,
      });
      continue;
    }
    comments++;
    out.push({
      ...d,
      action: "comment-queue-failed",
      failures: fact.failures,
      since: fact.since ?? null,
      infra: fact.infra ?? 0,
      reason: `the merge queue failed it ${fact.failures} times at this head (checks green, not enqueued again until a push)`,
    });
  }
  for (const pr of ordered) {
    if (handled.has(pr.number)) continue;
    const head = lastCommitOf(pr);
    const d = { number: pr.number, action: "none", head: pr.headRefOid };
    const none = (reason, extra = {}) => out.push({ ...d, reason, ...extra });
    const ex = sweepExclusion(pr, skipSet);
    if (ex) {
      none(`left alone: ${ex}`);
      continue;
    }
    if (!head || head.oid !== pr.headRefOid || head.at === null) {
      none("its head commit was not read");
      continue;
    }
    const idleHours = hoursSince(lastActivityOf(pr), now);
    d.idleHours = idleHours;
    const markers = sweepMarkersOf(pr);
    if (pr.isDraft) {
      if (idleHours < draftHours) {
        none(
          `draft, last active ${idleHours} h ago (told after ${draftHours} h)`
        );
        continue;
      }
      const told = markers.has(`draft ${head.oid}`);
      if (!closeDrafts && told) {
        none(`stale draft (${idleHours} h), already told at this head`);
        continue;
      }
      if (comments >= maxComments) {
        none(
          `stale draft (${idleHours} h): comment budget spent (${maxComments}), next pass`
        );
        continue;
      }
      comments++;
      out.push({
        ...d,
        action: closeDrafts ? "close-draft" : "comment-draft",
        reason: closeDrafts
          ? `draft with no push or author comment for ${idleHours} h; STALE_DRAFT_CLOSE=true`
          : `draft with no push or author comment for ${idleHours} h (closing is off: STALE_DRAFT_CLOSE is not true)`,
      });
      continue;
    }
    if (idleHours < staleHours) {
      none(`live: last push or author comment ${idleHours} h ago`);
      continue;
    }
    if (pr.mergeable === "CONFLICTING") {
      if (markers.has(`conflict ${head.oid}`)) {
        none(
          `stale (${idleHours} h) and conflicting, already told at this head`
        );
        continue;
      }
      if (comments >= maxComments) {
        none(
          `stale (${idleHours} h) and conflicting: comment budget spent (${maxComments}), next pass`
        );
        continue;
      }
      comments++;
      out.push({
        ...d,
        action: "comment-conflict",
        reason: `stale (${idleHours} h) and conflicting with main`,
      });
      continue;
    }
    if (pr.mergeable !== "MERGEABLE") {
      none(
        `stale (${idleHours} h), mergeability not known yet (${pr.mergeable ?? "unread"})`
      );
      continue;
    }
    if (!RED_ROLLUP.includes(head.checks)) {
      none(
        `stale (${idleHours} h), checks ${String(head.checks ?? "none").toLowerCase()}: no update (only a red PR is brought up to main)`
      );
      continue;
    }
    if (markers.has(`updated ${head.oid}`)) {
      none(`stale (${idleHours} h), already updated at this head`);
      continue;
    }
    if (head.parent && markers.has(`updated ${head.parent}`)) {
      none(
        `stale (${idleHours} h), red on the sweep's own update of main: waits for a push`
      );
      continue;
    }
    if (mainRed !== "green") {
      none(
        `stale (${idleHours} h) and red: main is ${mainRed}, an update would bring that in`
      );
      continue;
    }
    const behind = behindBy[pr.number];
    if (behind === undefined) {
      none(`stale (${idleHours} h) and red: behind main not read`, {
        needs: "behindBy",
      });
      continue;
    }
    if (!Number.isInteger(behind) || behind < 0) {
      none(
        `stale (${idleHours} h) and red: could not compare its head with main`
      );
      continue;
    }
    if (behind === 0) {
      none(
        `stale (${idleHours} h) and red at main's tip: its own red, nothing to bring in`
      );
      continue;
    }
    if (queuedRuns === undefined) {
      none(
        `stale (${idleHours} h), red, ${behind} behind: queued runs not read`,
        { needs: "queuedRuns", behindBy: behind }
      );
      continue;
    }
    if (queuedRuns === null || !Number.isFinite(queuedRuns)) {
      none(
        `stale (${idleHours} h), red, ${behind} behind: queued runs could not be read, no update this pass`
      );
      continue;
    }
    if (queuedRuns > maxQueued) {
      none(
        `stale (${idleHours} h), red, ${behind} behind: ${queuedRuns} runs queued (> ${maxQueued}), no update this pass`
      );
      continue;
    }
    if (updates >= maxUpdates) {
      none(
        `stale (${idleHours} h), red, ${behind} behind: update budget spent (${maxUpdates}), next pass`
      );
      continue;
    }
    if (comments >= maxComments) {
      none(
        `stale (${idleHours} h), red, ${behind} behind: comment budget spent (${maxComments}), next pass`
      );
      continue;
    }
    updates++;
    comments++;
    out.push({
      ...d,
      action: "update",
      behindBy: behind,
      reason: `stale (${idleHours} h), checks red, ${behind} commit(s) behind main`,
    });
  }
  return out;
}

/** The sweep's comment for one decision (marker first). Pure. */
export function sweepComment(
  pr,
  d,
  { refused = null, closed = false, detail = null } = {}
) {
  const head = lastCommitOf(pr);
  const sid = podSessionFromBody(pr.body);
  const session = sid
    ? `its \`Pod session: ${sid}\` line names the session that owns it`
    : "its body has no `Pod session:` line, so no session is named";
  const tail = "(scripts/ci/merge-bot.mjs, stale-PR sweep.)";
  if (d.action === "update")
    return refused
      ? `${sweepMarker("updated", d.head)}\nNo push or author comment for ${d.idleHours} h, its checks are red and it is ${d.behindBy} commit(s) behind main, so the merge bot tried to bring main in; GitHub refused (${refused}). Run \`gh pr update-branch ${pr.number}\` by hand; ${session}. The bot does not try again at this head. ${tail}`
      : `${sweepMarker("updated", d.head)}\nNo push or author comment for ${d.idleHours} h, its checks are red and it was ${d.behindBy} commit(s) behind main, so its red may be main's old state (a stale Test ratchet, most often). The merge bot merged main into this branch once (update-branch), so CI tests it on today's main. It does not do so again until someone pushes; ${session}. ${tail}`;
  if (d.action === "comment-queue-failed") {
    const runs = detail?.runs ?? [];
    const found = runs.length
      ? ` Failed queue run(s): ${runs
          .map(
            (r) =>
              `${r.url}${r.steps?.length ? ` (failed: ${r.steps.join("; ")})` : ""}`
          )
          .join(", ")}.`
      : " The failed queue run(s) could not be read; open the PR's merge-queue runs in Actions (event merge_group).";
    if (d.infra > MAX_INFRA_RETRIES_PER_HEAD)
      return `${sweepMarker("queue-failed", d.head)}\nThe merge queue failed this PR ${d.infra} times at this head (${String(d.head).slice(0, 9)}) on the machines, not on its code (a download, a container, a checkout or a lost runner).${found} The merge bot let it back in ${MAX_INFRA_RETRIES_PER_HEAD} times and stops here. What to do: once those runs' cause is gone, add it to the merge queue by hand, or push; ${session}. ${tail}`;
    return `${sweepMarker("queue-failed", d.head)}\nThe merge queue failed this PR ${d.failures} times at this head (${String(d.head).slice(0, 9)}) although its own checks are green: a semantic conflict with what merged meanwhile, or a test that only fails on the combined tree.${found} The merge bot will not enqueue it again until a new commit is pushed. What to do: merge main into the branch, run the failing test on that combined tree, push a fix once; ${session}. ${tail}`;
  }
  if (d.action === "comment-conflict")
    return `${sweepMarker("conflict", d.head)}\nThis PR conflicts with main and has had no push or author comment for ${d.idleHours} h: its lane may be gone. ${session[0].toUpperCase()}${session.slice(1)}: resolve it there (merge main, fix the conflict, push once) or close the PR. The merge bot pushes nothing to a conflicting branch and says this once per head. ${tail}`;
  const where = `Where it stands: "${pr.title}"; ${session}; merge state ${String(pr.mergeable ?? "unknown").toLowerCase()}; checks ${String(head?.checks ?? "none").toLowerCase()}; last push ${head?.at ? new Date(head.at).toISOString() : "unknown"}.`;
  return closed
    ? `${sweepMarker("draft", d.head)}\nThis draft had no push or author comment for ${d.idleHours} h. ${where} The merge bot closed it (repository variable STALE_DRAFT_CLOSE is \`true\`; rule github-ci: a draft with no push for 48 h is closed). Reopen it to go on. ${tail}`
    : `${sweepMarker("draft", d.head)}\nThis draft has had no push or author comment for ${d.idleHours} h. ${where} The repo rule closes a draft idle 48 h; the merge bot only says so while the repository variable STALE_DRAFT_CLOSE is not \`true\`. Push, mark it ready, or close it. ${tail}`;
}

// ── transport ───────────────────────────────────────────────────────────────

/** `gh api` as JSON. A failed call throws with gh's stderr. */
export function ghTransport({ ghBin = "gh", env = process.env } = {}) {
  function text(args, { token, input } = {}) {
    try {
      return execFileSync(ghBin, args, {
        env: { ...env, GH_TOKEN: token ?? "" },
        input,
        encoding: "utf8",
        stdio: ["pipe", "pipe", "pipe"],
        maxBuffer: 64 * 1024 * 1024,
      });
    } catch (e) {
      const msg = String(e.stderr || e.message || e).trim();
      throw new Error(`gh ${args.slice(0, 2).join(" ")}: ${msg}`);
    }
  }
  function call(args, opts) {
    const out = text(args, opts);
    try {
      return out.trim() ? JSON.parse(out) : null;
    } catch (e) {
      throw new Error(`gh ${args.slice(0, 2).join(" ")}: ${e.message}`);
    }
  }
  return {
    /** A GET whose answer is not JSON (a job's log). */
    text: (path, { token } = {}) => text(["api", "-X", "GET", path], { token }),
    rest: (path, { token, method = "GET", body } = {}) =>
      call(["api", "-X", method, path, ...(body ? ["--input", "-"] : [])], {
        token,
        input: body ? JSON.stringify(body) : undefined,
      }),
    graphql: (query, vars, { token } = {}) =>
      call(
        [
          "api",
          "graphql",
          "-f",
          `query=${query}`,
          ...Object.entries(vars ?? {}).flatMap(([k, v]) =>
            v === undefined || v === null
              ? []
              : typeof v === "string"
                ? ["-f", `${k}=${v}`]
                : ["-F", `${k}=${v}`]
          ),
        ],
        { token }
      ),
  };
}

const PRS_QUERY = `query($owner: String!, $name: String!, $after: String) {
  repository(owner: $owner, name: $name) {
    pullRequests(states: OPEN, first: 50, after: $after, orderBy: {field: CREATED_AT, direction: ASC}) {
      pageInfo { hasNextPage endCursor }
      nodes {
        id number title body state isDraft baseRefName headRefName headRefOid createdAt
        isCrossRepository mergeable isInMergeQueue
        author { login __typename }
        labels(first: 20) { nodes { name } }
        commits(first: 100) { nodes { commit { oid } } }
        lastCommit: commits(last: 1) {
          nodes { commit { oid committedDate parents(first: 1) { nodes { oid } } statusCheckRollup { state } } }
        }
        comments(last: 50) { totalCount nodes { body createdAt authorAssociation author { login } } }
        readied: timelineItems(last: 1, itemTypes: [READY_FOR_REVIEW_EVENT]) {
          nodes { ... on ReadyForReviewEvent { createdAt } }
        }
        timelineItems(last: 20, itemTypes: [REMOVED_FROM_MERGE_QUEUE_EVENT]) {
          nodes { ... on RemovedFromMergeQueueEvent { createdAt reason } }
        }
        enqueues: timelineItems(last: 5, itemTypes: [ADDED_TO_MERGE_QUEUE_EVENT]) {
          nodes { ... on AddedToMergeQueueEvent { createdAt enqueuer { login } } }
        }
      }
    }
  }
}`;

/** Each open PR's first 100 files (section L): its own small query, so a failure never costs the listing. */
const FILES_QUERY = `query($owner: String!, $name: String!, $after: String) {
  repository(owner: $owner, name: $name) {
    pullRequests(states: OPEN, first: 50, after: $after, orderBy: {field: CREATED_AT, direction: ASC}) {
      pageInfo { hasNextPage endCursor }
      nodes { number files(first: 100) { nodes { path } } }
    }
  }
}`;

const ENQUEUE = `mutation($id: ID!, $oid: GitObjectID!, $jump: Boolean) {
  enqueuePullRequest(input: {pullRequestId: $id, expectedHeadOid: $oid, jump: $jump}) {
    mergeQueueEntry { position state }
  }
}`;
const DEQUEUE = `mutation($id: ID!) {
  dequeuePullRequest(input: {id: $id}) { mergeQueueEntry { state } }
}`;
const TO_DRAFT = `mutation($id: ID!) {
  convertPullRequestToDraft(input: {pullRequestId: $id}) { pullRequest { isDraft } }
}`;
const TO_READY = `mutation($id: ID!) {
  markPullRequestReadyForReview(input: {pullRequestId: $id}) { pullRequest { isDraft } }
}`;

/** Every open PR of the repo (GraphQL, 50 a page, at most 10 pages). */
export function listOpenPrs(gh, repo, token, query = PRS_QUERY) {
  const [owner, name] = repo.split("/");
  const prs = [];
  let after;
  for (let page = 0; page < 10; page++) {
    const d = gh.graphql(query, { owner, name, after }, { token });
    const conn = d?.data?.repository?.pullRequests;
    if (!conn) throw new Error("open PRs: no pullRequests in the reply");
    prs.push(...conn.nodes);
    if (!conn.pageInfo?.hasNextPage) break;
    after = conn.pageInfo.endCursor;
  }
  return prs;
}

/** A PR's commits (REST, the first 100), or null when they cannot be read. */
export function listPrCommits(gh, repo, number, token) {
  try {
    const c = gh.rest(`repos/${repo}/pulls/${number}/commits?per_page=100`, {
      token,
    });
    return Array.isArray(c) && c.length < 100 ? c : null;
  } catch {
    return null;
  }
}

/** A PR's changed files (REST, 100 a page, GitHub's 3000-file cap), or null when they cannot all be read. */
export function listPrFiles(gh, repo, number, token) {
  const files = [];
  for (let page = 1; page <= 30; page++) {
    let batch;
    try {
      batch = gh.rest(
        `repos/${repo}/pulls/${number}/files?per_page=100&page=${page}`,
        { token }
      );
    } catch {
      return null;
    }
    if (!Array.isArray(batch)) return null;
    files.push(...batch);
    if (batch.length < 100) return files;
  }
  return null; // more than 3000 files: not all of them are visible
}

/**
 * The required checks of `main`, read live from its rules (the ruleset), or
 * null when they cannot be read (then: REQUIRED_CHECKS, and no riding).
 */
export function liveRequiredChecks(gh, repo, token) {
  try {
    return requiredContextsOf(
      gh.rest(`repos/${repo}/rules/branches/main?per_page=100`, { token })
    );
  } catch {
    return null;
  }
}

/** The results of one kind of PR body line, through the layout resolver. */
function layoutResults(env, parse) {
  const layout = loadLayout();
  const client = githubClient({
    tokenFor: (r) =>
      repoNamed(r, layout)?.public
        ? env.GH_TOKEN || env.GITHUB_TOKEN
        : env.LAYOUT_TOKEN || env.GH_TOKEN || env.GITHUB_TOKEN,
  });
  return async (pr, repo) => {
    const self = repoNamed(repo, layout)?.dir ?? null;
    const parsed = parse(pr.body ?? "", { self, layout });
    return evaluateAll(parsed, client, {
      defaultBranch: layout.defaultBranch,
    });
  };
}

/** The Depends-On results of a PR body. */
export const layoutDepends = (env) => layoutResults(env, parseDependsOn);
/** The Companion results of a PR body: the same grammar and reading. */
export const layoutCompanions = (env) => layoutResults(env, parseCompanions);

// ── driver ──────────────────────────────────────────────────────────────────

/**
 * One pass. Returns { code, enqueued: [n], rerun: [n], dequeued: [n],
 * unmergeable: [n] (GitHub refused the enqueue: NOT_MERGEABLE), failures }.
 * `dependsOf(pr, repo)` → the resolver's results (default: layout);
 * `companionsOf(pr, repo)` → the same for its `Companion:` lines.
 */
/**
 * Has no sweep FINISHED in the last {@link SWEEP_EVERY_MS}? `runs`: this
 * workflow's runs. Only a success counts: a sweep replaced in the concurrency
 * group ends `cancelled`. A PR's pass that acted as a sweep looks like any
 * other PR's pass and does not count: the next one is a sweep too, which costs
 * seconds, until a real one finishes. Pure.
 */
export function sweepIsDue(runs, now) {
  return !(runs ?? []).some(
    (r) =>
      r?.conclusion === "success" &&
      SWEEP_EVENTS.has(r.event) &&
      Date.parse(r.updated_at ?? "") >= now - SWEEP_EVERY_MS
  );
}

/** {@link sweepIsDue}, read live. Unreadable = due: judging every PR is safe. */
function readSweepIsDue(gh, repo, token, now, log) {
  // Created up to 2 h ago: a pass can wait that long for a runner.
  const since = new Date(now - 2 * 3_600_000).toISOString().slice(0, 19);
  try {
    const runs = gh.rest(
      `repos/${repo}/actions/workflows/merge-bot.yml/runs?status=success&created=%3E%3D${since}Z&per_page=100`,
      { token }
    )?.workflow_runs;
    return sweepIsDue(runs, now);
  } catch (e) {
    log(
      `::warning::could not read the bot's last sweeps (${e.message}): judging every PR`
    );
    return true;
  }
}

export async function runBot({
  env = process.env,
  argv = process.argv,
  log = console.log,
  gh = ghTransport({ env }),
  dependsOf = null,
  companionsOf = null,
  now = Date.now(),
} = {}) {
  const repo = env.GITHUB_REPOSITORY;
  const readToken = env.GH_TOKEN || env.GITHUB_TOKEN || "";
  const botToken = env.MERGE_BOT_TOKEN || "";
  const event = env.GITHUB_EVENT_NAME ?? "workflow_dispatch";
  const payload = env.GITHUB_EVENT_PATH
    ? JSON.parse(readFileSync(env.GITHUB_EVENT_PATH, "utf8"))
    : {};
  const askedDry =
    argv.includes("--dry-run") ||
    env.MERGE_BOT_DRY_RUN === "true" ||
    env.MERGE_BOT_DRY_RUN === "1";
  const dryRun = askedDry || !botToken;
  const whileRed = env.MERGE_BOT_ENQUEUE_WHILE_RED === "true";
  const out = {
    code: 0,
    enqueued: [],
    rerun: [],
    dequeued: [],
    unmergeable: [],
    told: [],
    drafted: [],
    sameFiles: [],
    failures: 0,
  };
  if (!repo) {
    log("::warning::no GITHUB_REPOSITORY: nothing to do");
    return out;
  }
  if (!botToken)
    log(
      "::warning::The Synap Merge Bot app token is absent (secrets SYNAP_MERGE_BOT_APP_ID / SYNAP_MERGE_BOT_KEY unset, or the mint failed): judging only, nothing is enqueued or run again."
    );
  else if (askedDry) log("dry run: judging only, nothing is written");
  const depends = dependsOf ?? layoutDepends(env);
  const companions = companionsOf ?? layoutCompanions(env);

  // A PR's own CI run judges that PR only, unless a sweep is due; anything
  // else sweeps.
  const wr = payload.workflow_run;
  const prRun = event === "workflow_run" && wr?.event === "pull_request";
  const prMode = prRun && !readSweepIsDue(gh, repo, readToken, now, log);
  let prs;
  try {
    prs = listOpenPrs(gh, repo, readToken);
  } catch (e) {
    log(`::warning::could not list the open PRs (${e.message}); nothing done`);
    return out;
  }
  markHolders(gh, repo, prs, botToken || readToken, log);
  // K, before E: a hold whose end has come takes nothing out of the queue.
  const endedHolds = settleHolds(gh, repo, prs, readToken, now, log);
  // E: every pass takes a held PR out of the queue (it reads nothing more:
  // comments, queue state and enqueues come with the listing), so a /hold
  // pass replaced in its concurrency group is answered by the next one.
  for (const pr of prs) {
    const why = dequeueReason(pr);
    if (!why) continue;
    if (dryRun) {
      log(`#${pr.number} WOULD leave the merge queue: ${why}`);
      continue;
    }
    if (dequeue(gh, repo, pr, why, botToken, log)) {
      out.dequeued.push(pr.number);
      pr.isInMergeQueue = false; // no dependent rides on it in this pass
    } else out.failures++;
  }
  // A /hold comment's pass only dequeues: it runs outside the enqueue
  // passes' concurrency group, so it must never enqueue.
  if (event === "issue_comment") {
    log(
      `/hold pass: ${out.dequeued.length} taken out of the merge queue${out.dequeued.length ? ` (#${out.dequeued.join(", #")})` : ""}, ${out.failures} write(s) failed`
    );
    out.code = out.failures ? 1 : 0;
    return out;
  }
  // Said by the enqueue passes only: they never run two at once.
  sayHoldsEnded(gh, repo, endedHolds, {
    dryRun,
    token: botToken,
    readToken,
    log,
  });
  // The queue as the PR list saw it; a PR enqueued in this pass joins it.
  const queued = new Map(
    prs.filter((p) => p.isInMergeQueue).map((p) => [p.number, p.headRefOid])
  );
  // Every open PR's commits, read with the list: a PR judged alone (its own
  // CI run) is still compared with all of them.
  const carriers = commitCarriers(prs);
  const everyPr = prs; // `prs` narrows to one PR on a PR's own pass
  const live = liveRequiredChecks(gh, repo, readToken);
  const names = [...new Set([...REQUIRED_CHECKS, ...(live ?? [])])];
  const riding = Boolean(live?.includes(HOLD_CHECK));
  log(
    live
      ? `required checks: ${names.join(", ")}; dependents ${riding ? "ride their queued dependency" : `wait for their dependency to merge ("${HOLD_CHECK}" is not required)`}`
      : `::warning::could not read main's required checks: using ${names.join(", ")}; dependents wait for their dependency to merge`
  );
  let mainRuns = null;
  try {
    mainRuns =
      gh.rest(
        `repos/${repo}/actions/workflows/${CI_WORKFLOW}/runs?branch=main&event=push&per_page=50`,
        { token: readToken }
      )?.workflow_runs ?? [];
  } catch (e) {
    log(`::warning::could not read main's CI runs (${e.message})`);
  }
  const mainRed = mainRuns ? mainState(mainRuns) : "unknown";
  log(
    `main is ${mainRed}${mainRed === "green" ? "" : whileRed ? ": MERGE_BOT_ENQUEUE_WHILE_RED=true, every eligible PR is enqueued" : ": only PRs that jump are enqueued"}`
  );
  if (prMode) prs = prs.filter((p) => p.headRefOid === wr.head_sha);
  log(
    `${prMode ? `CI run ${wr.id} of ${String(wr.head_sha).slice(0, 9)}` : `sweep (${prRun ? "none finished in the last 15 min" : event})`}: ${prs.length} open PR(s)`
  );

  if (!prMode && mainRuns) {
    // A main-red fix opens a window whatever made the PRs red (D).
    let merged = [];
    try {
      merged =
        gh.rest(
          `repos/${repo}/pulls?state=closed&base=main&sort=updated&direction=desc&per_page=100`,
          { token: readToken }
        ) ?? [];
    } catch (e) {
      log(
        `::warning::could not read the merged PRs (${e.message}); no main-red fix window this sweep`
      );
    }
    const fixWindow = mainRedFixWindow(merged, mainRuns, { now });
    // The list is one page: a fix it does not hold is not a fix that never merged.
    if (!fixWindow && Array.isArray(merged) && merged.length >= 100)
      log(
        "::warning::the 100 most recently updated closed PRs hold no main-red fix merged in the last 24 h; an older-updated one would be missed"
      );
    await victims({
      gh,
      repo,
      prs,
      readToken,
      botToken,
      dryRun,
      log,
      windows: [mainRedWindow(mainRuns, { now }), fixWindow].filter(Boolean),
      out,
    });
  }

  // A + B + C: the jumpers first, then the oldest first.
  const jumps = (p) => Boolean(jumpReason(p, { mainRed: mainRed === "red" }));
  const ordered = [...prs].sort((a, b) => Number(jumps(b)) - Number(jumps(a)));
  const ctx = { riding, mainRed, whileRed };
  const ctxWrite = { dryRun, token: botToken, log };
  // I. Without `green`, the PR's checks were not read yet: read them first.
  const sayNotQueued = (pr, reasons, { green = false } = {}) => {
    const why = notQueuedWhy(reasons);
    if (!why || out.told.length >= MAX_WHY_COMMENTS) return;
    try {
      if (hasMarker(gh, repo, pr, why.marker, readToken)) return;
      // fix-names.mjs already said it, with the same lines to add.
      if (
        why.kinds.join() === "fix-name" &&
        hasMarker(gh, repo, pr, FIX_NAMES_HELD, readToken)
      )
        return;
      if (!green) {
        const runs = gh.rest(
          `repos/${repo}/commits/${pr.headRefOid}/check-runs?filter=latest&per_page=100`,
          { token: readToken }
        );
        if (!requiredChecksState(runs?.check_runs, pr.headRefOid, names).ok)
          return;
      }
      if (!dryRun)
        gh.rest(`repos/${repo}/issues/${pr.number}/comments`, {
          token: botToken,
          method: "POST",
          body: { body: why.body },
        });
      out.told.push(pr.number);
      log(
        `#${pr.number} ${dryRun ? "WOULD be told" : "told"} why it is not queued (${why.kinds.join(", ")})`
      );
    } catch (e) {
      log(
        `::warning::#${pr.number} could not be told why it is not queued (${e.message})`
      );
    }
  };
  // A `fix` PR that names no problem it closes (not queued, above), or the
  // third fix of one subject (a warning), is told once, whatever else holds it
  // (scripts/ci/fix-names.mjs).
  const fixNames = {
    ...ctxWrite,
    readToken,
    now,
    cache: {},
    skip: isDependabot,
    needsName: needsProblemName,
    hasMarker: (p, marker) => hasMarker(gh, repo, p, marker, readToken),
  };
  // J: before any enqueue, so a PR that broke the queue is not let back in.
  const reader = queueReader({
    gh,
    repo,
    token: readToken,
    workflow: CI_WORKFLOW,
    required: names,
    log,
  });
  const broke = draftQueueFailed({
    gh,
    repo,
    prs: ordered,
    reader,
    readToken,
    mainRed,
    now,
    out,
    ...ctxWrite,
  });
  for (const pr of ordered) {
    const tag = `#${pr.number}`;
    if (broke.has(pr.number)) continue; // said by draftQueueFailed
    try {
      sayFixNames(gh, repo, pr, fixNames);
    } catch (e) {
      log(`::warning::${tag}: the fix-names comment failed (${e.message})`);
    }
    const shared = sharedCommitOf(pr, carriers);
    const cheap = enqueueReasons({ pr, shared, ...ctx });
    if (cheap.length) {
      log(`${tag} not enqueued: ${cheap.join("; ")}`);
      sayNotQueued(pr, cheap); // its checks are read only if there is something to say
      continue;
    }
    let d;
    let green = false;
    try {
      const runs = gh.rest(
        `repos/${repo}/commits/${pr.headRefOid}/check-runs?filter=latest&per_page=100`,
        { token: readToken }
      );
      const checks = requiredChecksState(
        runs?.check_runs,
        pr.headRefOid,
        names
      );
      const failed = queueFailureFacts(pr, runs?.check_runs, reader);
      const queueFailures = failed.failures;
      if (failed.infra)
        log(
          `${tag} the merge queue failed it ${failed.infra} time(s) at this head on infrastructure (${shown(failed.list.find((f) => f.class === "infra").what)}): ${failed.infra > MAX_INFRA_RETRIES_PER_HEAD ? "too many, it is not let back in" : "not counted"}`
        );
      // Depends-On, Companion and the files are read only for a PR whose
      // checks are green.
      green = checks.ok;
      if (checks.ok) {
        const dep = dependsState(await depends(pr, repo), {
          repo,
          queued,
          waive: descendantNumbers(pr, carriers),
        });
        if (dep.waived?.length)
          log(
            `${tag} Depends-On #${dep.waived.join(", #")} carries this PR's commits, so that wait is skipped`
          );
        const held = companionHolds(await companions(pr, repo));
        if (held.length) sayCompanionHold(gh, repo, pr, held, ctxWrite);
        const files = listPrFiles(gh, repo, pr.number, readToken);
        const commits = isDependabotAuthor(pr)
          ? dependabotOnly(listPrCommits(gh, repo, pr.number, readToken))
          : undefined;
        d = enqueueDecision({
          pr,
          checks,
          depends: dep,
          companions: held,
          files,
          queueFailures,
          green: greenSince(runs?.check_runs, pr.headRefOid, names),
          commits,
          shared,
          now,
          ...ctx,
        });
      } else
        d = {
          enqueue: false,
          reasons: enqueueReasons({
            pr,
            checks,
            queueFailures,
            shared,
            ...ctx,
          }),
        };
    } catch (e) {
      log(`${tag} not enqueued: a read failed (${e.message})`);
      continue;
    }
    if (!d.enqueue) {
      log(`${tag} not enqueued: ${d.reasons.join("; ")}`);
      if (green) sayNotQueued(pr, d.reasons, { green });
      continue;
    }
    const how = d.jump
      ? ` with jump (${d.jumpReason})`
      : d.rides.length
        ? ` behind #${d.rides.join(", #")} (rides with its dependency)`
        : "";
    if (dryRun) {
      log(`${tag} WOULD enqueue${how} at ${pr.headRefOid.slice(0, 9)}`);
      continue;
    }
    const entered = enqueue(gh, pr, d.jump, botToken, log, how);
    if (entered === true) {
      out.enqueued.push(pr.number);
      queued.set(pr.number, pr.headRefOid);
    } else if (entered === "unmergeable") out.unmergeable.push(pr.number);
    else out.failures++;
  }
  // H: once the queue is empty, the drafts that waited for it.
  out.released = releaseHeldDrafts({
    gh,
    repo,
    prs: everyPr,
    queued: queued.size,
    token: readToken,
    dryRun,
    log,
  }).released;
  // F: the stale-PR sweep, on a real sweep only (never faster than every 15
  // min: it adds CI load). Its failure is a warning: it never turns the pass
  // red and never undoes what A-E did.
  if (!prRun) {
    try {
      warnSameFiles({ gh, repo, prs, queued, readToken, out, ...ctxWrite });
    } catch (e) {
      log(`::warning::the same-files warning failed (${e.message})`);
    }
    try {
      out.swept = staleSweep({
        reader,
        gh,
        repo,
        prs,
        readToken,
        botToken,
        dryRun,
        log,
        now,
        mainRed,
        closeDrafts: env.STALE_DRAFT_CLOSE === "true",
        skip: [...out.enqueued, ...out.rerun, ...out.dequeued, ...broke],
        summaryFile: env.GITHUB_STEP_SUMMARY,
      });
    } catch (e) {
      log(
        `::warning::stale-PR sweep failed (${e.message}); the rest of the pass stands`
      );
    }
  }
  log(
    `done: ${out.dequeued.length ? `${out.dequeued.length} taken out of the queue (#${out.dequeued.join(", #")}), ` : ""}${out.enqueued.length} enqueued${out.enqueued.length ? ` (#${out.enqueued.join(", #")})` : ""}, ${out.drafted.length ? `${out.drafted.length} back to draft (#${out.drafted.join(", #")}), ` : ""}${out.rerun.length} run again${out.rerun.length ? ` (#${out.rerun.join(", #")})` : ""}, ${out.unmergeable.length ? `${out.unmergeable.length} refused as not mergeable (#${out.unmergeable.join(", #")}), ` : ""}${out.failures} write(s) failed`
  );
  out.code = out.failures ? 1 : 0;
  return out;
}

/**
 * Did the bot already post the comment that starts with `marker` on this PR?
 * ONE reader for every once-only comment. The listing holds the last 50
 * comments: on a longer thread the marker may lie before them, so then the
 * whole thread is read (REST, 100 a page, 10 pages). A thread that cannot be
 * read counts as "told": a comment said twice is worse than one not said.
 */
export function hasMarker(gh, repo, pr, marker, token) {
  const starts = (c) => String(c?.body ?? "").startsWith(marker);
  const nodes = pr.comments?.nodes ?? [];
  if (nodes.some(starts)) return true;
  if ((pr.comments?.totalCount ?? nodes.length) <= nodes.length) return false;
  for (let page = 1; page <= 10; page++) {
    let batch;
    try {
      batch = gh.rest(
        `repos/${repo}/issues/${pr.number}/comments?per_page=100&page=${page}`,
        { token }
      );
    } catch {
      return true;
    }
    if (!Array.isArray(batch)) return true;
    if (batch.some(starts)) return true;
    if (batch.length < 100) return false;
  }
  return true;
}

/** Tell a PR, once per hold, that its hold ended (section K). A failed comment is only logged. */
function sayHoldsEnded(gh, repo, ended, { dryRun, token, readToken, log }) {
  for (const { pr, by, at, why } of ended) {
    const marker = `<!-- hold-ended: ${at} -->`;
    if (hasMarker(gh, repo, pr, marker, readToken)) continue;
    if (dryRun) {
      log(`#${pr.number} WOULD be told its hold ended`);
      continue;
    }
    const still = holdOf(pr);
    try {
      gh.rest(`repos/${repo}/issues/${pr.number}/comments`, {
        token,
        method: "POST",
        body: {
          body: `${marker}\nThe hold by ${by} ended by itself: ${why}. ${still ? `An earlier hold by ${still.by} still stands.` : "The merge bot queues this PR once it is ready and green."} (scripts/ci/merge-bot.mjs.)`,
        },
      });
    } catch (e) {
      log(
        `::warning::#${pr.number}: its hold ended, but the comment saying so failed (${e.message})`
      );
    }
  }
}

/**
 * J. Send each PR the queue failed on its own code back to draft: the comment
 * first (its owner is told whatever happens next), then the conversion. A PR
 * whose comment or conversion failed is kept out of the queue for this pass
 * and tried again by the next one; both show as a failed write (a red pass).
 * Nothing is drafted while main is KNOWN red: the red may be main's.
 * Returns the numbers no enqueue may take in this pass.
 */
function draftQueueFailed({
  gh,
  repo,
  prs,
  reader,
  readToken,
  token,
  dryRun,
  mainRed,
  now,
  log,
  out,
}) {
  if (mainRed === "red") return new Set();
  const skip = new Set([...out.rerun, ...out.dequeued]);
  const broke = new Set();
  for (const pr of prs) {
    if (broke.size >= MAX_QUEUE_DRAFTS) break;
    if (pr.isDraft || !queueFailedCandidates(pr) || sweepExclusion(pr, skip))
      continue;
    const tag = `#${pr.number}`;
    let cause;
    try {
      const runs = gh.rest(
        `repos/${repo}/commits/${pr.headRefOid}/check-runs?filter=latest&per_page=100`,
        { token: readToken }
      );
      cause = queueDraftCause(
        pr,
        queueFailureFacts(pr, runs?.check_runs, reader),
        now
      );
      if (!cause) continue;
      // The listing is seconds old: a push or a person may have been faster.
      const live = gh.rest(`repos/${repo}/pulls/${pr.number}`, {
        token: readToken,
      });
      if (live?.head?.sha !== pr.headRefOid || live?.draft !== false) {
        log(`${tag} not moved to draft: it changed since it was listed`);
        continue;
      }
    } catch (e) {
      log(`::warning::${tag} its queue failure was not judged (${e.message})`);
      continue;
    }
    broke.add(pr.number);
    if (dryRun) {
      log(`${tag} WOULD go back to draft: ${shown(cause.what)}`);
      continue;
    }
    try {
      const marker = queueDraftMarker(pr.headRefOid, cause.run);
      if (!hasMarker(gh, repo, pr, marker, readToken))
        gh.rest(`repos/${repo}/issues/${pr.number}/comments`, {
          token,
          method: "POST",
          body: { body: queueDraftComment(pr, cause) },
        });
      const d = gh.graphql(TO_DRAFT, { id: pr.id }, { token });
      if (d?.data?.convertPullRequestToDraft?.pullRequest?.isDraft !== true)
        throw new Error("GitHub did not say it is a draft");
      pr.isDraft = true;
      out.drafted.push(pr.number);
      log(`${tag} back to draft: ${shown(cause.what)} (run ${cause.run})`);
    } catch (e) {
      out.failures++;
      log(
        `::error::${tag} the queue failed it on its own code, but it could not be told or moved to draft (${e.message}); not queued, tried again next pass`
      );
    }
  }
  return broke;
}

const dependsOnNumbers = (pr) =>
  [...String(pr?.body ?? "").matchAll(/^\s*Depends-On:.*#(\d+)/gim)].map((m) =>
    Number(m[1])
  );

/**
 * L. The ready PRs that change a file a queued PR changes: [{ pr, other,
 * files }], the first such queued PR for each. Two queued PRs: the one that
 * entered later. Not a stack (a shared commit, a Depends-On): it overlaps by
 * design. `filesOf`: number → paths. `queued`: numbers, in order. Pure.
 */
export function sameFiles(prs, queued, filesOf) {
  const order = [...queued];
  const byNumber = new Map(prs.map((p) => [p.number, p]));
  const own = (n) =>
    (filesOf.get(n) ?? []).filter(
      (f) => !SHARED_FILES.some((re) => re.test(f))
    );
  // An entry of this pass has no timeline event yet: it came last.
  const entered = (p) =>
    p.isInMergeQueue ? (latestEnqueueOf(p)?.at ?? 0) : Infinity;
  const out = [];
  for (const pr of prs) {
    if (
      prGates(pr).length ||
      pr.mergeable === "CONFLICTING" ||
      isDependabot(pr) ||
      holdOf(pr)
    )
      continue;
    const mine = new Set(own(pr.number));
    const commits = new Set(commitOidsOf(pr) ?? []);
    for (const n of order) {
      const other = byNumber.get(n);
      if (!other || n === pr.number) continue;
      if (
        order.includes(pr.number) &&
        (entered(pr) - entered(other) || pr.number - n) < 0
      )
        continue;
      if (
        dependsOnNumbers(pr).includes(n) ||
        dependsOnNumbers(other).includes(pr.number) ||
        (commitOidsOf(other) ?? []).some((oid) => commits.has(oid))
      )
        continue;
      const files = own(n).filter((f) => mine.has(f));
      if (!files.length) continue;
      out.push({ pr, other: n, files });
      break;
    }
  }
  return out;
}

/** Say {@link sameFiles} on each PR, once per head. A warning: it holds nothing. */
function warnSameFiles({
  gh,
  repo,
  prs,
  queued,
  readToken,
  token,
  dryRun,
  log,
  out,
}) {
  if (!queued.size) return;
  const filesOf = new Map(
    listOpenPrs(gh, repo, readToken, FILES_QUERY).map((p) => [
      p.number,
      (p.files?.nodes ?? []).map((f) => f.path),
    ])
  );
  for (const { pr, other, files } of sameFiles(prs, queued.keys(), filesOf)) {
    if (out.sameFiles.length >= MAX_SAME_FILES_COMMENTS) return;
    const marker = `<!-- same-files: ${pr.headRefOid} -->`;
    if (hasMarker(gh, repo, pr, marker, readToken)) continue;
    const list = files
      .slice(0, 5)
      .map((f) => `- \`${shown(f)}\``)
      .join("\n");
    if (!dryRun)
      gh.rest(`repos/${repo}/issues/${pr.number}/comments`, {
        token,
        method: "POST",
        body: {
          body: `${marker}\n#${other} is in the merge queue and changes ${files.length === 1 ? "a file" : `${files.length} files`} this PR changes too:\n${list}${files.length > 5 ? "\n- …" : ""}\n\nNothing is blocked. Once #${other} has landed, check that this change still holds on top of it: \`gh pr update-branch ${pr.number}\` brings it in. (scripts/ci/merge-bot.mjs, said once per commit.)`,
        },
      });
    out.sameFiles.push(pr.number);
    log(
      `#${pr.number} ${dryRun ? "WOULD be told" : "told"} it changes the same files as queued #${other}`
    );
  }
}

/** Tell a companion-held PR why, once per PR. A failed comment is only logged. */
function sayCompanionHold(gh, repo, pr, held, { dryRun, token, log }) {
  if (hasMarker(gh, repo, pr, COMPANION_MARKER, token)) return;
  if (dryRun) {
    log(`#${pr.number} WOULD be told its Companion holds it`);
    return;
  }
  try {
    gh.rest(`repos/${repo}/issues/${pr.number}/comments`, {
      token,
      method: "POST",
      body: { body: companionComment(held) },
    });
  } catch (e) {
    log(
      `::warning::#${pr.number} is held for its Companion, but the comment saying so failed (${e.message})`
    );
  }
}

/**
 * Enqueue one PR with the bot's token: with the jump, then (if GitHub refuses
 * it) without. "Already queued" (a concurrent pass got there first) counts as
 * entered. True when it entered; "unmergeable" when GitHub refused it as not
 * mergeable (NOT_MERGEABLE: a skip, never retried without the jump, which
 * would be refused the same way); false when the write failed.
 */
function enqueue(gh, pr, jump, token, log, how = "") {
  const tag = `#${pr.number}`;
  let last;
  for (const j of jump ? [true, false] : [false]) {
    try {
      const res = gh.graphql(
        ENQUEUE,
        { id: pr.id, oid: pr.headRefOid, jump: j },
        { token }
      );
      const e = res?.data?.enqueuePullRequest?.mergeQueueEntry;
      log(
        `${tag} enqueued${j || !jump ? how : " (no jump)"}: position ${e?.position ?? "?"}, ${e?.state ?? "?"}`
      );
      return true;
    } catch (e) {
      if (ALREADY_QUEUED.test(e.message)) {
        log(`${tag} was already queued (${e.message})`);
        return true;
      }
      if (NOT_MERGEABLE.test(e.message)) {
        log(
          `${tag} not enqueued: GitHub refused it as not mergeable (${e.message}); skipped: only its author can resolve it`
        );
        return "unmergeable";
      }
      last = e;
      if (j)
        log(
          `::warning::${tag} could not jump the queue (${e.message}); enqueuing it without the jump`
        );
    }
  }
  log(`::warning::${tag} could not be enqueued: ${last.message}`);
  return false;
}

/**
 * Take a held PR out of the merge queue with the bot's token, then say so on
 * the PR (a failed comment is logged, never undoes the dequeue). True when it
 * left the queue.
 */
function dequeue(gh, repo, pr, why, token, log) {
  const tag = `#${pr.number}`;
  try {
    gh.graphql(DEQUEUE, { id: pr.id }, { token });
  } catch (e) {
    log(
      `::warning::${tag} could not be taken out of the merge queue: ${e.message}`
    );
    return false;
  }
  log(`${tag} taken out of the merge queue: ${why}`);
  try {
    gh.rest(`repos/${repo}/issues/${pr.number}/comments`, {
      token,
      method: "POST",
      body: {
        body: `The merge bot took this PR out of the merge queue: ${why}. An \`/unhold\` comment (on its own line) lets the bot enqueue it again; the founder's prcheck enqueues it now (scripts/ci/merge-bot.mjs).`,
      },
    });
  } catch (e) {
    log(
      `::warning::${tag} left the queue, but the comment saying so failed (${e.message})`
    );
  }
  return true;
}

async function victims({
  gh,
  repo,
  prs,
  readToken,
  botToken,
  dryRun,
  log,
  windows,
  out,
}) {
  if (!windows.length) {
    log("main: no red→green transition and no main-red fix merged to answer");
    return;
  }
  // A marker of ANY open window means the PR was already run again for it.
  const openKeys = windows.map((w) => w.key);
  for (const w of windows)
    log(`${windowCause(w)}: window ${w.start ?? "…"} → ${w.end}`);
  // A PR is run again at most once per sweep, whichever window chose it.
  const chosen = new Set();
  let mainSha;
  let toggled = 0;
  const candidates = windows.flatMap((w) =>
    prs.map((p) => ({ window: w, pr: p }))
  );
  for (const { window, pr } of candidates) {
    const tag = `#${pr.number}`;
    if (chosen.has(pr.number)) continue;
    if (victimReasons({ pr, window }).length) continue;
    if (toggled >= MAX_TOGGLES_PER_SWEEP) {
      log(
        `${tag} and later victims wait for the next sweep (at most ${MAX_TOGGLES_PER_SWEEP} per sweep)`
      );
      break;
    }
    const failedWhen = window.fix
      ? `failed before main-red fix #${window.fix.number} merged`
      : "failed while main was red";
    try {
      const runs =
        gh.rest(
          `repos/${repo}/actions/workflows/${CI_WORKFLOW}/runs?event=pull_request&head_sha=${pr.headRefOid}&per_page=20`,
          { token: readToken }
        )?.workflow_runs ?? [];
      const latestRun =
        [...runs].sort((a, b) => at(b.created_at) - at(a.created_at))[0] ??
        null;
      let why = victimReasons({ pr, window, latestRun });
      if (why.length) {
        if (latestRun?.conclusion === "failure")
          log(`${tag} not run again: ${why.join("; ")}`);
        continue;
      }
      const markers =
        gh.rest(
          `repos/${repo}/commits/${pr.headRefOid}/check-runs?check_name=${encodeURIComponent(RERUN_CHECK_NAME)}&per_page=100`,
          { token: readToken }
        )?.check_runs ?? [];
      why = victimReasons({ pr, window, latestRun, markers });
      const other = markers.find(
        (m) => m.external_id !== window.key && openKeys.includes(m.external_id)
      );
      if (other) why.push(`already run again for ${other.external_id}`);
      if (why.length) {
        log(`${tag} not run again: ${why.join("; ")}`);
        continue;
      }
      mainSha ??= gh.rest(`repos/${repo}/git/ref/heads/main`, {
        token: readToken,
      })?.object?.sha;
      const p = gh.rest(`repos/${repo}/pulls/${pr.number}`, {
        token: readToken,
      });
      let behindBy = null;
      if (p?.mergeable === true && mainSha)
        behindBy =
          gh.rest(
            `repos/${repo}/compare/${mainSha}...${pr.headRefOid}?per_page=1`,
            { token: readToken }
          )?.behind_by ?? null;
      const d = victimDecision({
        pr,
        window,
        latestRun,
        markers,
        merge: { mergeable: p?.mergeable ?? null, behindBy },
      });
      if (!d.rerun) {
        log(`${tag} not run again: ${d.reasons.join("; ")}`);
        continue;
      }
      toggled++;
      chosen.add(pr.number);
      const how =
        d.how === "update-branch"
          ? `main brought in (${behindBy} commit(s) behind)`
          : "draft → ready";
      if (dryRun) {
        log(
          `${tag} WOULD run CI again, ${how} (run ${latestRun.id} ${failedWhen})`
        );
        continue;
      }
      // A refused update is said once, on the marker; the run goes red once.
      let refused = null;
      if (d.how === "update-branch") {
        try {
          updateBranch(gh, repo, pr, botToken);
        } catch (e) {
          refused = e.message;
          out.failures++;
          log(
            `::warning::${tag} main could not be brought in (${refused}): run \`gh pr update-branch ${pr.number}\` by hand`
          );
        }
      } else toggleReady(gh, pr, botToken);
      if (!refused) {
        out.rerun.push(pr.number);
        log(
          `${tag} CI started again (${how}); run ${latestRun.id} ${failedWhen}`
        );
      }
      try {
        gh.rest(`repos/${repo}/check-runs`, {
          token: readToken,
          method: "POST",
          body: {
            name: RERUN_CHECK_NAME,
            head_sha: pr.headRefOid,
            status: "completed",
            conclusion: "neutral",
            external_id: window.key,
            output: markerOutput({
              window,
              latestRun,
              pr,
              refused,
              how: d.how,
            }),
          },
        });
      } catch (e) {
        log(
          `::warning::${tag} the once-only marker could not be posted (${e.message}); its new run, created after the window, still keeps it from a second time`
        );
      }
    } catch (e) {
      out.failures++;
      log(`::error::${tag} victim: ${e.message}`);
    }
  }
}

/**
 * F. The stale-PR sweep: judge every open PR with sweepDecisions, read what
 * it still needs (how far each update candidate is behind main, at most
 * MAX_SWEEP_COMPARES; the queued runs, once), judge again, then act. Writes
 * use the bot's token; every write failure is a warning, never a failed
 * pass. Every decision goes to the log and, when given, the job summary.
 * Returns { updated, commented, closed, would (dry run), warnings }.
 */
export function staleSweep({
  gh,
  repo,
  prs,
  readToken,
  botToken,
  dryRun,
  log,
  now,
  mainRed,
  closeDrafts = false,
  skip = [],
  summaryFile,
  reader = null,
}) {
  const res = {
    updated: [],
    commented: [],
    closed: [],
    would: [],
    warnings: 0,
  };
  const lines = [];
  const say = (l) => {
    lines.push(l);
    log(l);
  };
  const warn = (l) => {
    res.warnings++;
    say(`::warning::${l}`);
  };
  const env = { closeDrafts, mainRed, skip };
  const queue =
    reader ??
    queueReader({
      gh,
      repo,
      token: readToken,
      workflow: CI_WORKFLOW,
      required: REQUIRED_CHECKS,
      log,
    });
  let decisions = sweepDecisions(prs, now, env);
  const needQf = decisions.filter((d) => d.needs === "queueFailed");
  if (needQf.length) {
    const facts = {};
    const nameOf = new Map(prs.map((p) => [p.number, p]));
    for (const d of needQf.slice(0, MAX_SWEEP_QUEUE_READS)) {
      facts[d.number] = null;
      const p = nameOf.get(d.number);
      try {
        const runs = gh.rest(
          `repos/${repo}/commits/${p.headRefOid}/check-runs?filter=latest&per_page=100`,
          { token: readToken }
        );
        // The enqueue's own derivation.
        facts[d.number] = queueFailureFacts(p, runs?.check_runs, queue);
      } catch (e) {
        warn(
          `stale sweep: #${d.number} queue failures could not be read (${e.message})`
        );
      }
    }
    env.queueFailed = facts;
    decisions = sweepDecisions(prs, now, env);
  }
  const needBehind = decisions.filter((d) => d.needs === "behindBy");
  if (needBehind.length) {
    const behindBy = {};
    let mainSha = null;
    try {
      mainSha = gh.rest(`repos/${repo}/git/ref/heads/main`, {
        token: readToken,
      })?.object?.sha;
    } catch (e) {
      warn(`stale sweep: could not read main's tip (${e.message})`);
    }
    for (const d of needBehind.slice(0, MAX_SWEEP_COMPARES)) {
      behindBy[d.number] = null;
      if (!mainSha) continue;
      try {
        const b = gh.rest(
          `repos/${repo}/compare/${mainSha}...${d.head}?per_page=1`,
          { token: readToken }
        )?.behind_by;
        behindBy[d.number] = Number.isInteger(b) ? b : null;
      } catch (e) {
        warn(
          `stale sweep: #${d.number} could not be compared with main (${e.message})`
        );
      }
    }
    env.behindBy = behindBy;
    decisions = sweepDecisions(prs, now, env);
  }
  if (decisions.some((d) => d.needs === "queuedRuns")) {
    try {
      const q = gh.rest(`repos/${repo}/actions/runs?status=queued&per_page=1`, {
        token: readToken,
      })?.total_count;
      env.queuedRuns = Number.isInteger(q) ? q : null;
    } catch (e) {
      env.queuedRuns = null;
      warn(
        `stale sweep: could not count the queued runs (${e.message}); no update this pass`
      );
    }
    decisions = sweepDecisions(prs, now, env);
  }
  const byNumber = new Map(prs.map((p) => [p.number, p]));
  const queueRunsOf = (pr, since) =>
    queue
      .runs()
      .filter(
        (r) =>
          new RegExp(`/pr-${pr.number}-`).test(r.head_branch ?? "") &&
          r.conclusion === "failure" &&
          (since === null || Date.parse(r.created_at ?? "") > since)
      )
      .slice(0, 5);
  /** Which queue runs failed it and at which step; a failed read is a warning, the comment goes without. */
  const queueDetail = (pr, d) => {
    try {
      const runs = queueRunsOf(pr, d.since).map((r) => {
        let steps = [];
        try {
          const jobs = gh.rest(
            `repos/${repo}/actions/runs/${r.id}/jobs?filter=latest&per_page=100`,
            { token: readToken }
          );
          for (const j of jobs?.jobs ?? [])
            if (j.conclusion === "failure")
              for (const st of j.steps ?? [])
                if (st.conclusion === "failure")
                  steps.push(`${j.name}: ${st.name}`);
        } catch (e) {
          warn(
            `#${d.number} queue run ${r.id}: its jobs could not be read (${e.message})`
          );
        }
        return { url: r.html_url ?? `run ${r.id}`, steps: steps.slice(0, 4) };
      });
      return { runs };
    } catch (e) {
      warn(
        `#${d.number} the failed queue runs could not be read (${e.message}); the comment goes without them`
      );
      return null;
    }
  };
  const comment = (pr, body) =>
    gh.rest(`repos/${repo}/issues/${pr.number}/comments`, {
      token: botToken,
      method: "POST",
      body: { body },
    });
  for (const d of decisions) {
    const tag = `#${d.number}`;
    const pr = byNumber.get(d.number);
    if (d.action === "none") {
      say(`${tag} stale sweep: nothing: ${d.reason}`);
      continue;
    }
    if (dryRun) {
      res.would.push(d.number);
      say(`${tag} stale sweep WOULD ${d.action}: ${d.reason}`);
      continue;
    }
    if (d.action === "update") {
      let refused = null;
      try {
        updateBranch(gh, repo, pr, botToken);
        res.updated.push(d.number);
        say(`${tag} stale sweep: main brought in: ${d.reason}`);
      } catch (e) {
        refused = e.message;
        warn(
          `${tag} stale sweep: main could not be brought in (${refused}): run \`gh pr update-branch ${d.number}\` by hand`
        );
      }
      try {
        comment(pr, sweepComment(pr, d, { refused }));
        res.commented.push(d.number);
      } catch (e) {
        warn(
          `${tag} stale sweep: the comment failed (${e.message}); without its marker this head may be judged again`
        );
      }
      continue;
    }
    if (d.action === "close-draft") {
      try {
        comment(pr, sweepComment(pr, d, { closed: true }));
        res.commented.push(d.number);
      } catch (e) {
        warn(
          `${tag} stale sweep: the comment failed (${e.message}); the draft is not closed without it`
        );
        continue;
      }
      try {
        gh.rest(`repos/${repo}/pulls/${d.number}`, {
          token: botToken,
          method: "PATCH",
          body: { state: "closed" },
        });
        res.closed.push(d.number);
        say(`${tag} stale sweep: draft closed: ${d.reason}`);
      } catch (e) {
        warn(
          `${tag} stale sweep: the draft could not be closed (${e.message})`
        );
      }
      continue;
    }
    try {
      comment(
        pr,
        sweepComment(pr, d, {
          detail:
            d.action === "comment-queue-failed" ? queueDetail(pr, d) : null,
        })
      );
      res.commented.push(d.number);
      say(`${tag} stale sweep: commented (${d.action}): ${d.reason}`);
    } catch (e) {
      warn(`${tag} stale sweep: the comment failed (${e.message})`);
    }
  }
  say(
    dryRun
      ? `stale sweep (dry run, nothing written): ${res.would.length} would act${res.would.length ? ` (#${res.would.join(", #")})` : ""}, ${res.warnings} warning(s)`
      : `stale sweep: ${res.updated.length} updated, ${res.commented.length} commented, ${res.closed.length} closed, ${res.warnings} warning(s)`
  );
  if (summaryFile)
    try {
      appendFileSync(
        summaryFile,
        `### Stale-PR sweep\n\n${lines.map((l) => `- ${l.replace(/^::warning::/, "warning: ")}`).join("\n")}\n`
      );
    } catch (e) {
      log(
        `::warning::stale sweep: the job summary could not be written (${e.message})`
      );
    }
  return res;
}

/** The once-only marker's text: what opened the window, and what the bot did. Pure. */
export function markerOutput({ window, latestRun, pr, refused, how }) {
  const failed = window.fix
    ? `Run ${latestRun.id} failed before main-red fix #${window.fix.number} merged (${window.fix.title}).`
    : `Run ${latestRun.id} failed while main was red (runs ${window.firstRed.id}…${window.lastRed.id}).`;
  const once = window.fix ? "Once per main-red fix." : "Once per main red.";
  if (refused)
    return {
      title: window.fix
        ? `Main-red fix #${window.fix.number} merged: bring main in by hand`
        : `Main went green (run ${window.green.id}): bring it in by hand`,
      summary: `${failed} The merge bot could not bring main into this branch (${refused}). Run \`gh pr update-branch ${pr.number}\` (scripts/ci/merge-bot.mjs). ${once}`,
    };
  return {
    title: window.fix
      ? `CI run again after main-red fix #${window.fix.number} merged`
      : `CI run again after main went green (run ${window.green.id})`,
    summary: `${failed} The merge bot ${how === "update-branch" ? "merged main into this branch" : "marked this PR draft and ready again"} so CI tests it with today's main (scripts/ci/merge-bot.mjs). ${once}`,
  };
}

/**
 * Merge main into the PR's branch (the REST update-branch always merges; it
 * never rebases), only at the head the bot judged: a head pushed meanwhile
 * makes GitHub refuse (422). The new head starts CI itself.
 */
function updateBranch(gh, repo, pr, token) {
  gh.rest(`repos/${repo}/pulls/${pr.number}/update-branch`, {
    token,
    method: "PUT",
    body: { expected_head_sha: pr.headRefOid },
  });
}

/** Draft, then ready: a fresh `ready_for_review` CI run. Ready is retried: a PR is never left a draft quietly. */
function toggleReady(gh, pr, token) {
  gh.graphql(TO_DRAFT, { id: pr.id }, { token });
  let last;
  for (let i = 0; i < 3; i++) {
    try {
      gh.graphql(TO_READY, { id: pr.id }, { token });
      return;
    } catch (e) {
      last = e;
    }
  }
  throw new Error(
    `#${pr.number} was marked draft but could not be marked ready again (${last.message}): mark it ready by hand`
  );
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  runBot().then(
    (r) => process.exit(r.code),
    (e) => {
      console.log(`::error::merge bot crashed: ${e.message}`);
      process.exit(1);
    }
  );
}
