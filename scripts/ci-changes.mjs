#!/usr/bin/env node
/**
 * ci-changes.mjs — what a CI run must check, from what the change touched.
 *
 * ── WHY ──────────────────────────────────────────────────────────────────────
 * Measured 2026-10-27 (400 CI runs in 22 h, pod document "Backend CI: where the
 * 2 hours per PR go"): a PR waited ~47 min in the queue and ~65 min for the
 * Full suite. Drafts, negative-control branches and docs-only PRs paid the same
 * 65 min, and every PR built and smoke-tested the Docker image (12 min) even
 * when nothing that goes into the image changed. This script decides, per run,
 * which of those it can skip. ci.yml reads its outputs.
 *
 * ── FAIL-SAFE ────────────────────────────────────────────────────────────────
 * Every output defaults to "run it". Only a positive, narrow match skips
 * anything: an unknown path, a failed `git diff` or a push to main checks
 * everything. ci.yml also runs every job when THIS job fails.
 * One exception, on purpose: the image jobs (see IMAGE_INPUTS).
 *
 * ── THREE TIERS (founder, 2026-10-29, "One trunk, three CI tiers") ──────────
 *   PR       Preflight, the Release gate, and the tests of what the change can
 *            break: the test files it reaches through the import graph, the
 *            tests that name a changed package by path, and every tripwire
 *            (scripts/ci/affected.mjs, scope "selected"), in 1 to 8 shards
 *            sized from their measured cost. Root config and the test runner
 *            run the full suite (affected.mjs ROOT_FULL). API e2e only when
 *            the API surface changed (affected.mjs API_SURFACE).
 *            Into a base with the merge queue (QUEUED_BASES) the graph is
 *            followed one import step only, the NEAR tier (affected.mjs): the
 *            queue runs every test file before the PR lands.
 *   main     every push runs everything, in the full mode on the committed
 *            MAIN_SHARDS plan (8 shards, scripts/ci/shard-plan-8.json;
 *            test-ratchet-shards.mjs); nobody waits on it but a release.
 *            Since 2026-12-18 a push to main takes the Full suite from the
 *            merge queue's all-green run of the same commit, with a safety
 *            net (scripts/ci/queue-verdict.mjs); every other check runs.
 *   release  a pod updates only to a main commit whose post-merge run was
 *            all green (scripts/ci/release-gate-wait.mjs).
 * A required check whose suite this tier does not run still RUNS and passes
 * through an explicit "Not affected" step that writes why to the run's
 * summary; it is never skipped by its `if:` (GitHub counts a skipped job as a
 * passed required check, #441).
 *
 * ── THE MERGE QUEUE: THE FULL SUITE ON THE COMBINED TREE (founder, 2026-12-02,
 * option A of lane M2's options document 0478d70c; finding 5d17588f) ────────
 * A queue entry checks the tree it will land: the Release gate (install,
 * lint, typecheck, build, migrate, boot; the image per IMAGE_INPUTS) and the
 * WHOLE Full suite, every test file, on the combined tree (the PR plus every
 * entry ahead of it, on the main it lands on). Planned like a PR's full
 * tier, by measured cost, in up to QUEUE_MAX_SHARDS shards (a COMMITTED_PLAN
 * change runs the committed 8-shard plan in the full mode: a cost-sized plan
 * cannot vouch for it). API e2e is taken from the PR's OWN run when that run's API e2e AND
 * Full suite both concluded `success` on the PR's head (the approved option
 * keeps it); otherwise it runs too. A docs-only entry (its whole diff from
 * the base, entries ahead included) runs no suite: no test reads a docs-only
 * path (the guard in ci-changes.tripwire.test.ts).
 * ONE EXCEPTION (decision D3 of the UI loop, 2026-12-21): an entry whose whole
 * diff from the base is under apps/pod-admin/ runs the PR's SELECTED tier
 * (pod admin's tests, every tripwire, what the graph reaches), no API e2e, and
 * still the Release gate (build, pod-admin render smoke). Its reason line says
 * so. A push to main never takes the Full suite from such a run
 * (queue-verdict.mjs: only a run whose `Tested scope` is full or none counts).
 * Why: until 2 Dec 2026 a light entry re-ran only every tripwire and took the
 * rest of the Full suite from its PR's own run, a SELECTED tier against an
 * older main. #1466 and #1460, each green alone, broke main together on a
 * normal test (145 red minutes, 30 Nov); the queue could not see it. Since
 * then no test step a push to main runs is skipped by a queue entry, except
 * the image jobs (IMAGE_INPUTS) and API e2e as above
 * (scripts/ci/queue-full-suite.tripwire.test.ts derives both from ci.yml).
 * What a planned full tier is not: main's full mode also collects what each
 * package's vitest config finds (compiled dist tests included) and applies
 * the per-package floors (test-floors.json); the planned tier runs every
 * test file of the import graph, with the 2,000-file floor.
 * Not tolerated: a COMMITTED_PLAN entry (a lockfile, a package.json, ci.yml,
 * a vitest config; and every entry behind it, whose diff includes it) runs
 * main's full mode, which reads no redAtBase: while main is red, such an
 * entry fails on main's red files too (8 shards on the committed plan).
 * Cost (measured 2 Dec on PR runs of the full tier in 8 shards): the verdict
 * 22-25 min after Preflight; 12 shards bring it to ~17 min (inferred). The
 * queue builds 6 entries at once (ruleset ALLGREEN: one run per entry), so
 * ~19 merges an hour against a busiest hour of 11 while runners are free.
 * Runner minutes are free (public repo); the 60-job org cap is the limit:
 * once it binds, 12 shards cost ~16 job-minutes more setup per entry than 8
 * (QUEUE_MAX_SHARDS is the one number to tune from busy-hour queue waits).
 * (Before: "light queue run", #428, 28 Oct; every tripwire since 12 Nov, plan
 * b5820982 §1, decision 51d42f97, superseded by this.)
 *
 * THE DELTA MODE (off by default; repo variable QUEUE_DELTA, "on" turns it on,
 * anything else is the rule above unchanged): an entry whose PR's own run was
 * all green runs the tests that the PR's changes or the MAIN DELTA (what main
 * and the entries ahead gained since that run) can affect, and every tripwire;
 * the full suite still when the delta touches a shared root, is large, or
 * selects most of the suite. Rule, safety case and limits:
 * scripts/ci/queue-delta.mjs.
 *
 * RED AT BASE (Chromium CQ's rule: a failure is the change's when it fails
 * with it, fails on retry, and passes without it). A queue entry's selection
 * carries `redAtBase`: the test files main's latest FINISHED push run named
 * as new failures (its Full suite log, culprit-finder.mjs failingFiles; the
 * run merge-bot.mjs finishedMainRuns calls main's state, so the queue and the
 * bot agree on whether main is red). The judge (test-ratchet.mjs) lists such
 * a file `[red-at-base]` instead of failing the entry: it fails without this
 * entry too, and ejecting the entry would only count a strike against a PR
 * that did not cause it. The ratchet's retry still runs first, so a file it
 * tolerates failed twice here AND failed on main. A newer main run still in
 * progress is not waited for: it has measured nothing yet, and while the
 * latest finished run is red the bot itself calls main red. Unreadable (no
 * token, an API error, no finished run) tolerates nothing: the entry fails
 * as before. Granularity is the FILE: an entry that breaks a second test in
 * a file already red on main lands; main's next push run and the culprit
 * finder catch it.
 *
 * SAME TREE, NOTHING RE-RUNS (2026-10-28): #471 passed all 4 required checks
 * on its PR run, entered the queue with main unchanged, and the queue ran a
 * full ~30-min CI on a merge commit whose tree was the one already tested.
 * Every run records the commit it tested in a step name of "What changed"
 * (`Tested commit <sha>`: the jobs API returns step names). A queue entry
 * whose tree equals the tree of the commit tested by the PR run on which ALL
 * 5 required checks (4 until 2026-11-09) concluded `success` (one run; skipped, neutral or missing
 * is not success) re-runs nothing: the required checks skip, which GitHub
 * reports as passed, and the step summary names the reused run. Since
 * 2026-12-02 only a run whose own tier was the FULL suite (or, for a
 * docs-only PR, no suite) vouches for the entry: "What changed" names it in a
 * second step (`Tested scope <scope>`, TESTED_SCOPE_STEP), and a run that
 * ran a selection, or names no scope, re-runs the whole Full suite in the
 * queue. That run's Full suite already judged every test file on this exact
 * tree, so re-running it would re-ask the question it answered. Anything else
 * falls through to the full queue run above. What it
 * does not re-check: the sibling repos (control-plane-api, app-bases) at
 * main may have moved since.
 *
 * (A log-only "semantic overlap" measure ran here from 31 Oct to 12 Nov,
 * plan d679e92c C1(a). Its answer, from 292 light entries: a median 1,752 of
 * ~3,785 test files overlap, so selecting the overlap would re-run nearly the
 * PR tier; it was deleted for the every-tripwire run, itself replaced by the
 * full queue run above.)
 *
 * ── OUTPUTS (GITHUB_OUTPUT) ──────────────────────────────────────────────────
 *   gate          Release gate runs           false: negctl branch, docs-only
 *   image         Docker build + deploy tests false: a PR or queue entry
 *                                             touching no IMAGE_INPUTS path
 *   image_reason  image=false: why (the judge prints it beside the skip)
 *   suites        the Full suite shards run   false: draft, stack, negctl,
 *                                             docs-only, a same-tree queue
 *                                             entry
 *   scope         what the shards run: "full" | "selected" | "none"
 *   shards        the shard matrix, JSON (`[1,2,3,4]`; a planned tier: 1 to
 *                 SELECTION_MAX_SHARDS, QUEUE_MAX_SHARDS for a queue entry,
 *                 sized from the measured cost, scripts/test-ratchet-shards.mjs
 *                 planSelection)
 *   shard_count   the number of shards (the job name's "k/N")
 *   selected      a planned tier: how many test files run
 *   The selection itself (which files, in which shard, under which report id)
 *   is written to SELECTION_OUT (default coverage/selection.json); ci.yml
 *   uploads it, and the shards and the judge read that one file
 *   (test-ratchet.mjs --select=). A queue entry's adds `redAtBase`
 *   (header, "RED AT BASE").
 *   e2e           API e2e runs (the API surface changed, or everything runs)
 *   reuse         a queue entry re-runs nothing (same tree as its PR's
 *                 all-green run of the full tier)
 *   negctl        a negctl/* branch           true: run "Targeted tests" only
 *   negctl_tests  the test files a negctl runs (space-separated, repo-relative)
 *   hold          why a required check reports RED instead of being skipped:
 *                 "draft" | "negctl" | "stacked" | "" (see decide())
 *   draft_hold    hold == "draft" (kept for readers of the old output)
 *   dependents    "Dependent repos typecheck" (a required check) does its
 *                 work: shared types changed (or the job's own files), so
 *                 app-bases, browser and relay-app are checked out (at a
 *                 PR body's `Companion:` ref when named) and typechecked
 *                 against this head; false = its "Not affected" step
 *   cp_parity     the same job's control-plane-api half (scripts/ci/cp-parity.mjs)
 *                 looks at this pull request: it derives the backend files
 *                 control-plane-api's tests read and runs those tests when
 *                 the PR changed one. Only a pull request with code changes
 *                 (docs-only, negctl, a queue entry and a push: false)
 *   reason        one line for the job log
 *
 * Usage (ci.yml): node scripts/ci-changes.mjs
 *   env EVENT, HEAD_REF, BASE_REF, DRAFT ("true"/"false"), BASE_SHA, HEAD_SHA
 *   merge queue: QUEUE_HEAD_REF (merge_group.head_ref), QUEUE_BASE_SHA
 *   (merge_group.base_sha), QUEUE_HEAD_SHA (merge_group.head_sha), REPO,
 *   GITHUB_TOKEN, QUEUE_DELTA ("on": the delta mode, header)
 */

import { execFileSync } from "node:child_process";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  PINS_FILE_NAME,
  loadLayout,
  loadSiblingPins,
  siblingPins,
} from "./layout/layout.mjs";
import { stripComments } from "./strip-comments.mjs";
import {
  BASELINE,
  PACKAGE_JSON,
  baselineFiles,
  loadGraph,
  packageJsonInert,
  selectTier,
  suiteDirs,
} from "./ci/affected.mjs";
import {
  MAIN_SHARDS,
  loadShardPlan,
  ownerDir,
  planSelection,
} from "./test-ratchet-shards.mjs";
import { isTripwire } from "./tripwire-discovery.mjs";
import { failingFiles } from "./ci/culprit-finder.mjs";
import { finishedMainRuns } from "./ci/merge-bot.mjs";
import { CI_WORKFLOW } from "./ci/release-gate-wait.mjs";
import { queueVerdict as readQueueVerdict } from "./ci/queue-verdict.mjs";
import { deltaOn, deltaTier, mainDelta } from "./ci/queue-delta.mjs";
// THE test-file pattern (the import graph's): the selection, everyTest and
// the negctl tests agree on what a test file is.
import { TEST_FILE } from "./ci/import-graph.mjs";

// Paths no test, build or image reads. Narrow on purpose: tests read
// docs/decisions/*.md, skills/**/SKILL.md, CLAUDE.md and .claude/rules/*.md,
// so those are NOT here (a guard in ci-changes.tripwire.test.ts scans every
// test file for a path this list would skip).
const DOCS_ONLY = [
  /^docs\/(?!decisions\/|reference\/|architecture\/).*$/,
  /^(README|CONTRIBUTING|CODE_OF_CONDUCT|SECURITY|SECURITY-RELEASE-RUNBOOK)\.md$/,
  /^\.github\/ISSUE_TEMPLATE\//,
  /^\.github\/pull_request_template\.md$/,
];

// THE IMAGE RULE (founder, 2026-10-29, decision ffaafe15; finding 66c40812).
// The one place it is stated; ci.yml, docker-publish.yml and the Release
// gate judge point here.
//   - A pull request or a merge-queue entry runs "Release gate: Docker image"
//     and "Release gate: deploy tests" ONLY when it touches one of these
//     paths. An unknown path does NOT run them: the one exception to the
//     fail-safe above. Otherwise both jobs are skipped, and the judge accepts
//     that skip only when this decision said image=false (IMAGE_DUE).
//   - Every push (main, develop, release/**) runs both: decide() returns `all`.
//   - Every release runs both again on the commit it builds, before the
//     production approval (docker-publish.yml release-checks), and smoke-tests
//     the image it pushes. So a path this list misses is caught on main,
//     before any pod gets it.
// The list is pinned against what it is derived from
// (ci-changes.tripwire.test.ts): every COPY source, manifest and build config
// of deploy/Dockerfile; every repo path a deploy test reads ("$HERE/<path>"
// in deploy/__tests__/*.test.sh); the skill runner the image smoke runs; the
// files that define the image jobs.
const IMAGE_INPUTS = [
  /^deploy\//,
  /(^|\/)Dockerfile[^/]*$/,
  /(^|\/)\.dockerignore$/,
  /^docker\//,
  /^(package\.json|pnpm-lock\.yaml|pnpm-workspace\.yaml|turbo\.json|\.npmrc)$/,
  /^(apps|packages|marketplaces)\/[^/]+\/package\.json$/,
  /^packages\/database\//,
  /^packages\/api\/tsup\.provision\.config\.ts$/,
  /^packages\/api\/src\/services\/skills\//,
  /^kratos\//,
  /^skills\//,
  /^(synap|install\.sh)$/,
  /^scripts\/(skill-runner-sandbox-smoke|check-migrations-forward-only|release-min-from)\.mjs$/,
  /^scripts\/ci\/(image-smoke|deploy-tests)\.sh$/,
  /^\.github\/workflows\/(ci|docker-publish)\.yml$/,
  // Read by the deploy tests by path (kratos-recovery-config,
  // kratos-registration-gate, pod-version-reported, pod-admin-weight,
  // realtime-pod-admin-origin).
  /^apps\/api\/src\/(index\.ts|routers\/provision\.ts|webhooks\/kratos[^/]*\.ts)$/,
  /^apps\/pod-admin\/app\/(recovery|settings\/security)\/page\.tsx$/,
  /^apps\/pod-admin\/(app\/api\/health\/route\.ts|proxy\.ts)$/,
  /^packages\/realtime\/src\/realtime-origin\.ts$/,
];

// Paths the other repos link by source (app-bases, browser and relay-app read
// @synap-core/types, api-types and markdown-core from this checkout; #372 broke
// an app repo with backend CI green), plus the job's own files so a change to
// the job runs it. The person-doors check runs in the same job: a new mutation
// changes api-types, and a change to its list or its script runs it too.
const SHARED_FOR_DEPENDENTS = [
  /^packages\/(types|api-types|markdown-core)\//,
  /^scripts\/ci\/dependent-root\//,
  /^scripts\/ci\/dependents-typecheck\.mjs$/,
  /^scripts\/ci\/person-doors\.mjs$/,
  /^packages\/api\/src\/routers\/person-doors\.json$/,
  /^scripts\/layout\//,
  /^\.github\/actions\/monorepo-setup\//,
  /^\.github\/workflows\/ci\.yml$/,
];
export const touchesDependents = (files) =>
  files.some((f) => SHARED_FOR_DEPENDENTS.some((re) => re.test(f)));

// THE SIBLING PINS (plan b5820982 §2). sibling-pins.json fixes the commit CI
// lays each pinned sibling out at (scripts/layout/layout.mjs). Bumping a pin
// changes what every test reading that sibling reads, but no import or path
// edge leads there: those tests read `../<dir>`, never the pins file. So a
// change to it stands for a change to every code file that names a pinned
// sibling's directory in a string (comments stripped: siblingCheckout("<dir>"),
// join(ROOT, "<dir>"), "../../<dir>/src/…"); the import graph then reaches the
// tests of those files. Only the siblings whose pin MOVED count (`sides`, the
// pins file before and after): a control-plane-api bump does not run the
// app-bases readers. Without `sides`, or a side that does not parse, every
// pinned sibling (every layout repo when the file itself does not parse):
// over-select, never under-select. affected.mjs NARROWED keeps the file itself
// out of the full suite. scripts/ci/sibling-readers.tripwire.test.ts holds
// every backend-ci sibling that has a reader to a pin.
export function withSiblingPinReaders(
  files,
  {
    root,
    codeFiles,
    read = (f) => readFileSync(join(root, f), "utf8"),
    sides = null,
  }
) {
  if (!files.includes(PINS_FILE_NAME)) return files;
  const dirs = movedPins(sides?.(PINS_FILE_NAME), root);
  const readers = siblingReaderFiles(dirs, { codeFiles, read });
  return [...new Set([...files, ...readers.flatMap(([, fs]) => fs)])];
}

/**
 * The sibling directories a pins change moves: the ones whose ref differs
 * between `before` and `after` (added or removed included). Either side
 * missing or malformed: every sibling the checkout's pins file names, else
 * every layout repo.
 */
export function movedPins([before, after] = [null, null], root) {
  const parse = (text) => {
    try {
      return text === null || text === undefined
        ? null
        : siblingPins(JSON.parse(text));
    } catch {
      return null;
    }
  };
  const b = parse(before);
  const a = parse(after);
  if (b && a)
    return [...new Set([...b.keys(), ...a.keys()])].filter(
      (d) => b.get(d) !== a.get(d)
    );
  if (a && before === null) return [...a.keys()];
  try {
    return [...loadSiblingPins(join(root, PINS_FILE_NAME)).keys()];
  } catch {
    return Object.keys(loadLayout().repos);
  }
}

/**
 * Does `text` (comments already stripped) name sibling `dir` as a string or
 * a path segment: "<dir>", '<dir>/…', `…/<dir>/…`, "../<dir>"? The name must
 * end at a quote or a slash, so `synap-app-ids` is not `synap-app`.
 */
export function namesSibling(text, dir) {
  // layout.json directories are [\w-]: nothing to escape
  return new RegExp(`["'\`/]${dir}["'\`/]`).test(text);
}

/**
 * `[dir, files]` for each of `dirs`: the code files that name it. Every code
 * file is read once; only a file whose raw text holds the directory name is
 * stripped of its comments and matched (stripping cannot add a name, so a
 * file without it names nothing). Stripping every file was the cost: a
 * scan took 2-4 s on a CI runner, past 5 s under load (backend#1542).
 */
export function siblingReaderFiles(dirs, { codeFiles, read }) {
  const raws = new Map();
  const rawOf = (f) => {
    if (!raws.has(f)) {
      let t = null;
      if (/\.(ts|tsx|mts|cts|js|mjs|cjs)$/.test(f) && !f.endsWith(".d.ts"))
        try {
          t = read(f);
        } catch {
          t = null;
        }
      raws.set(f, t);
    }
    return raws.get(f);
  };
  const stripped = new Map();
  const strippedOf = (f) => {
    if (!stripped.has(f)) {
      let t = null;
      try {
        t = stripComments(rawOf(f), "ts");
      } catch {
        t = null;
      }
      stripped.set(f, t);
    }
    return stripped.get(f);
  };
  return dirs.map((d) => [
    d,
    codeFiles.filter((f) => {
      const raw = rawOf(f);
      if (raw === null || !raw.includes(d)) return false;
      const t = strippedOf(f);
      return t !== null && namesSibling(t, d);
    }),
  ]);
}

export const isDocsOnly = (path) => DOCS_ONLY.some((re) => re.test(path));

/** A path of the pod admin app (a merge-queue entry made only of these runs the selected tier). */
export const isPodAdminPath = (path) => path.startsWith("apps/pod-admin/");
export const isImageInput = (path) => IMAGE_INPUTS.some((re) => re.test(path));
/** Does this change need the image jobs? `files` null (unknown): yes. */
export const needsImage = (files) => !files || files.some(isImageInput);

/** The PR a merge-queue branch tests: `refs/heads/gh-readonly-queue/main/pr-402-<sha>` → 402. */
export function queuePrNumber(queueHeadRef) {
  const m = /gh-readonly-queue\/[^/]+\/pr-(\d+)-/.exec(queueHeadRef ?? "");
  return m ? Number(m[1]) : null;
}

/**
 * The checks that must have passed on the PR's own run for a queue entry to
 * take API e2e from it (#428; since 2026-12-02 the entry runs the Full suite
 * itself either way, header "THE MERGE QUEUE").
 */
export const QUEUE_TRUSTED_CHECKS = ["Full suite", "API e2e"];

/**
 * The most shards a queue entry's full suite uses (SELECTION_MAX_SHARDS, 8,
 * for a PR). Measured 2 Dec 2026: a PR's full tier in 8 shards gave its
 * verdict 22-25 min after Preflight (per-shard setup ~4 min, ~110 min of
 * test work); 12 shards bring it to ~17 min (inferred), so 6 entries built
 * at once merge ~19 an hour, above the busiest hour seen (11).
 */
export const QUEUE_MAX_SHARDS = 12;

/**
 * The check run that decides `name` on a commit: the newest one (highest id),
 * as GitHub reads a required check, or null. A commit run twice (a flake
 * re-run, the merge bot's draft/ready toggle for a victim of a red main)
 * keeps the first run's red beside the second's green, and `filter=latest`
 * returns both (one per check suite). Requiring every one to pass made each
 * such PR re-run its suites in the queue though GitHub counted it green
 * (29 Oct: #485, a failure at 00:15 and a success at 01:58 on one head).
 * Only runs created by GitHub Actions (`app.slug`) count: any other GitHub
 * App with checks:write could post a run under a required name, and a queue
 * entry would reuse its "verdict". Such a run is invisible (missing).
 */
function decidingRun(checkRuns, name) {
  const runs = checkRuns.filter(
    (r) => r?.name === name && r.app?.slug === "github-actions"
  );
  if (runs.length === 0) return null;
  return runs.reduce((a, b) => (Number(b.id) > Number(a.id) ? b : a));
}

/**
 * Did the PR's own run REALLY pass the suites? `checkRuns` = the latest check
 * runs of the PR's head commit ({ id, name, status, conclusion }). Only
 * `completed` + `success` counts: `skipped` and `neutral` count as green to
 * GitHub, and a draft run reports the suites red ("suites not run").
 */
export function suitesPassed(checkRuns) {
  if (!Array.isArray(checkRuns)) return false;
  return QUEUE_TRUSTED_CHECKS.every((name) => {
    const r = decidingRun(checkRuns, name);
    return r?.status === "completed" && r.conclusion === "success";
  });
}

/**
 * The checks a same-tree queue entry takes whole from the PR's own run: the
 * 5 required checks (scripts/apply-main-protection.sh REQUIRED_CHECKS; the
 * tripwire pins them equal).
 */
export const QUEUE_REUSE_CHECKS = [
  "Release gate",
  "Full suite",
  "API e2e",
  "Reference docs are current",
  "Dependent repos typecheck",
];

/** The "What changed" step that names the commit a run tested. */
export const TESTED_STEP = /^Tested commit ([0-9a-f]{40})$/;

/** The "What changed" step that names the tier a run's Full suite ran. */
export const TESTED_SCOPE_STEP = /^Tested scope (full|selected|none)$/;

/**
 * The tiers whose all-green run vouches for a same-tree queue entry: the
 * full suite ran on that tree, or (docs only) no test reads what changed.
 * A selection does not: the queue runs every test file (header, "SAME TREE").
 */
export const REUSABLE_SCOPES = ["full", "none"];

/** The workflow run id of a check run (`/actions/runs/<id>/` in details_url), or null. */
export function runIdOf(checkRun) {
  const id = /\/actions\/runs\/(\d+)\//.exec(checkRun?.details_url ?? "")?.[1];
  return id ? Number(id) : null;
}

/**
 * The workflow run id on which EVERY required check concluded `success`, or
 * null. `checkRuns` = the latest check runs of the PR's head for those names
 * ({ id, name, status, conclusion, details_url }); each name is decided by
 * its newest run (decidingRun). All of them must come from ONE
 * run (its id read from details_url, `/actions/runs/<id>/`): that run tested
 * one commit, the one its "What changed" step names.
 */
export function reusableRun(checkRuns) {
  if (!Array.isArray(checkRuns)) return null;
  const ids = new Set();
  for (const name of QUEUE_REUSE_CHECKS) {
    const r = decidingRun(checkRuns, name);
    if (!r) return null;
    if (r.status !== "completed" || r.conclusion !== "success") return null;
    const id = runIdOf(r);
    if (!id) return null;
    ids.add(id);
  }
  return ids.size === 1 ? [...ids][0] : null;
}

/**
 * The decision for one run. Pure: `files` is the changed path list, or null
 * when it could not be read (then everything runs).
 * `siblingTests(path)` lists test files beside a changed source file.
 * `tier(files, { queue })` is scripts/ci/affected.mjs selectTier over this
 * checkout's graph, planned (withPlan; `queue: true` = queueFull, planned in
 * up to QUEUE_MAX_SHARDS; `near: true` = the near tier, a pull request into
 * QUEUED_BASES), or null when the graph could not be read (then the full suite
 * runs).
 * `queue` is a merge-queue entry's evidence ({ pr, headSha, suitesPassed,
 * reuse: { runId, testedCommit, testedScope, testedTree, queueTree } |
 * null }), or null. In the delta mode only (scripts/ci/queue-delta.mjs) it
 * also has `delta` (mainDelta's answer) and `deltaTier` (`tier`, with the
 * proven base as its "before" side); without `delta` nothing changes.
 */
// Bases a pull request may land on through the ruleset. Any other base is a
// stack: nothing checks it before it reaches main as one big PR (#372).
const LANDING_BASES = ["main", "develop"];

/**
 * The bases whose ruleset lands a PR through the merge queue, where every test
 * file runs on the combined tree. Only a PR into one of them runs the near
 * tier (affected.mjs, "THE NEAR TIER"); any other base, or an unknown one,
 * runs everything the change reaches. `[]` turns the near tier off.
 */
export const QUEUED_BASES = ["main"];

export function decide({
  event,
  headRef,
  baseRef,
  draft,
  files,
  siblingTests,
  tier = null,
  queue = null,
  queueVerdict = null,
}) {
  const all = {
    gate: true,
    image: true,
    suites: true,
    scope: "full",
    selection: null,
    e2e: true,
    why: [],
    negctl: false,
    negctlTests: [],
    draftHold: false,
    hold: "",
    dependents: false,
    cpParity: false,
    imageWhy: "",
  };
  const nothing = {
    ...all,
    gate: false,
    image: false,
    suites: false,
    scope: "none",
    e2e: false,
  };
  const reuse = queue?.reuse;
  if (
    event === "merge_group" &&
    reuse?.runId &&
    typeof reuse.testedTree === "string" &&
    /^[0-9a-f]{40}$/.test(reuse.testedTree) &&
    reuse.testedTree === reuse.queueTree &&
    REUSABLE_SCOPES.includes(reuse.testedScope)
  )
    return {
      ...nothing,
      reuse: true,
      reason: `merge queue: tree ${reuse.testedTree.slice(0, 9)} is the tree #${queue.pr}'s run ${reuse.runId} tested (commit ${String(reuse.testedCommit).slice(0, 9)}, ${reuse.testedScope === "full" ? "the full suite" : "no suite: docs only"}), where all ${QUEUE_REUSE_CHECKS.length} required checks passed; nothing re-runs`,
    };
  // A push (main, develop, release/**) runs the full mode on MAIN_SHARDS
  // shards (shardMatrix), unless a push to main takes the Full
  // suite from the merge queue's green run of the same commit
  // (scripts/ci/queue-verdict.mjs; `queueVerdict` = { runId } or { why }):
  // then no shard runs and the judge names that run. Every other check runs.
  if (event !== "pull_request" && event !== "merge_group") {
    const taken = event === "push" ? (queueVerdict?.runId ?? null) : null;
    return {
      ...all,
      ...(taken ? { suites: false, scope: "none", queueVerdict: taken } : {}),
      reason: taken
        ? `push: the Full suite is the merge queue's (run ${taken}: all ${QUEUE_REUSE_CHECKS.length} required checks green on this exact commit); every other check runs (tier 2: main)`
        : `${event}: every check runs (tier 2: main)${queueVerdict?.why ? `; Full suite: ${queueVerdict.why}` : ""}`,
    };
  }
  if (!files)
    return {
      ...all,
      dependents: event === "pull_request",
      cpParity: event === "pull_request",
      reason: "changed files unknown: every check runs",
    };

  const docsOnly = files.length > 0 && files.every(isDocsOnly);
  // The image jobs: IMAGE_INPUTS.
  const image = needsImage(files);
  const imageWhy = image
    ? ""
    : "no IMAGE_INPUTS path changed (scripts/ci-changes.mjs): Docker image and deploy tests not affected; every push to main and every release run them";
  // The tier: what the change can break (scripts/ci/affected.mjs). No graph
  // (it failed to load) is the full suite, never a guess.
  const pick = () => {
    if (docsOnly) return { scope: "none", tests: [], e2e: false, why: [] };
    // Docs-only paths read by no test (DOCS_ONLY) never widen the tier.
    const near = event === "pull_request" && QUEUED_BASES.includes(baseRef);
    const t = tier
      ? tier(
          files.filter((f) => !isDocsOnly(f)),
          { near }
        )
      : null;
    return (
      t ?? {
        scope: "full",
        tests: [],
        e2e: true,
        why: ["full suite: the dependency graph could not be read"],
      }
    );
  };
  const tierFields = (t) => ({
    suites: t.scope !== "none",
    scope: t.scope,
    selection: t.selection ?? null,
    e2e: t.e2e,
    why: t.why,
  });

  // THE MERGE QUEUE (header; founder 2026-12-02, option A; one exception,
  // 2026-12-21, decision D3 of the UI loop): every entry runs the Release gate
  // and the FULL suite on the combined tree, planned by cost in up to
  // QUEUE_MAX_SHARDS shards (`tier(files, { queue: true })`); a COMMITTED_PLAN
  // change keeps the committed 8-shard plan. A tier function that answers
  // anything but the full tier (or no graph) runs the committed 8-shard full
  // suite: never a selection. API e2e is taken from the PR's own run only when
  // its Full suite and API e2e both passed (`suitesPassed`); it passes through
  // its "Not affected" step, which names this reason. Docs only runs no suite
  // (the whole diff from the base, entries ahead included).
  // THE EXCEPTION: an entry whose whole diff from the base (entries ahead
  // included) is under apps/pod-admin/ runs the PR's selected tier (pod admin's
  // tests, every tripwire, anything the import graph reaches), not the full
  // suite, and no API e2e: pod admin is a leaf app that no package imports.
  // The Release gate (its build and the pod-admin render smoke) still runs.
  // A tier that answers anything but "selected" keeps the full suite. A push to
  // main never takes the Full suite from such an entry (queue-verdict.mjs).
  if (event === "merge_group") {
    const taken = queue?.suitesPassed === true;
    const podAdminOnly =
      !docsOnly && files.length > 0 && files.every(isPodAdminPath);
    const narrowed = podAdminOnly ? (tier?.(files) ?? null) : null;
    const narrow = narrowed?.scope === "selected";
    const planned =
      docsOnly || narrow
        ? null
        : (tier?.(
            files.filter((f) => !isDocsOnly(f)),
            { queue: true }
          ) ?? null);
    // THE DELTA MODE (header): a selection, or why the full suite still runs.
    const byDelta =
      queue?.delta && !docsOnly && !narrow
        ? deltaTier({
            files: files.filter((f) => !isDocsOnly(f)),
            delta: {
              ...queue.delta,
              files: queue.delta.files?.filter((f) => !isDocsOnly(f)),
            },
            tier: queue.deltaTier,
            full: planned,
          })
        : null;
    const fullTier = docsOnly
      ? pick()
      : narrow
        ? {
            ...narrowed,
            e2e: false,
            why: [
              ...(narrowed.why ?? []),
              `queue entry narrowed: the whole diff is under apps/pod-admin/ (${files.length} file(s)), so the selected tier runs, not the full suite`,
            ],
          }
        : planned?.scope === "full"
          ? planned
          : {
              scope: "full",
              tests: [],
              e2e: true,
              why: [
                planned
                  ? `full suite: the tier answered "${planned.scope}" for a queue entry, so the committed plan runs`
                  : "full suite: the dependency graph could not be read",
              ],
            };
    const t =
      byDelta?.tier ??
      (byDelta
        ? {
            ...fullTier,
            why: [
              ...(fullTier.why ?? []),
              `queue delta: not narrowed, ${byDelta.why}`,
            ],
          }
        : fullTier);
    const e2e = t.scope !== "none" && !narrow && !taken;
    const suite =
      t.scope === "none"
        ? "no test suite (docs only)"
        : narrow || byDelta?.tier
          ? `the selected tier (${t.selection ? `${t.selection.tests.length} test file(s) in ${t.selection.shards} shard(s)` : "no selection"})${t.why?.length ? ` [${t.why.join("; ")}]` : ""}`
          : `the full suite (${t.selection ? `${t.selection.tests.length} test file(s) in ${t.selection.shards} shard(s)` : "the committed 8-shard plan"})${t.why?.length ? ` [${t.why.join("; ")}]` : ""}`;
    return {
      ...all,
      image,
      imageWhy,
      ...tierFields(t),
      e2e,
      reason: [
        `merge queue${queue?.pr ? ` (#${queue.pr})` : ""}: the Release gate, and ${suite} on the combined tree it will land`,
        t.scope === "none"
          ? ""
          : narrow
            ? "API e2e does not run: no file outside apps/pod-admin/ changed"
            : taken
              ? `API e2e taken from #${queue.pr}'s own run, where its Full suite and API e2e passed on ${String(queue.headSha).slice(0, 9)}`
              : "API e2e runs: the PR's own Full suite and API e2e did not both pass",
        imageWhy,
      ]
        .filter(Boolean)
        .join("; "),
    };
  }

  if (headRef?.startsWith("negctl/")) {
    const tests = targetedTests(files, siblingTests);
    // A negctl branch never merges. Its skipped Release gate, suites and
    // Reference docs would read as PASSED required checks (a job skipped by its
    // `if:` reports success), so a negctl PR to main could merge on green
    // skips: only its title said "NEVER MERGE". Every required check holds red
    // instead; "Targeted tests" still runs its files.
    return {
      ...nothing,
      negctl: true,
      negctlTests: tests,
      hold: "negctl",
      reason: `negctl branch: only its ${tests.length} test file(s) run; every required check reports red (a negctl branch never merges)`,
    };
  }

  if (docsOnly)
    return {
      ...nothing,
      reason: `docs only (${files.length} file(s)): no check needs to run`,
    };

  // A base other than main/develop is a stack. It gets the Release gate (a
  // typecheck and build, so a stack is not entirely unchecked), and the suites
  // hold red: they run when the PR is retargeted to main. Docs-only returned
  // above. A stacked draft holds as "stacked".
  const stacked = !!baseRef && !LANDING_BASES.includes(baseRef);
  const hold = stacked ? "stacked" : draft ? "draft" : "";
  const t = hold ? null : pick();
  return {
    ...all,
    image,
    imageWhy,
    ...(t
      ? tierFields(t)
      : { suites: false, scope: "none", e2e: false, why: [] }),
    // A draft skips the suites, and GitHub counts a job skipped by its `if:`
    // as a PASSED required check. backend#382 and #394 (28 Oct) merged the
    // moment they were marked ready, on the draft run's skipped "Full suite"
    // and "API e2e", before the ready run reported. So on a draft those two
    // jobs still run, under other names (ci.yml): the required checks are not
    // reported, and block, until a ready run reports them. Until 26 Dec they
    // failed under their own names, and that red outlived "mark ready".
    // Docs-only and negctl return above: their skip does not change when the
    // PR is marked ready.
    draftHold: hold === "draft",
    hold,
    dependents: touchesDependents(files),
    // Which files control-plane-api's tests read is derived in the job, from
    // the control-plane-api checkout it tests: here, only "a PR with code".
    cpParity: event === "pull_request",
    reason: [
      stacked
        ? `base is ${baseRef}, not main: Release gate only; Full suite and API e2e report red (suites not run) until the PR targets main`
        : draft
          ? "draft: Release gate only; Full suite and API e2e are not reported (suites not run) until it is marked ready"
          : `the Release gate, and ${tierText(t)}`,
      imageWhy,
    ]
      .filter(Boolean)
      .join("; "),
  };
}

/**
 * The test files a change runs on their own ("Targeted tests"): each changed
 * test file, and the test files beside each changed source file
 * (`siblingTests(path)`). ONE selection: a negctl branch (decide() above) and
 * a draft PR labelled `run-tests` (.github/workflows/draft-tests.yml,
 * scripts/ci/draft-tests.mjs) both read it, so the two lists cannot drift.
 * Pure; sorted, no duplicates.
 */
export function targetedTests(files, siblingTests) {
  const tests = new Set(files.filter((f) => TEST_FILE.test(f)));
  for (const f of files)
    if (!TEST_FILE.test(f)) for (const t of siblingTests(f)) tests.add(t);
  return [...tests].filter((t) => !NODE_TEST_FILE.test(t)).sort();
}

/**
 * Test files written for `node --test`, not vitest: the pod agent's
 * (deploy/pod-agent/*.test.js, plain CommonJS, node:assert). vitest finds no
 * suite in them and reports the file red, so a PR that touched pull.js or
 * trust.js went red in Targeted tests for a runner mismatch. They run where
 * they belong: scripts/ci/deploy-tests.sh (`node --test deploy/pod-agent/*.test.js`),
 * in the Release gate's deploy tests, whenever deploy/ changes.
 */
export const NODE_TEST_FILE = /^deploy\/pod-agent\/[^/]+\.test\.js$/;

/** One line for a tier: what the Full suite and API e2e run, and why. */
export function tierText(t) {
  const suite =
    t.scope === "full"
      ? "the full suite"
      : t.scope === "none"
        ? "no test suite"
        : `${t.tests.length} selected test file(s), every tripwire included${t.selection ? `, in ${t.selection.shards} shard(s)` : ""}`;
  return `${suite}${t.why?.length ? ` [${t.why.join("; ")}]` : ""}; API e2e ${t.e2e ? "runs" : "not affected (no API surface path changed)"}`;
}

/**
 * The run's step summary: what each required check does in this run, and
 * why. The judges whose suite does not run pass by pointing at it.
 */
export function summary(d, files) {
  const rows = [
    [
      "Release gate",
      d.hold === "negctl"
        ? "red (negctl never merges)"
        : d.reuse
          ? "reused"
          : d.gate
            ? "runs"
            : "not affected",
    ],
    [
      "Full suite",
      d.hold === "draft"
        ? "not reported (draft: suites not run)"
        : d.hold
          ? `red (${d.hold}: suites not run)`
          : d.reuse
            ? "reused"
            : d.queueVerdict
              ? `taken from merge-queue run ${d.queueVerdict} (same commit, all green)`
              : d.scope === "full"
                ? `runs: everything${d.selection ? ` (${d.selection.tests.length} test files in ${d.selection.shards} cost-sized shard(s))` : ` (${shardMatrix(d).length} shards)`}`
                : d.scope === "selected"
                  ? `runs: ${d.selection?.tests.length ?? "?"} selected test file(s) (every tripwire included) in ${d.selection?.shards ?? "?"} shard(s)`
                  : "not affected",
    ],
    [
      "API e2e",
      d.hold === "draft"
        ? "not reported (draft: suites not run)"
        : d.hold
          ? `red (${d.hold}: suites not run)`
          : d.reuse
            ? "reused"
            : d.e2e
              ? "runs"
              : "not affected",
    ],
    [
      "Docker image + deploy tests",
      d.gate && d.image
        ? "runs"
        : d.gate
          ? "skipped: not affected (IMAGE_INPUTS)"
          : "not run (the Release gate does not run)",
    ],
  ];
  return [
    "### What this run checks (scripts/ci-changes.mjs)",
    "",
    "| check | this run |",
    "|---|---|",
    ...rows.map(([c, v]) => `| ${c} | ${String(v).replace(/\|/g, "\\|")} |`),
    "",
    `Why: ${d.reason}.`,
    ...(d.why?.length ? ["", ...d.why.map((w) => `- ${w}`)] : []),
    ...(d.selection
      ? [
          "",
          `Shards: ${d.selection.shards}, predicted test seconds per shard ${d.selection.predictedSeconds.join(" / ")} (budget ${d.selection.budgetSeconds} s; scripts/test-ratchet-shards.mjs planSelection).`,
          ...(d.selection.dropped.length
            ? [
                "",
                `${d.selection.dropped.length} selected file(s) run nowhere, on main either (no \`vitest run\` suite in their package): ${d.selection.dropped.slice(0, 10).join(", ")}`,
              ]
            : []),
          "",
          "<details><summary>The selected test files that are not tripwires</summary>",
          "",
          ...d.selection.tests
            .filter((f) => !isTripwire(f))
            .map((f) => `- \`${f}\``),
          "",
          "</details>",
        ]
      : []),
    ...(files
      ? ["", `${files.length} changed file(s).`]
      : ["", "Changed files unknown."]),
    "",
  ].join("\n");
}

/**
 * The paths a change touched, or null when git cannot say. `--no-renames`: a
 * rename lists its OLD path too, so the tests that still read the old path are
 * selected (a rename detected by git would hide it).
 */
export function changedFiles(base, head, cwd = undefined) {
  if (!base || !head) return null;
  try {
    return execFileSync(
      "git",
      ["diff", "--name-only", "--no-renames", `${base}...${head}`],
      { encoding: "utf8", cwd }
    )
      .split("\n")
      .filter(Boolean);
  } catch {
    return null;
  }
}

/**
 * The changed package.json files whose diff touches only fields that decide
 * nothing about collection (affected.mjs INERT_PACKAGE_KEYS). `read(path)`
 * returns [before, after] texts (null for a side that does not exist).
 */
export function collectionInert(files, read) {
  return files.filter((f) => {
    if (!PACKAGE_JSON.test(f)) return false;
    const [before, after] = read(f);
    return packageJsonInert(before, after);
  });
}

/**
 * The paths a change ADDS (`base...head`, renames as delete + add), or [] when
 * git cannot say. The judge is red when vitest collects one of them nowhere.
 */
export function addedFiles(base, head, cwd = undefined) {
  if (!base || !head) return [];
  try {
    return execFileSync(
      "git",
      [
        "diff",
        "--name-only",
        "--no-renames",
        "--diff-filter=A",
        `${base}...${head}`,
      ],
      { encoding: "utf8", cwd, stdio: ["ignore", "pipe", "ignore"] }
    )
      .split("\n")
      .filter(Boolean);
  } catch {
    return [];
  }
}

/** A file at a commit, or null (absent, or git cannot say). */
function showAt(ref, path, cwd) {
  try {
    return execFileSync("git", ["show", `${ref}:${path}`], {
      encoding: "utf8",
      cwd,
      stdio: ["ignore", "pipe", "ignore"],
    });
  } catch {
    return null;
  }
}

/**
 * [before, after] of a path over `base...head` (the merge base, as
 * changedFiles diffs), or [null, null] when the merge base cannot be read.
 */
export function sidesOf(base, head, cwd = undefined) {
  let mb = null;
  try {
    if (base && head)
      mb = execFileSync("git", ["merge-base", base, head], {
        encoding: "utf8",
        cwd,
        stdio: ["ignore", "pipe", "ignore"],
      }).trim();
  } catch {
    mb = null;
  }
  return (path) =>
    mb ? [showAt(mb, path, cwd), showAt(head, path, cwd)] : [null, null];
}

// `src/x/foo.ts` → `src/x/foo.test.ts`, `src/x/foo.*.test.ts` that exist
// (paths relative to the working directory: the repository root).
export function siblingTests(path) {
  // A migration's readers cannot be found by import or sibling name: the
  // migrations-04xx tests exec `BASELINE.slice(marker)` of the .sql they
  // read(name) by file name (backend#2180: 5 of them red on main's full
  // suite, none selected). So the tests that NAME the .sql in their text.
  if (/^packages\/database\/migrations\/[^/]+\.sql$/.test(path)) {
    const src = "packages/database/src";
    const walk = (d) =>
      readdirSync(d, { withFileTypes: true }).flatMap((e) =>
        e.isDirectory() ? walk(join(d, e.name)) : [join(d, e.name)]
      );
    return existsSync(src)
      ? walk(src).filter(
          (f) =>
            TEST_FILE.test(f) &&
            readFileSync(f, "utf8").includes(basename(path))
        )
      : [];
  }
  const dir = dirname(path);
  const stem = basename(path).replace(/\.(ts|tsx|mts|mjs|js)$/, "");
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((n) => n.startsWith(`${stem}.`) && TEST_FILE.test(n))
    .map((n) => join(dir, n));
}

// A GET on this repository's REST API, or null without REPO and a token.
function githubGet() {
  const repo = process.env.REPO;
  const token = process.env.GITHUB_TOKEN;
  if (!repo || !token) return null;
  // `raw`: the body as text (a job log; GitHub redirects to its storage).
  return async (path, { raw = false } = {}) => {
    const res = await fetch(`https://api.github.com/repos/${repo}${path}`, {
      headers: {
        authorization: `Bearer ${token}`,
        accept: "application/vnd.github+json",
      },
    });
    if (!res.ok) throw new Error(`${path}: HTTP ${res.status}`);
    return raw ? res.text() : res.json();
  };
}

// The queue entry's PR and its own check runs, or null (then everything runs).
async function queueEvidence({ delta = false } = {}) {
  const pr = queuePrNumber(process.env.QUEUE_HEAD_REF);
  const get = githubGet();
  if (!pr || !get) return null;
  try {
    const headSha = (await get(`/pulls/${pr}`)).head.sha;
    const checkRuns = [];
    for (const name of QUEUE_REUSE_CHECKS) {
      const q = `?check_name=${encodeURIComponent(name)}&filter=latest&per_page=100`;
      checkRuns.push(
        ...(await get(`/commits/${headSha}/check-runs${q}`)).check_runs
      );
    }
    return {
      pr,
      headSha,
      suitesPassed: suitesPassed(checkRuns),
      reuse: await reuseEvidence(get, checkRuns),
      ...(delta
        ? {
            delta: mainDelta({
              proven: await provenEvidence(get, checkRuns),
              headSha,
              queueSha: process.env.QUEUE_HEAD_SHA,
            }),
          }
        : {}),
    };
  } catch (err) {
    console.log(
      `merge queue: could not read #${pr}'s own checks (${err.message}); no reuse`
    );
    return null;
  }
}

// The PR run to reuse and the two trees to compare, or null (a failed read
// is no reuse, never a guess).
async function reuseEvidence(get, checkRuns) {
  const runId = reusableRun(checkRuns);
  const queueSha = process.env.QUEUE_HEAD_SHA;
  if (!runId || !queueSha) return null;
  try {
    const { testedCommit, testedScope } = await testedOf(get, runId);
    if (!testedCommit) {
      console.log(
        `merge queue: run ${runId} names no tested commit (it predates the "Tested commit" step); no reuse`
      );
      return null;
    }
    if (!REUSABLE_SCOPES.includes(testedScope)) {
      console.log(
        `merge queue: run ${runId} ran ${testedScope ? `the ${testedScope} tier` : 'a tier it does not name (it predates the "Tested scope" step)'}, not the full suite; no reuse`
      );
      return null;
    }
    const testedTree = (await get(`/git/commits/${testedCommit}`)).tree.sha;
    const queueTree = (await get(`/git/commits/${queueSha}`)).tree.sha;
    return { runId, testedCommit, testedScope, testedTree, queueTree };
  } catch (err) {
    console.log(
      `merge queue: could not compare trees (${err.message}); no reuse`
    );
    return null;
  }
}

// The PR's all-green run and the parents of the commit it tested, for the
// delta mode (scripts/ci/queue-delta.mjs), or null (a failed read: the full
// suite). The parents come from the API: the test merge of an older PR run is
// on no branch, so this checkout does not have it.
async function provenEvidence(get, checkRuns) {
  const runId = reusableRun(checkRuns);
  if (!runId) return null;
  try {
    const { testedCommit, testedScope } = await testedOf(get, runId);
    if (!testedCommit) return null;
    const { parents } = await get(`/git/commits/${testedCommit}`);
    return { runId, testedScope, testedParents: parents.map((p) => p.sha) };
  } catch (err) {
    console.log(
      `merge queue: the PR's proven run could not be read (${err.message}); no delta`
    );
    return null;
  }
}

// The commit a workflow run tested and the tier its Full suite ran (its
// "Tested commit <sha>" and "Tested scope <scope>" steps), each null when
// the run does not name it.
async function testedOf(get, runId) {
  const jobs = (await get(`/actions/runs/${runId}/jobs?per_page=100`)).jobs;
  const steps = jobs.find((j) => j.name === "What changed")?.steps ?? [];
  const first = (re) =>
    steps.map((st) => re.exec(st.name)?.[1]).find(Boolean) ?? null;
  return {
    testedCommit: first(TESTED_STEP),
    testedScope: first(TESTED_SCOPE_STEP),
  };
}

/**
 * The test files a Full suite judge's log names as new failures (the
 * ratchet's `[new-failure]` list: failed twice where retried), through
 * culprit-finder.mjs failingFiles, the one parser of that log. Pure.
 */
export function newFailuresInLog(log) {
  return failingFiles(log)
    .filter((f) => f.kind === "test")
    .map((f) => f.file);
}

/**
 * RED AT BASE (header): main's latest finished push run of CI and the test
 * files its Full suite named as new failures ([] when it is green), or null
 * when unreadable (then nothing is tolerated). `get` is githubGet().
 */
export async function redAtBase(get) {
  if (!get) return null;
  try {
    const runs = (
      await get(
        `/actions/workflows/${CI_WORKFLOW}/runs?branch=main&event=push&per_page=30`
      )
    ).workflow_runs;
    const run = finishedMainRuns(runs)[0];
    if (!run) return null;
    if (run.conclusion === "success") return { run, files: [] };
    const judge = (
      await get(`/actions/runs/${run.id}/jobs?filter=latest&per_page=100`)
    ).jobs.find((j) => j.name === "Full suite");
    if (judge?.conclusion !== "failure") return { run, files: [] };
    const log = await get(`/actions/jobs/${judge.id}/logs`, { raw: true });
    return { run, files: newFailuresInLog(log) };
  } catch (err) {
    console.log(
      `merge queue: main's latest run could not be read (${err.message}); no red at base is tolerated`
    );
    return null;
  }
}

// The files the known-red baseline names at a commit ([] when unreadable).
function baselineAt(sha) {
  if (!sha) return [];
  try {
    return baselineFiles(
      execFileSync("git", ["show", `${sha}:${BASELINE}`], { encoding: "utf8" })
    );
  } catch {
    return [];
  }
}

// The tier function over this checkout's graph, or null when the graph cannot
// be read (decide() then runs the full suite on the committed plan). A selection
// comes with its shard plan (scripts/test-ratchet-shards.mjs planSelection).
// So does a PR's FULL tier (lead decision, 29 Oct): every test file, planned
// by cost in up to 8 shards, judged with the full mode's floors (`full`).
// A merge-queue entry (`{ queue: true }`) plans the FULL tier the same way
// in up to QUEUE_MAX_SHARDS (queueFull). Pushes never reach this function:
// they run the full mode on the committed MAIN_SHARDS plan (shardMatrix).
// This checkout's graph, read once ({ root, g, everyTest }); throws when it
// cannot be read.
let graphMemo = null;
function checkoutGraph() {
  if (!graphMemo) {
    const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
    const g = loadGraph(root, isTripwire);
    graphMemo = {
      root,
      g,
      everyTest: g.imports.files.filter((f) => TEST_FILE.test(f)),
    };
  }
  return graphMemo;
}

function tierOfCheckout(baseSha, headSha) {
  try {
    const { root, g, everyTest } = checkoutGraph();
    const suites = suiteDirs(root);
    const countByDir = {};
    for (const f of g.imports.files)
      if (TEST_FILE.test(f))
        countByDir[ownerDir(f)] = (countByDir[ownerDir(f)] ?? 0) + 1;
    const plan = loadShardPlan();
    const baseBaseline = baselineAt(baseSha);
    const sides = sidesOf(baseSha, headSha);
    const added = addedFiles(baseSha, headSha).filter((f) => TEST_FILE.test(f));
    return (files, { queue = false, near = false } = {}) => {
      const t = selectTier(
        withSiblingPinReaders(files, {
          root,
          codeFiles: g.imports.files,
          sides,
        }),
        g,
        {
          baseBaseline,
          collectionInert: collectionInert(files, sides),
          near,
        }
      );
      return withPlan(queue ? queueFull(t) : t, {
        everyTest,
        suiteDirs: suites,
        plan,
        countByDir,
        added,
        ...(queue ? { maxShards: QUEUE_MAX_SHARDS } : {}),
      });
    };
  } catch (err) {
    console.log(`dependency graph unreadable (${err.message}): full suite`);
    return null;
  }
}

/**
 * A merge-queue entry's tier (header, "THE MERGE QUEUE"): the full suite,
 * whatever the change selected. A tier that is already full keeps its own
 * why and `committedPlan` (a COMMITTED_PLAN change runs the committed
 * 8-shard plan). Pure.
 */
export function queueFull(t) {
  if (t.scope === "full") return t;
  return {
    scope: "full",
    tests: [],
    e2e: t.e2e,
    committedPlan: false,
    why: [
      "full suite: a merge-queue entry runs every test file on the combined tree (option A, 2026-12-02)",
    ],
  };
}

/**
 * A PR tier with its shard plan: a selection plans its files; the full tier
 * plans `everyTest` (marked `full`: the judge adds the 2,000-file floor),
 * unless it is a COMMITTED_PLAN change. `ctx` = { everyTest, suiteDirs, plan,
 * countByDir, added (the test files the PR adds), maxShards (a queue entry:
 * QUEUE_MAX_SHARDS; else planSelection's SELECTION_MAX_SHARDS), budgetSeconds
 * (a test's explicit per-shard budget; CI never sets it: planSelection's
 * SELECTION_BUDGET_SECONDS) }.
 */
export function withPlan(t, ctx) {
  if (t.scope !== "selected" && t.scope !== "full") return t;
  // A full tier a cost-sized plan cannot vouch for (affected.mjs
  // COMMITTED_PLAN: the runner, the selector, ci.yml, what vitest collects)
  // gets no plan: the shards run the committed 8-shard plan in the full mode,
  // with its floors.
  if (t.scope === "full" && t.committedPlan) return t;
  const full = t.scope === "full";
  return {
    ...t,
    selection: planSelection({
      tests: full ? ctx.everyTest : t.tests,
      suiteDirs: ctx.suiteDirs,
      isTripwire,
      plan: ctx.plan,
      countByDir: ctx.countByDir,
      full,
      added: ctx.added ?? [],
      ...(ctx.maxShards ? { maxShards: ctx.maxShards } : {}),
      ...(ctx.budgetSeconds ? { budgetSeconds: ctx.budgetSeconds } : {}),
    }),
  };
}

/**
 * The shard matrix of a decision: a selection's own count (a PR's selected or
 * full tier, a queue entry's full tier); else the full mode's MAIN_SHARDS on
 * the committed plan, scripts/ci/shard-plan-8.json (a push, a COMMITTED_PLAN
 * change, no graph).
 */
export function shardMatrix(d) {
  const n = d.selection ? d.selection.shards : MAIN_SHARDS;
  return Array.from({ length: n }, (_, i) => i + 1);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const event = process.env.EVENT;
  const queue =
    event === "merge_group"
      ? await queueEvidence({ delta: deltaOn(process.env.QUEUE_DELTA) })
      : null;
  // Its "before" side is the proven base, so a package.json, a sibling pin or
  // a baseline line the main delta changed is compared with what the PR's run
  // saw, not with the commit the entry lands on.
  if (queue?.delta?.files)
    queue.deltaTier = tierOfCheckout(
      queue.delta.provenBase,
      process.env.QUEUE_HEAD_SHA
    );
  // A push to main may take the queue's Full suite (scripts/ci/queue-verdict.mjs);
  // ci.yml's QUEUE_VERDICT is the kill switch ("off": every push runs it).
  const queueVerdict =
    event === "push" &&
    process.env.GITHUB_REF === "refs/heads/main" &&
    process.env.QUEUE_VERDICT === "on"
      ? await readQueueVerdict(githubGet(), {
          sha: process.env.GITHUB_SHA,
          runId: process.env.GITHUB_RUN_ID,
          required: QUEUE_REUSE_CHECKS,
          workflow: CI_WORKFLOW,
        })
      : null;
  if (queueVerdict)
    console.log(
      queueVerdict.runId
        ? `queue verdict: the Full suite is merge-queue run ${queueVerdict.runId} (${queueVerdict.url})`
        : `queue verdict not taken: ${queueVerdict.why}`
    );
  const files =
    event === "merge_group"
      ? changedFiles(process.env.QUEUE_BASE_SHA, process.env.QUEUE_HEAD_SHA)
      : changedFiles(process.env.BASE_SHA, process.env.HEAD_SHA);
  const d = decide({
    event,
    headRef: process.env.HEAD_REF,
    baseRef: process.env.BASE_REF,
    draft: process.env.DRAFT === "true",
    files,
    siblingTests,
    tier: tierOfCheckout(
      event === "merge_group"
        ? process.env.QUEUE_BASE_SHA
        : process.env.BASE_SHA,
      event === "merge_group"
        ? process.env.QUEUE_HEAD_SHA
        : process.env.HEAD_SHA
    ),
    queue,
    queueVerdict,
  });
  // A selection reaches the shards and the judge as one file (ci.yml uploads
  // it); without it they fail, they never run something else.
  if (d.selection) {
    if (event === "merge_group") {
      const base = await redAtBase(githubGet());
      d.selection.redAtBase = base?.files ?? [];
      console.log(
        base
          ? `red at base: main's run ${base.run.id} (${String(base.run.head_sha).slice(0, 9)}, ${base.run.conclusion}) names ${base.files.length} new failure(s)${base.files.length ? `: ${base.files.join(", ")}` : ""}`
          : "red at base: main's latest finished run unread; nothing is tolerated"
      );
    }
    const outFile = resolve(
      process.env.SELECTION_OUT ?? "coverage/selection.json"
    );
    mkdirSync(dirname(outFile), { recursive: true });
    writeFileSync(outFile, `${JSON.stringify(d.selection, null, 1)}\n`);
  }
  const out = [
    `gate=${d.gate}`,
    `image=${d.image}`,
    `image_reason=${d.imageWhy}`,
    `suites=${d.suites}`,
    `scope=${d.scope}`,
    `shards=${JSON.stringify(shardMatrix(d))}`,
    `shard_count=${shardMatrix(d).length}`,
    `selected=${d.selection?.tests.length ?? ""}`,
    `select=${!!d.selection}`,
    `e2e=${d.e2e}`,
    `negctl=${d.negctl}`,
    `negctl_tests=${d.negctlTests.join(" ")}`,
    `draft_hold=${d.draftHold}`,
    `hold=${d.hold}`,
    `dependents=${d.dependents}`,
    `cp_parity=${d.cpParity}`,
    `reuse=${d.reuse === true}`,
    `queue_verdict=${d.queueVerdict ?? ""}`,
    `reason=${d.reason}`,
  ];
  console.log(out.join("\n"));
  if (process.env.GITHUB_OUTPUT)
    appendFileSync(process.env.GITHUB_OUTPUT, `${out.join("\n")}\n`);
  if (process.env.GITHUB_STEP_SUMMARY)
    appendFileSync(
      process.env.GITHUB_STEP_SUMMARY,
      d.reuse
        ? `### Merge queue: verdict reused\n\n${d.reason}.\n\nReused run: https://github.com/${process.env.REPO}/actions/runs/${queue?.reuse?.runId}\n`
        : summary(d, files)
    );
}
