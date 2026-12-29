/**
 * queue-verdict.mjs: may a push run of main take its Full suite from the
 * merge queue's run of the same commit?
 *
 * ── THE RULE (founder, 2026-12-18; reverses "a queue verdict never stands in
 * for the post-merge run", release-gate-wait.mjs since 2026-10-29) ──────────
 * Since 2026-12-02 a merge-queue entry runs the WHOLE Full suite on the tree
 * it lands (ci-changes.mjs "THE MERGE QUEUE"), and main fast-forwards to that
 * exact commit (ruleset merge method MERGE): the push run's head_sha IS the
 * queue run's head_sha. Measured 2026-12-17 over 30 days: 868 of 870 push
 * runs matched a green merge_group run on head_sha (the other 2 were
 * admin-bypass pushes); since 2 Dec, of 279 finished push runs, 0 were
 * green where the queue was red and 7 red where it was green, none a
 * regression (3 infrastructure, 2 a timeout under load, 2 a sibling checkout).
 * Meanwhile the re-run held every release ~50 min and, on 2026-12-17, a shard
 * timeout kept main red 2 h and the merge bot blocked every non-fix merge.
 *
 * So a push run of main takes the Full suite from the queue run when ALL hold
 * (ci-changes.mjs, "What changed"); any doubt runs it in full, as before:
 *   - a completed merge_group run of CI on the SAME sha concluded success, and
 *     each of the 5 required checks (QUEUE_REUSE_CHECKS, the ruleset's) is
 *     `completed` + `success` on it (queueRunProblem);
 *   - THE SAFETY NET (safetyNet): main's last push run that ran the Full suite
 *     itself ended `success`, and fewer than FULL_EVERY push runs since took
 *     the queue's. A red full run keeps main on full runs until one is green
 *     (main's red stays visible to the merge bot, red-main and redAtBase as
 *     today); every FULL_EVERY+1-th run re-measures main whole, so drift the
 *     queue cannot see (siblings, load, the runner) still surfaces, and the
 *     shard plan (shard-plan.mjs) keeps its source of full-run reports.
 *   - that queue run's own Full suite was the FULL tier (or docs only): an
 *     entry that touched only apps/pod-admin/ ran the selected tier
 *     (ci-changes.mjs "THE EXCEPTION"), and its push runs everything;
 *   - only `refs/heads/main`, with the kill switch on (ci.yml QUEUE_VERDICT);
 *     an admin or direct push has no queue run; a failed read is "no".
 * Everything else the push run runs as today: the Release gate, API e2e (a
 * queue entry may take it from its PR's run), Reference docs, Dependent repos.
 * The taken run is named in a "What changed" step (`Queue verdict <id>`), so
 * release-gate-wait.mjs re-checks it before a pod gets the commit.
 *
 * Self-contained (node: built-ins only), like the scripts that import it.
 */

/** The "What changed" step that names the queue run a push run's Full suite was taken from. */
export const QUEUE_VERDICT_STEP = /^Queue verdict (\d+)$/;

/** The tier a run's Full suite ran ("What changed" › `Tested scope <scope>`), as ci-changes.mjs TESTED_SCOPE_STEP. */
export const TESTED_SCOPE_STEP = /^Tested scope (full|selected|none)$/;

/** Tiers whose queue run stands in for a push's Full suite: the whole suite, or docs only. A pod-admin-only entry runs "selected" and never does. */
export const VOUCHING_SCOPES = ["full", "none"];

/** The tier a queue run's Full suite ran (its jobs, from the jobs API), or null when it names none. Pure. */
export function testedScopeOf(jobs) {
  const steps =
    (jobs ?? []).find((j) => j?.name === "What changed")?.steps ?? [];
  for (const st of steps) {
    const m = TESTED_SCOPE_STEP.exec(st?.name ?? "");
    if (m) return m[1];
  }
  return null;
}

/** At most this many push runs in a row take the queue's Full suite; the next runs it. */
export const FULL_EVERY = 10;

const short = (sha) => String(sha ?? "").slice(0, 9);

/** The queue run id a push run's Full suite was taken from (its jobs, from the jobs API), or null. Pure. */
export function takenFrom(jobs) {
  const steps =
    (jobs ?? []).find((j) => j?.name === "What changed")?.steps ?? [];
  for (const st of steps) {
    const m = QUEUE_VERDICT_STEP.exec(st?.name ?? "");
    if (m) return Number(m[1]);
  }
  return null;
}

/**
 * Null when `run` is a completed, green merge-queue run of `sha` whose
 * `required` checks are each `completed` + `success` (the newest check run of
 * each name, as GitHub reads a required check); else why not. `run` = a
 * workflow run plus `checks` (its check suite's check runs). Pure.
 */
export function queueRunProblem(run, sha, required) {
  if (!run) return "no merge-queue run";
  const id = run.id ?? "?";
  if (run.event !== "merge_group")
    return `run ${id} is a ${run.event} run, not a merge-queue run`;
  if (!sha || run.head_sha !== sha)
    return `run ${id} tested ${short(run.head_sha)}, not ${short(sha)}`;
  if (run.status !== "completed" || run.conclusion !== "success")
    return `run ${id} ended ${run.conclusion ?? run.status}`;
  const bad = [];
  for (const name of required) {
    const c = (run.checks ?? [])
      // Only GitHub Actions' own runs count: another app could post one.
      .filter((x) => x?.name === name && x.app?.slug === "github-actions")
      .reduce((a, b) => (!a || Number(b.id) > Number(a.id) ? b : a), null);
    if (!c) bad.push(`${name}: missing`);
    else if (c.status !== "completed" || c.conclusion !== "success")
      bad.push(`${name}: ${c.conclusion ?? c.status}`);
  }
  return bad.length ? `run ${id}: ${bad.join(", ")}` : null;
}

/**
 * THE SAFETY NET. `history` = main's earlier push runs whose "What changed"
 * ran, newest first: { id, conclusion, taken } (`taken`: the queue run id or
 * null). Null when this run may take the queue verdict; else why it runs the
 * Full suite itself. Pure.
 */
export function safetyNet(history, every = FULL_EVERY) {
  let taken = 0;
  for (const r of history ?? []) {
    if (r.taken) {
      taken += 1;
      if (taken >= every)
        return `the last ${every} push runs took the queue's Full suite: this one runs it (one in ${every + 1})`;
      continue;
    }
    return r.conclusion === "success"
      ? null
      : `main's last push run that ran the Full suite (${r.id}) ended ${r.conclusion}: main runs it until a full run is green`;
  }
  return `no push run among main's last ${taken} ran the Full suite: this one runs it`;
}

/**
 * The reader ("What changed" on a push to main). `get` = ci-changes.mjs
 * githubGet() (paths under /repos/<repo>), or null. Returns { runId, url }
 * when the push run may take the queue verdict, else { why }. Never throws:
 * a failed read is { why }, and the Full suite runs.
 */
export async function queueVerdict(
  get,
  { sha, runId, required, workflow = "ci.yml", every = FULL_EVERY }
) {
  if (!get) return { why: "no GitHub token: the Full suite runs" };
  try {
    const queueRuns =
      (
        await get(
          `/actions/workflows/${workflow}/runs?head_sha=${sha}&event=merge_group&status=completed&per_page=20`
        )
      ).workflow_runs ?? [];
    const green = queueRuns
      .filter((r) => r.head_sha === sha && r.conclusion === "success")
      .sort((a, b) => Number(b.id) - Number(a.id))[0];
    if (!green)
      return {
        why: `no green merge-queue run of ${short(sha)} (an admin or direct push, or the queue run was not green): the Full suite runs`,
      };
    const checks =
      (
        await get(
          `/check-suites/${green.check_suite_id}/check-runs?filter=latest&per_page=100`
        )
      ).check_runs ?? [];
    const problem = queueRunProblem({ ...green, checks }, sha, required);
    if (problem) return { why: `${problem}: the Full suite runs` };
    // A queue entry made only of apps/pod-admin/ files runs the selected tier
    // (ci-changes.mjs "THE EXCEPTION"): its green says nothing about the rest
    // of the suite, so a push to main runs the Full suite itself.
    const scope = testedScopeOf(
      (await get(`/actions/runs/${green.id}/jobs?filter=latest&per_page=100`))
        .jobs
    );
    if (!VOUCHING_SCOPES.includes(scope))
      return {
        why: `queue run ${green.id} ran ${scope ? `the ${scope} tier` : "a tier it does not name"}, not the full suite: the Full suite runs`,
      };

    const earlier = (
      (
        await get(
          `/actions/workflows/${workflow}/runs?branch=main&event=push&per_page=30`
        )
      ).workflow_runs ?? []
    )
      .filter((r) => Number(r.id) !== Number(runId) && r.status === "completed")
      .sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at));
    const history = [];
    for (const r of earlier) {
      const jobs =
        (await get(`/actions/runs/${r.id}/jobs?filter=latest&per_page=100`))
          .jobs ?? [];
      // A run superseded before it started (no "What changed" that finished)
      // measured nothing: it neither took nor ran the Full suite.
      const wc = jobs.find((j) => j.name === "What changed");
      if (wc?.conclusion !== "success") continue;
      const taken = takenFrom(jobs);
      history.push({ id: r.id, conclusion: r.conclusion, taken });
      if (!taken || history.length >= every) break;
    }
    const net = safetyNet(history, every);
    if (net) return { why: net };
    return { runId: Number(green.id), url: green.html_url ?? "" };
  } catch (err) {
    return {
      why: `GitHub read failed (${err instanceof Error ? err.message : String(err)}): the Full suite runs`,
    };
  }
}
