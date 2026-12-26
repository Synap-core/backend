/**
 * queue-delta.mjs: may a merge-queue entry run a SELECTION instead of the
 * whole Full suite, because its pull request already proved nearly this tree?
 *
 * ── THE RULE (off unless the repo variable QUEUE_DELTA is "on") ─────────────
 * The pull request's own run was all green on a test merge: main at commit M0
 * (the PROVEN BASE) plus the PR. The queue entry lands the same PR head on a
 * later main, or on the entries ahead of it. What the PR's run could not see
 * is the MAIN DELTA: the files that differ between M0 and the commit the entry
 * lands on (entries ahead included). With the mode on, the entry runs the
 * tests that the PR's changes OR the main delta can affect, and every tripwire
 * (affected.mjs selectTier over the union, on the combined tree), instead of
 * every test file.
 *
 * ── WHY THE FULL SUITE IS THERE, AND WHAT KEEPS THAT REASON COVERED ─────────
 * #1466 and #1460, each green alone, broke main together on a normal test
 * (30 Nov; ci-changes.mjs "THE MERGE QUEUE"). The queue then re-ran only the
 * tripwires. Here the union holds both sides of such a pair: a test that
 * reaches either change through the import graph runs on the combined tree.
 * What is left is a test the graph links to NEITHER change. For it:
 *   - the FULL suite still runs in the queue (fullReason, and any tier that
 *     selectTier answers "full") when the delta touches a shared root, is
 *     large, or selects most of the suite's cost;
 *   - the run names its tier (`Tested scope selected`), so queue-verdict.mjs
 *     never lets the push to main take its Full suite from it: main runs the
 *     whole suite itself, and a pod still updates only to such a commit.
 * The cost of that second point is real: shard minutes saved in the queue are
 * partly spent again by main's push runs (one at a time, newest waiting only).
 *
 * ── FAIL-SAFE ────────────────────────────────────────────────────────────────
 * Anything unreadable or unexpected is today's full suite, with the reason in
 * the run's summary. Off, nothing here is read: no API call, no git call.
 * RED AT BASE is unchanged: the selection is a queue entry's, so ci-changes.mjs
 * adds `redAtBase` to it and the judge tolerates those files as before.
 *
 * Self-contained (node: built-ins only), like the scripts that import it.
 */
import { execFileSync } from "node:child_process";
import {
  BASELINE,
  PACKAGE_TIER_FULL,
  ROOT_FULL,
  TEST_FILE,
} from "./affected.mjs";

/** Only the exact value "on" turns the mode on (unset, "off", a typo: off). */
export const deltaOn = (value) => value === "on";

/** A main delta of more files than this runs the full suite. */
export const DELTA_MAX_FILES = 300;

/**
 * A selection that costs at least this share of the full suite's predicted
 * test seconds runs the full suite: little is saved, and only a full tier
 * lets the push to main take the queue's verdict.
 */
export const DELTA_MAX_SHARE = 0.7;

/** The tiers of a PR's all-green run that prove its tree (docs only: no). */
export const PROVEN_SCOPES = ["selected", "full"];

/**
 * Delta paths that every test rests on, besides ROOT_FULL (lockfile, root and
 * vitest configs, ci.yml, the runner, the selector, migrations; a package.json
 * counts here even when its diff is inert): the packages nearly every test
 * imports, the CI scripts and workflows, the sibling pins, the known-red list.
 */
const DELTA_SHARED = [
  /^scripts\/([^/]+|ci\/[^/]+)\.(mjs|sh|json)$/,
  /^\.github\/workflows\//,
  /^sibling-pins\.json$/,
];
export const isSharedRoot = (path) =>
  ROOT_FULL.some((re) => re.test(path)) ||
  DELTA_SHARED.some((re) => re.test(path)) ||
  path === BASELINE ||
  (!TEST_FILE.test(path) &&
    PACKAGE_TIER_FULL.some((dir) => path.startsWith(`${dir}/`)));

/** Why a main delta runs the full suite, or null. Pure. */
export function fullReason(deltaFiles) {
  const shared = deltaFiles.filter(isSharedRoot);
  if (shared.length)
    return `the main delta touches ${shared.length} shared root(s): ${shared.slice(0, 5).join(", ")}${shared.length > 5 ? ", ..." : ""}`;
  if (deltaFiles.length > DELTA_MAX_FILES)
    return `the main delta is ${deltaFiles.length} files (more than ${DELTA_MAX_FILES})`;
  return null;
}

const gitText = (cwd) => (args) =>
  execFileSync("git", args, {
    encoding: "utf8",
    cwd,
    maxBuffer: 64 * 1024 * 1024,
    stdio: ["ignore", "pipe", "ignore"],
  }).trim();

const short = (sha) => String(sha ?? "").slice(0, 9);

/**
 * The main delta of a queue entry: { runId, provenBase, landsOn, files } or
 * { why } (then the full suite runs). `proven` = the PR's all-green run
 * ({ runId, testedScope, testedParents: the parents of the commit it tested }
 * or null); `headSha` = the PR's head, `queueSha` = the entry's merge commit.
 * Both commits must be a merge of the SAME PR head: first parent the main side,
 * second parent the PR. Never throws.
 */
export function mainDelta({ proven, headSha, queueSha, cwd = undefined }) {
  if (!proven) return { why: "no single all-green run of the PR to build on" };
  if (!PROVEN_SCOPES.includes(proven.testedScope))
    return {
      why: `the PR's run ${proven.runId} names tier "${proven.testedScope ?? "none named"}"`,
    };
  const [provenBase, provenHead, ...more] = proven.testedParents ?? [];
  if (!headSha || !provenBase || provenHead !== headSha || more.length)
    return {
      why: `the PR's run ${proven.runId} did not test a merge of ${short(headSha)}`,
    };
  const git = gitText(cwd);
  try {
    const [, landsOn, landed, ...rest] = git([
      "rev-list",
      "--parents",
      "-n",
      "1",
      queueSha,
    ]).split(" ");
    if (!landsOn || landed !== headSha || rest.length)
      return {
        why: `the queue commit ${short(queueSha)} is not a merge of ${short(headSha)}`,
      };
    // Exits 1 when it is not an ancestor: caught below.
    git(["merge-base", "--is-ancestor", provenBase, landsOn]);
    // --no-renames, as changedFiles: a rename lists its old path too.
    const files = git([
      "diff",
      "--name-only",
      "--no-renames",
      provenBase,
      landsOn,
    ])
      .split("\n")
      .filter(Boolean);
    return { runId: proven.runId, provenBase, landsOn, files };
  } catch {
    return {
      why: `git cannot compare the proven base ${short(provenBase)} with what ${short(queueSha)} lands on`,
    };
  }
}

const seconds = (selection) =>
  (selection?.predictedSeconds ?? []).reduce((a, b) => a + b, 0);

/**
 * The tier of a queue entry in this mode: { tier } (a planned selection) or
 * { why } (today's full suite runs). `files` = the entry's own diff, `delta`
 * from mainDelta, `tier(files)` = the PR tier over the combined checkout with
 * the proven base as its "before" side, `full` = the full tier the entry would
 * run otherwise. Pure.
 */
export function deltaTier({ files, delta, tier, full }) {
  if (delta.why) return { why: delta.why };
  const reason = fullReason(delta.files);
  if (reason) return { why: reason };
  const t = tier?.([...new Set([...files, ...delta.files])]) ?? null;
  if (t?.scope !== "selected" || !t.selection)
    return {
      why: t
        ? "the PR's changes or the main delta need the full suite"
        : "the dependency graph could not be read",
    };
  const cost = seconds(t.selection);
  const fullCost = seconds(full?.selection);
  if (!fullCost) return { why: "the full suite has no cost plan to compare" };
  if (cost >= DELTA_MAX_SHARE * fullCost)
    return {
      why: `the selection costs ${Math.round((100 * cost) / fullCost)}% of the full suite`,
    };
  return {
    tier: {
      ...t,
      why: [
        `queue delta: PR run ${delta.runId} was all green on main at ${short(delta.provenBase)}; this entry lands on ${short(delta.landsOn)}, ${delta.files.length} file(s) later, so the tests the PR or that delta can affect run (${Math.round((100 * cost) / fullCost)}% of the full suite's predicted cost)`,
        ...t.why,
      ],
    },
  };
}
