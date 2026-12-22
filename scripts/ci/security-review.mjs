#!/usr/bin/env node
/**
 * security-review.mjs — has THIS commit passed the security review a stable
 * release needs? (founder, 2026-12-22)
 *
 *   security-review.mjs check <sha>
 *       exit 0 passed · 1 failed or never reviewed · 2 GitHub could not be read
 *   security-review.mjs post <sha> --state passed|failed --report <url> --note "<one line>"
 *       records the verdict as the commit status STATUS_CONTEXT
 *
 * The review is the pod playbook "Review security before a release" (Builder
 * space). It reads the security practices from the pod at each run, runs
 * scripts/security/scan.mjs, attacks what changed, and posts its verdict here.
 *
 * Who reads the verdict:
 *   release.mjs `stable`   tags the newest fast release that PASSED, so a fast
 *                          release published after the review never blocks it;
 *   docker-publish.yml     release-checks on a v* tag: an unreviewed tag (made by
 *                          hand) builds nothing. Fast releases do not need it.
 *
 * The verdict is for the exact commit: a later commit is a new review. The
 * newest status wins, so a failed re-review takes back an earlier pass.
 *
 * HOTFIX: the founder may release without a review by posting the verdict
 * himself, with the reason in --note; it stays on the commit for good.
 */
import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";

export const STATUS_CONTEXT = "security/release-review";
const REPO = process.env.GITHUB_REPOSITORY || "Synap-core/backend";
const SHA = /^[0-9a-f]{40}$/;
/** GitHub refuses a longer status description. */
const MAX_NOTE = 140;

/** The verdict in a commit's statuses: the newest one of our context decides. */
export function reviewVerdict(statuses) {
  const newest = (statuses ?? [])
    .filter((s) => s.context === STATUS_CONTEXT)
    .sort((a, b) => b.id - a.id)[0];
  if (!newest) return { verdict: "missing" };
  return {
    // Only `success` passes: pending and error are not a review.
    verdict: newest.state === "success" ? "passed" : "failed",
    note: newest.description ?? "",
    report: newest.target_url ?? null,
  };
}

/** The verdict on `sha`. Throws when GitHub cannot be read: never "missing". */
export function readReview(repo, sha) {
  if (!SHA.test(sha)) throw new Error(`not a full commit sha: ${sha}`);
  const out = execFileSync(
    "gh",
    ["api", `repos/${repo}/commits/${sha}/statuses?per_page=100`],
    { encoding: "utf8", maxBuffer: 16 * 1024 * 1024 }
  );
  return reviewVerdict(JSON.parse(out));
}

/** The status body for a verdict, or an error naming what is missing. */
export function statusBody({ state, report, note }) {
  if (state !== "passed" && state !== "failed")
    throw new Error("--state must be passed or failed");
  if (!/^https:\/\//.test(report ?? ""))
    throw new Error("--report must be the https link of the review's report");
  if (!note?.trim()) throw new Error("--note must say the verdict in one line");
  return {
    context: STATUS_CONTEXT,
    state: state === "passed" ? "success" : "failure",
    target_url: report,
    description: note.trim().slice(0, MAX_NOTE),
  };
}

function flag(argv, name) {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : undefined;
}

function main([cmd, sha, ...argv]) {
  if (cmd === "check") {
    const r = readReview(REPO, sha ?? "");
    if (r.verdict === "passed") {
      console.log(`Security review passed: ${r.note} ${r.report ?? ""}`);
      return 0;
    }
    console.log(
      r.verdict === "missing"
        ? `::error::${sha} has no security review. Run the pod playbook "Review security before a release" on it, then re-run this job.`
        : `::error::The security review of ${sha} failed: ${r.note} ${r.report ?? ""}`
    );
    return 1;
  }
  if (cmd === "post") {
    if (!SHA.test(sha ?? "")) throw new Error(`not a full commit sha: ${sha}`);
    const body = statusBody({
      state: flag(argv, "--state"),
      report: flag(argv, "--report"),
      note: flag(argv, "--note"),
    });
    execFileSync(
      "gh",
      ["api", "-X", "POST", `repos/${REPO}/statuses/${sha}`, "--input", "-"],
      { input: JSON.stringify(body), stdio: ["pipe", "ignore", "inherit"] }
    );
    console.log(`Posted ${body.state} on ${sha}: ${body.description}`);
    return 0;
  }
  console.error(
    'security-review.mjs check <sha>\nsecurity-review.mjs post <sha> --state passed|failed --report <url> --note "<one line>"'
  );
  return 2;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (err) {
    console.error(`security-review: ${err.message}`);
    process.exitCode = 2;
  }
}
