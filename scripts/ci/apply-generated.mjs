#!/usr/bin/env node
/**
 * apply-generated.mjs: the guards of the generated-files bot (founder,
 * 18 Dec 2026, option A of pod document d84b6550 "Plan: developer
 * foundations", section 1).
 * ===================================================================
 *
 * ── WHY ──────────────────────────────────────────────────────────────────────
 * "API types out of date" was 22 % of the primary PR reds (F10, 29 Oct), and
 * the reference docs and the MCP manifest drift the same way. CI already hands
 * the regenerated files back as artifacts (generated-api-types,
 * reference-docs, mcp-generated) and scripts/ci/apply-ci-artifacts.sh applies
 * them in ONE commit; until now a person ran it by hand on every drifting PR.
 * .github/workflows/apply-generated.yml now runs that same script for a red
 * PR run, as the Synap Merge Bot app (a push by an app token starts a new CI
 * run; a push by GITHUB_TOKEN would not).
 *
 * ── THE GUARDS (pure, pinned by apply-generated.tripwire.test.ts) ────────────
 * decide (before anything is downloaded):
 *   - only a `pull_request` CI run that concluded `failure`: every artifact
 *     but mcp-generated is uploaded on a red only, and a red PR is never in
 *     the merge queue (the merge bot enqueues green PRs only), so a push can
 *     never take a queued PR out of the queue;
 *   - never a fork (the head repository is not this one; the app token is
 *     never used for a fork's branch), never `main`, never a `negctl/*`
 *     branch (it never merges), never a merge-queue branch;
 *   - exactly one open PR, based on main, whose head is still the sha CI
 *     judged (the script checks it again, and the push itself is a
 *     compare-and-swap on that sha: --force-with-lease=<branch>:<sha>);
 *   - loop guard: never when the judged head is the bot's own commit (its
 *     `Applied-by: apply-generated` trailer), and at most MAX_BOT_COMMITS such
 *     commits per PR, after which a person looks. Not by actor: the merge
 *     bot's update-branch runs CI as the same app, and the merge of main it
 *     makes can need the files regenerated;
 *   - at least one known artifact, not expired.
 * stagedRefusals (after the copy, before the commit; the script pipes
 * `git diff --cached --raw -z` into `check-staged`):
 *   - only ALLOWED paths: the API types, docs/reference/<file>.{json,md} and
 *     the MCP manifest. NEVER the token-budget baseline: budget growth is
 *     fixed at its cause, never baked in by a bot (founder);
 *   - only an added or modified regular file (mode 100644): no symlink, no
 *     submodule, no executable, no deletion;
 *   - at most MAX_FILE_BYTES each.
 * The artifact is data produced by a PR's own code: nothing from it is ever
 * run, only copied, and only onto the allowlisted paths.
 *
 * Usage:
 *   node scripts/ci/apply-generated.mjs decide        (the workflow; reads
 *        GITHUB_EVENT_PATH, GITHUB_REPOSITORY, GH_TOKEN; writes
 *        apply/pr/sha/run_id/reason to GITHUB_OUTPUT)
 *   git diff --cached --raw -z --no-renames | node scripts/ci/apply-generated.mjs check-staged
 */
import { execFileSync } from "node:child_process";
import { appendFileSync, lstatSync, readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

/** The artifacts ci.yml hands back on a red (names as uploaded). */
export const ARTIFACTS = [
  "generated-api-types",
  "reference-docs",
  "mcp-generated",
];

/**
 * The generated reference docs. Exported as data so the tripwire test builds
 * its fixtures from it: a test that spelled the path out would read a
 * SUITE_NEUTRAL path (ci-changes.tripwire.test.ts refuses that).
 */
export const REFERENCE_DIR = "docs/reference";

/** The only paths a bot commit may touch. */
export const ALLOWED = [
  /^packages\/api-types\/src\/generated\.d\.ts$/,
  new RegExp(`^${REFERENCE_DIR}/[A-Za-z0-9][A-Za-z0-9._-]*\\.(?:json|md)$`),
  /^packages\/api\/src\/routers\/mcp\/tools\/mcp-tools\.manifest\.json$/,
];

/** Never applied by the bot, whatever the artifact holds (founder). */
export const NEVER = [
  /^packages\/api\/src\/routers\/mcp\/tools\/token-budget\.baseline\.json$/,
];

export const MAX_FILE_BYTES = 16 * 1024 * 1024;
export const MAX_BOT_COMMITS = 2;

/** The trailer the script writes in bot mode; the loop guard reads it. */
export const TRAILER = "Applied-by: apply-generated";
export const isBotCommit = (message) =>
  /^Applied-by: apply-generated\b/m.test(String(message ?? ""));

export const isAllowedPath = (p) =>
  !NEVER.some((re) => re.test(p)) && ALLOWED.some((re) => re.test(p));

/**
 * Whether the bot applies the artifacts of one CI run. Pure.
 *   run       = the workflow_run payload (the CI run that completed)
 *   repo      = "owner/name" of this repository
 *   pr        = REST pulls/<n> of the run's PR, or null
 *   messages  = the PR's commit messages (REST pulls/<n>/commits)
 *   artifacts = REST actions/runs/<id>/artifacts `.artifacts`
 * Returns { apply, reasons, artifacts, pr, sha, runId }.
 */
export function decide({ run, repo, pr, messages = [], artifacts = [] }) {
  const reasons = [];
  const branch = String(run?.head_branch ?? "");
  if (run?.event !== "pull_request")
    reasons.push(`event ${run?.event}, not pull_request`);
  if (run?.conclusion !== "failure")
    reasons.push(
      `conclusion ${run?.conclusion}, not failure (a green PR may be queued)`
    );
  if (run?.head_repository?.full_name !== repo) reasons.push("from a fork");
  if (branch === "" || branch === "main")
    reasons.push(`branch ${branch || "?"}`);
  if (/^negctl\//.test(branch)) reasons.push("negctl branch");
  if (/^gh-readonly-queue\//.test(branch)) reasons.push("merge-queue branch");
  const prs = run?.pull_requests ?? [];
  if (prs.length !== 1) reasons.push(`${prs.length} PRs for the run, not 1`);
  if (isBotCommit(run?.head_commit?.message))
    reasons.push("the judged head is the bot's own commit (loop guard)");
  if (!pr) reasons.push("PR not read");
  else {
    if (pr.number !== prs[0]?.number) reasons.push("PR number mismatch");
    if (pr.state !== "open") reasons.push(`PR ${pr.state}`);
    if (pr.base?.ref !== "main") reasons.push(`base ${pr.base?.ref}, not main`);
    if (pr.head?.repo?.full_name !== repo) reasons.push("PR head from a fork");
    if (pr.head?.ref !== branch) reasons.push("PR branch mismatch");
    if (pr.head?.sha !== run?.head_sha)
      reasons.push("head moved since CI judged it");
  }
  const applied = messages.filter(isBotCommit).length;
  if (applied >= MAX_BOT_COMMITS)
    reasons.push(
      `${applied} bot commits on the PR already (max ${MAX_BOT_COMMITS}): a person looks`
    );
  const names = [
    ...new Set(
      artifacts
        .filter((a) => !a?.expired && ARTIFACTS.includes(a?.name))
        .map((a) => a.name)
    ),
  ].sort();
  if (names.length === 0) reasons.push("no generated artifact handed back");
  const sha = String(run?.head_sha ?? "");
  if (!/^[0-9a-f]{40}$/.test(sha)) reasons.push("no head sha");
  return {
    apply: reasons.length === 0,
    reasons,
    artifacts: names,
    pr: prs[0]?.number ?? null,
    sha,
    runId: run?.id ?? null,
  };
}

/**
 * `git diff --cached --raw -z --no-renames` → [{ dstMode, status, path }].
 * Each entry is ":<srcMode> <dstMode> <srcSha> <dstSha> <status>\0<path>\0".
 */
export function parseRaw(text) {
  const parts = String(text ?? "").split("\0");
  const out = [];
  for (let i = 0; i + 1 < parts.length; i += 2) {
    const head = parts[i].replace(/^\n/, "");
    if (!head) break;
    const [, dstMode = "", , , status = ""] = head.slice(1).split(" ");
    out.push({ dstMode, status, path: parts[i + 1] });
  }
  return out;
}

/** Why the staged change must not be committed ([] = it may). Pure. */
export function stagedRefusals(entries, sizeOf) {
  const r = [];
  if (entries.length === 0) r.push("nothing staged");
  for (const e of entries) {
    if (NEVER.some((re) => re.test(e.path)))
      r.push(`${e.path}: never applied (budget growth is fixed at its cause)`);
    else if (!isAllowedPath(e.path)) r.push(`${e.path}: not an allowed path`);
    if (e.status !== "A" && e.status !== "M")
      r.push(`${e.path}: status ${e.status}, only A or M`);
    if (e.dstMode !== "100644")
      r.push(`${e.path}: mode ${e.dstMode}, only a regular file (100644)`);
    else {
      const size = sizeOf(e.path);
      if (size == null) r.push(`${e.path}: not a regular file on disk`);
      else if (size > MAX_FILE_BYTES)
        r.push(`${e.path}: ${size} bytes, over ${MAX_FILE_BYTES}`);
    }
  }
  return r;
}

// ── IO ──────────────────────────────────────────────────────────────────────

const ghJson = (args) =>
  JSON.parse(
    execFileSync("gh", ["api", ...args], {
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
    })
  );

function output(pairs) {
  const file = process.env.GITHUB_OUTPUT;
  const lines = Object.entries(pairs).map(([k, v]) => {
    const s = String(v ?? "");
    // Only plain values: a newline would let a value write another output.
    if (/[\r\n]/.test(s)) throw new Error(`output ${k} holds a newline`);
    return `${k}=${s}`;
  });
  if (file) appendFileSync(file, lines.join("\n") + "\n");
  else console.log(lines.join("\n"));
}

function mainDecide() {
  const event = JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, "utf8"));
  const run = event.workflow_run;
  const repo = process.env.GITHUB_REPOSITORY;
  const number =
    run?.pull_requests?.length === 1 ? run.pull_requests[0].number : null;
  let pr = null;
  let messages = [];
  let artifacts = [];
  if (Number.isInteger(number)) {
    pr = ghJson([`repos/${repo}/pulls/${number}`]);
    messages = ghJson([
      "--paginate",
      "--slurp",
      `repos/${repo}/pulls/${number}/commits?per_page=100`,
    ])
      .flat()
      .map((c) => c?.commit?.message ?? "");
  }
  if (Number.isInteger(run?.id))
    artifacts =
      ghJson([`repos/${repo}/actions/runs/${run.id}/artifacts?per_page=100`])
        .artifacts ?? [];
  const d = decide({ run, repo, pr, messages, artifacts });
  const reason = d.apply
    ? `apply ${d.artifacts.join(", ")} from run ${d.runId} to #${d.pr} at ${d.sha.slice(0, 10)}`
    : d.reasons.join("; ");
  console.log(`${d.apply ? "APPLY" : "SKIP"}: ${reason}`);
  output({
    apply: d.apply,
    pr: d.apply ? d.pr : "",
    sha: d.apply ? d.sha : "",
    run_id: d.apply ? d.runId : "",
    reason,
  });
}

function mainCheckStaged() {
  const entries = parseRaw(readFileSync(0, "utf8"));
  const sizeOf = (p) => {
    try {
      const s = lstatSync(p);
      return s.isFile() ? s.size : null;
    } catch {
      return null;
    }
  };
  const r = stagedRefusals(entries, sizeOf);
  if (r.length) {
    console.error(`apply-generated: refusing the commit:\n  ${r.join("\n  ")}`);
    process.exit(1);
  }
  console.log(`apply-generated: ${entries.length} allowed file(s) staged`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const cmd = process.argv[2];
  if (cmd === "decide") mainDecide();
  else if (cmd === "check-staged") mainCheckStaged();
  else {
    console.error("usage: apply-generated.mjs decide | check-staged");
    process.exit(2);
  }
}
