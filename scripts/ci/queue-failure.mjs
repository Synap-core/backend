/**
 * queue-failure.mjs: why did the merge queue take a PR out? The merge bot's
 * reader (merge-bot.mjs, section J): infrastructure, a real failure, or
 * unknown.
 *
 * ── WHY ──────────────────────────────────────────────────────────────────────
 * GitHub says `failed_checks` for a type error and for a Docker Hub outage
 * alike. Measured 31 Dec 2026 over the 207 failed queue runs since 28 Oct:
 * 27 failed jobs died in "Initialize containers" (`Docker pull failed`), and
 * others on a git fetch, an npm download or an artifact upload. Counted like a
 * real failure, two of those took a good PR out until someone pushed.
 *
 * ── THE RULE: classify first, and only what is certain ──────────────────────
 *   infra    EVERY failed root job is the machine's: the runner was lost, a
 *            setup step that runs none of the PR's code failed (SETUP_STEPS:
 *            containers, checkouts, artifacts), or an install or image step
 *            failed AND its log names a download error (FETCH_ERROR_RE). An
 *            install step alone proves nothing: a stale lockfile fails there
 *            (real), a 404 from the registry may be either's (unknown).
 *   real     a job failed on the PR's code, and only what proves it: a certain
 *            red of a shard (test-ratchet-infra.mjs certainRed), a step of
 *            CODE_STEPS, or the judge naming a test that failed on more than a
 *            timeout. Never a process that died (CRASH_RE).
 *   unknown  anything else: a step no list names, a crashed process, a timeout, an unreadable run or log, or a run
 *            built on top of another queue entry that did not pass (its red
 *            may be that entry's: #3196 on #3190, 30 Dec). Handled as before
 *            this file: it counts, and nothing is said about its cause.
 * Only required checks are read: a red job no rule asks for took nothing out.
 *
 * Log and annotation text is UNTRUSTED (anyone who can push writes it): it is
 * matched, and shown only through `shown`.
 */
import { cleanName, redactSecrets, stripAnsi } from "../pod-observation.mjs";

/** At most this many queue runs are read per pass (a jobs read each, plus their failed jobs). */
export const MAX_QUEUE_RUNS_READ = 10;
/** At most this many failed jobs of one run are read. */
const MAX_JOBS_READ = 6;

/** Steps that run none of the PR's code: containers, checkouts, tokens, artifacts. The test database has its own steps since #3325. */
export const SETUP_STEPS =
  /^(Set up job|Initialize containers|(Start|Wait for) the test database.*|Checkout( .+)?|Mint .+|Collect the (test selection|shards' reports)|Upload .+)$/;
/** Steps that download AND run what the PR says: infrastructure only when the log says so. */
export const DOWNLOAD_STEPS =
  /^(Monorepo layout \+ dependencies|Install .+|Migrate the test database|Test Docker Build)$/;
/**
 * The only steps whose failure alone says the PR's code is wrong: they judge
 * it (a typecheck, a lint, a build, a check, a verdict). Any other step is
 * unknown. Names as ci.yml writes them (pinned by the tripwire).
 */
export const CODE_STEPS = new Set([
  "Fail on a red check",
  "Preflight checks (scripts/preflight.mjs --tier=0)",
  "CI/CD conformance gate",
  "Lint",
  "Check orphaned REST route files",
  "Typecheck",
  "Verify generated API types are up to date",
  "Validate migrations",
  "Schema coherence check",
  "Build",
  "Pod admin renders signed-in pages (render smoke)",
  "Deploy safety tests",
  "Build the API's workspace dependencies",
  "Check docs/reference is up to date",
  "Build the API",
  "Build the linked backend packages",
  "Build the app packages the dependents import",
  "Verdict (new errors fail; errors also at the base do not)",
  "Person doors (a new mutation has a surface, or a row saying why not)",
  "Built-in agent templates (the catalog's own, not a stale copy)",
  "Control plane parity: Verdict (new failures fail; failures also at the base do not)",
]);
/**
 * A process that died instead of judging (#3297, run 53045579439: Typecheck
 * out of heap, exit 134, no TS error): abort, kill or segfault, heap OOM, a
 * full disk. As the runner, pnpm and turbo write it.
 */
export const CRASH_RE =
  /heap out of memory|Reached heap limit|No space left on device|\bENOSPC\b|\b(exit code|Exit status|exited with code) (134|137|139)\b|\bexited \((134|137|139)\)/i;
/** A shard's own proof that the judge will fail (ci.yml, certainRed). */
const CERTAIN_RED_STEP = "Shard verdict (certain red only)";
const RATCHET_STEP = /^Test ratchet \(all shards/;
/** Steps that only repeat another job's red. */
const CASCADE_STEPS = /^(Every .+ job succeeded|Preflight red\b.*)$/;

export const RUNNER_LOST_RE =
  /hosted runner lost communication|lost communication with the server|runner has received a shutdown signal|was not acquired by Runner/i;
/**
 * A download that failed, as npm, pnpm, git and Docker write it. Not a refused
 * connection (the PR's own server may refuse it) and not a 404 (a version
 * that does not exist is the PR's).
 */
export const FETCH_ERROR_RE =
  /\b(EIDLETIMEOUT|ETIMEDOUT|ECONNRESET|EAI_AGAIN|ENOTFOUND|EHOSTUNREACH|ERR_SOCKET_TIMEOUT|ERR_PNPM_META_FETCH_FAIL|ERR_PNPM_FETCH_5\d\d)\b|Could not resolve host|Failed to connect to github\.com|RPC failed;|returned error: 5\d\d|TLS handshake timeout|toomanyrequests|failed to fetch oauth token|Docker pull failed/i;
/** What such a step's log says when the PR itself broke it. */
const PR_BROKE_IT_RE = /ERR_PNPM_OUTDATED_LOCKFILE|\berror TS\d+:/;
const TIMED_OUT_RE = /has timed out after|exceeded the maximum execution time/i;
/** A vitest timeout is not proof of a broken test (test-ratchet-infra.mjs). */
const TEST_TIMEOUT_RE =
  /^(Error: )?STACK_TRACE_ERROR\b|\b(Test|Hook) timed out in \d+ms\b/;

/** CI text, safe in a comment: one line, no mention, no markup, no secret, capped. Pure. */
export const shown = (text, max = 200) =>
  cleanName(redactSecrets(String(text ?? "")))
    .replace(/[`<>]/g, "'")
    .replace(/@/g, "(at)")
    .slice(0, max);

const RED = ["failure", "timed_out"];
const failedSteps = (job) =>
  (job?.steps ?? [])
    .filter((s) => RED.includes(s?.conclusion))
    .map((s) => String(s.name ?? ""));

/** A log's lines without their timestamps and colours. */
const logLines = (log) =>
  String(log ?? "")
    .split("\n")
    .map((l) =>
      stripAnsi(l)
        .replace(/^\d{4}-\d\d-\d\dT[\d:.]+Z /, "")
        .replace(/\r$/, "")
    );

/** Is this job a required check, or a part of one ("Release gate: lint", "Full suite (shard 1/12)")? Pure. */
export const isRequiredJob = (name, required) =>
  name === "Preflight" ||
  required.some(
    (r) =>
      name === r ||
      [`${r}:`, `${r} (`, `${r} re-run`].some((p) => name.startsWith(p))
  );

/** The log line that names a failed download, or null. A retry the tool announced is not a failure. Pure. */
export function fetchErrorIn(log) {
  const hit = logLines(log).find(
    (l) => FETCH_ERROR_RE.test(l) && !/will retry|\bWARN\b/i.test(l)
  );
  return hit?.trim() ?? null;
}

/** The new failures the ratchet's judge names in its log: [{ file, reason }]. Its two streams interleave. Pure. */
export function ratchetFailures(log) {
  const lines = logLines(log).filter((l) => l.trim() && !/^\s+select:/.test(l));
  const from = lines.findIndex((l) => l.trim() === "[new-failure]");
  if (from < 0) return [];
  const out = [];
  for (const l of lines.slice(from + 1)) {
    if (/^\s*\[[\w-]+\]\s*$/.test(l)) break; // the next kind of problem
    const file = /^\s{6}(\S+\.(?:test|spec)\.[a-z]+)\s*$/.exec(l)?.[1];
    if (file) out.push({ file, reason: "" });
    const why = /^\s+↳ (.+)$/.exec(l)?.[1];
    const last = out[out.length - 1];
    if (why && last && !last.reason) last.reason = why.trim();
  }
  return out;
}

/** One failed job: { class, what }. `errors` = its failure annotations; `log()` reads its log, null when unreadable. */
export function classifyJob(job, { errors = [], log = () => null } = {}) {
  const steps = failedSteps(job);
  const at = (what) => `${job.name}: ${what}`;
  const said = errors.filter((e) => !/^Process completed with exit/.test(e));
  const crash = errors.find((e) => CRASH_RE.test(e));
  if (steps.includes(CERTAIN_RED_STEP) && !crash) {
    const tests = said
      .map((e) => /^certain red in this shard: (.+)$/s.exec(e)?.[1])
      .filter(Boolean);
    return {
      class: "real",
      what: tests.length ? tests.join("; ") : at(CERTAIN_RED_STEP),
    };
  }
  const lost = errors.find((e) => RUNNER_LOST_RE.test(e));
  if (lost) return { class: "infra", what: at(lost) };
  const step = steps[0];
  if (!step) return { class: "unknown", what: at("no failed step") };
  if (SETUP_STEPS.test(step))
    return { class: "infra", what: at(`${step}: ${said[0] ?? "failed"}`) };
  if (crash) return { class: "unknown", what: at(`${step}: ${crash}`) };
  if (
    job.conclusion === "timed_out" ||
    errors.some((e) => TIMED_OUT_RE.test(e))
  )
    return { class: "unknown", what: at(`${step} timed out`) };
  if (RATCHET_STEP.test(step)) {
    const real = ratchetFailures(log()).filter(
      (f) =>
        f.reason &&
        !TEST_TIMEOUT_RE.test(f.reason) &&
        !CRASH_RE.test(f.reason)
    );
    return real.length
      ? {
          class: "real",
          what: real.map((f) => `${f.file}: ${f.reason}`).join("; "),
        }
      : { class: "unknown", what: at(step) };
  }
  if (DOWNLOAD_STEPS.test(step)) {
    const text = log();
    if (text === null)
      return { class: "unknown", what: at(`${step}: log unreadable`) };
    const died = logLines(text).find((l) => CRASH_RE.test(l));
    if (died)
      return { class: "unknown", what: at(`${step}: ${died.trim()}`) };
    const own = logLines(text).find((l) => PR_BROKE_IT_RE.test(l));
    if (own) return { class: "real", what: at(`${step}: ${own.trim()}`) };
    const hit = fetchErrorIn(text);
    return hit
      ? { class: "infra", what: at(`${step}: ${hit}`) }
      : { class: "unknown", what: at(step) };
  }
  if (!CODE_STEPS.has(step)) return { class: "unknown", what: at(step) };
  // A crash under pnpm or turbo may exit 1: only the log shows it.
  const text = log();
  if (text === null)
    return { class: "unknown", what: at(`${step}: log unreadable`) };
  const died = logLines(text).find((l) => CRASH_RE.test(l));
  if (died) return { class: "unknown", what: at(`${step}: ${died.trim()}`) };
  return { class: "real", what: at(said[0] ? `${step}: ${said[0]}` : step) };
}

/**
 * A run, from its failed jobs. `read(job)` gives { errors, log }. The jobs
 * that only repeat another's red are left out; the ratchet's judge speaks only
 * when every shard ran to its end (a shard that died leaves it no report).
 * Null when no required job failed. Pure but for `read`.
 */
export function classifyRun(jobs, required, read) {
  const mine = (jobs ?? []).filter((j) =>
    isRequiredJob(String(j?.name ?? ""), required)
  );
  const failed = mine.filter((j) => RED.includes(j.conclusion));
  if (!failed.length) return null;
  const isJudge = (j) => failedSteps(j).some((s) => RATCHET_STEP.test(s));
  const isCascade = (j) => {
    const steps = failedSteps(j);
    return steps.length > 0 && steps.every((s) => CASCADE_STEPS.test(s));
  };
  let roots = failed.filter((j) => !isJudge(j) && !isCascade(j));
  if (!roots.length && !mine.some((j) => j.conclusion === "cancelled"))
    roots = failed.filter(isJudge);
  if (!roots.length)
    return { class: "unknown", what: "no job says why it failed" };
  const seen = roots
    .slice(0, MAX_JOBS_READ)
    .map((j) => classifyJob(j, read(j)));
  const pick =
    seen.find((s) => s.class === "real") ??
    seen.find((s) => s.class === "unknown") ??
    seen[0];
  // Jobs left unread: nothing proves they are the machine's too.
  if (pick.class === "infra" && roots.length > seen.length)
    return { class: "unknown", what: pick.what };
  return pick;
}

const QUEUE_BRANCH = /^gh-readonly-queue\/main\/pr-(\d+)-([0-9a-f]{7,40})$/;

/**
 * The queue's CI runs, listed once per pass and only when asked.
 *   runs()   the last 300, newest first (throws when unreadable)
 *   judge(number, at, after)  why the queue removed that PR at `at` (ms):
 *            { class, what, run?, url? }. Never throws: what cannot be read is
 *            `unknown`.
 */
export function queueReader({ gh, repo, token, workflow, required, log }) {
  let listed;
  let listError;
  const judged = new Map();
  const runs = () => {
    if (listError) throw listError;
    if (listed) return listed;
    const all = [];
    try {
      for (let page = 1; page <= 3; page++) {
        const batch =
          gh.rest(
            `repos/${repo}/actions/workflows/${workflow}/runs?event=merge_group&per_page=100&page=${page}`,
            { token }
          )?.workflow_runs ?? [];
        all.push(...batch);
        if (batch.length < 100) break;
      }
    } catch (e) {
      listError = e;
      throw e;
    }
    listed = all;
    return listed;
  };
  const errorsOf = (job) => {
    try {
      return (
        gh.rest(`repos/${repo}/check-runs/${job.id}/annotations?per_page=50`, {
          token,
        }) ?? []
      )
        .filter((a) => a?.annotation_level === "failure")
        .map((a) => String(a.message ?? ""));
    } catch {
      return []; // the step names still judge it
    }
  };
  const logOf = (job) => {
    try {
      return gh.text(`repos/${repo}/actions/jobs/${job.id}/logs`, { token });
    } catch {
      return null;
    }
  };
  const judgeRun = (run) => {
    if (judged.has(run.id)) return judged.get(run.id);
    if (judged.size >= MAX_QUEUE_RUNS_READ)
      return { class: "unknown", what: "not read this pass" };
    const jobs = gh.rest(
      `repos/${repo}/actions/runs/${run.id}/jobs?filter=latest&per_page=100`,
      { token }
    )?.jobs;
    let v = classifyRun(jobs, required, (job) => ({
      errors: errorsOf(job),
      log: () => logOf(job),
    }));
    const base = QUEUE_BRANCH.exec(run.head_branch ?? "")?.[2];
    const ahead = runs().find(
      (r) => base && r.head_sha === base && r.conclusion !== "success"
    );
    if (v?.class === "real" && ahead)
      v = {
        class: "unknown",
        what: `built on a queue entry that did not pass (run ${ahead.id}): ${v.what}`,
      };
    judged.set(run.id, v);
    return v;
  };
  const judge = (number, at, after = 0) => {
    try {
      const mine = runs()
        .filter((r) => {
          const t = Date.parse(r.created_at ?? "");
          return (
            Number(QUEUE_BRANCH.exec(r.head_branch ?? "")?.[1]) === number &&
            t > after &&
            t <= at
          );
        })
        .sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at));
      // The newest run with a red job: a rebuilt entry leaves older ones.
      for (const run of mine.slice(0, 3)) {
        const v = judgeRun(run);
        if (v) return { ...v, run: run.id, url: run.html_url ?? null };
      }
      return { class: "unknown", what: "no failed queue run found" };
    } catch (e) {
      log(
        `::warning::#${number}: the queue run that failed it could not be read (${e.message}); it counts as before`
      );
      return { class: "unknown", what: "its queue run could not be read" };
    }
  };
  return { runs, judge };
}
