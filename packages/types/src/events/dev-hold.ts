/**
 * IS THE DEV FACT IN? — whether the fact a hold waits on has been posted: a
 * pause whose `until.moves` names a dev fact (`pr:` / `main:` / `job:` / `host:` /
 * `ai:`, `HoldDevRef` in `lifecycle/hold.ts`) resumes when this says yes.
 *
 * PURE: the hold-resume worker reads the rows (`@synap/jobs`
 * `workers/hold-resume.ts`), this file decides what they say, with the ONE PR
 * fold (`foldPullRequestState`) for a PR.
 *
 *  - `pr:`   the PR's newest fact is `merged` (default) or `closed` (`to`). A
 *            merge the producer said went into ANOTHER branch than the
 *            default (a stacked PR) is not the merge a waiter means. With
 *            `to: checks_failed | checks_green`: the newest CI `ci.finished`
 *            of the PR that ended after the pause began, not for a draft,
 *            carries the producer's required-checks verdict `red` | `green`
 *            (`pending` / `no_ci` / none: not yet). With `to: settles`: the
 *            FIRST that ends the wait of a waiter that cannot know which
 *            comes first: merged (into any branch: nothing more will happen
 *            to it) or closed, else that CI verdict `red`.
 *  - `main:` the newest `dev.repo_snapshot` of the repo OBSERVED after the
 *            pause began says `health: ok`. An older one says nothing: main
 *            may have turned red since.
 *  - `job:`  the newest `ci.finished` of the devbox job (workflow
 *            `devbox <name>`, what the devbox producer posts) that ended after
 *            the pause began; with `to`, only that verdict. Job names are
 *            reused, so an earlier run of the same name says nothing.
 *  - `host:` the newest `host.health` of that host name (`data.host`) observed
 *            after the pause began says `healthy: true`. One saying `false`
 *            resumes nothing; a server that never recovers never wakes it.
 *  - `ai:`   no dev event: the pod's own pull of its AI availability
 *            (`aiHoldMet`) reads AI available, checked after the pause began.
 */

import {
  holdDevMovesRef,
  holdDevRefLabel,
  parseHoldDevRef,
  type HoldDevRef,
} from "../lifecycle/hold.js";
import {
  ciFailureSchema,
  ciRunCountsAsChecks,
  ciVerdictOf,
  DEV_LOOP_EVENT_TYPES,
  devboxJobOf,
  devboxJobWorkflow,
  pullRequestUrl,
  requiredChecksSchema,
  samePullRequest,
} from "./dev-loop.js";
import { record } from "./fact-record.js";
import {
  PR_EVENT_STATE,
  foldPullRequestState,
  type DevLoopEventRowLike,
} from "./pr-state.js";

/** The observation type a host posts for its health (catalogued by lane A, `host.health`). */
export const HOST_HEALTH_EVENT_TYPE = "host.health";

/**
 * The hold ref (`until.moves`, in its stored spelling) a just-recorded fact may
 * resume: a PR's merge or close, a snapshot whose main is green, a devbox
 * job's end. `null` when no hold can wait on this fact. A cheap pre-filter for
 * the observation door; {@link holdSettled} still decides.
 */
export function holdDevFactOf(type: string, data: unknown): string | null {
  const d = record(data);
  const repo = typeof d.repo === "string" ? d.repo : null;
  if (
    (type === DEV_LOOP_EVENT_TYPES.prMerged ||
      type === DEV_LOOP_EVENT_TYPES.prClosed) &&
    repo &&
    typeof d.number === "number"
  ) {
    return holdDevMovesRef({ kind: "pr", repo, number: d.number });
  }
  if (
    type === DEV_LOOP_EVENT_TYPES.repoSnapshot &&
    repo &&
    record(d.main).health === "ok"
  ) {
    return holdDevMovesRef({ kind: "main", repo });
  }
  if (
    type === HOST_HEALTH_EVENT_TYPE &&
    typeof d.host === "string" &&
    d.healthy === true
  ) {
    const host = parseHoldDevRef(`host:${d.host}`);
    return host ? holdDevMovesRef(host) : null;
  }
  const job =
    type === DEV_LOOP_EVENT_TYPES.ciFinished ? devboxJobOf(d.workflow) : null;
  if (job) return holdDevMovesRef({ kind: "job", name: job });
  // A PR's CI run ended: a hold on its checks verdict may be met.
  if (
    type === DEV_LOOP_EVENT_TYPES.ciFinished &&
    repo &&
    typeof d.pr === "number" &&
    ciRunCountsAsChecks(d.workflow)
  ) {
    return holdDevMovesRef({ kind: "pr", repo, number: d.pr });
  }
  return null;
}

/** The `until.to` of a `pr:` hold that waits on the PR's checks, with the verdict each means. */
const CHECKS_VERDICT = {
  checks_failed: "red",
  checks_green: "green",
} as const;

/** Does a `pr:` hold with this `until.to` wait on the PR's checks (its CI runs), not its merge or close? */
export function holdWaitsOnPrChecks(
  to: string | null | undefined
): to is keyof typeof CHECKS_VERDICT {
  return to === "checks_failed" || to === "checks_green";
}

/**
 * Does a `pr:` hold with this `until.to` read the PR's CI runs? A hold on its
 * checks, and one that waits for it to settle (`settles`: checks red, merged
 * or closed, the first).
 */
export function holdReadsChecks(to: string | null | undefined): boolean {
  return holdWaitsOnPrChecks(to) || to === "settles";
}

/**
 * The CI run that ended a dev hold (a PR's checks, a devbox job): where it ran
 * and, for a failure, where it broke, as the producer posted it. `failing`
 * (required check names), `failure` (job, step, log tail) are UNTRUSTED log
 * text (`ciFailureSchema`): a reader fences them as data. `url` is the run's
 * page when the producer sent one.
 */
export interface HoldDevRun {
  url: string | null;
  failing: string[];
  failure: ReturnType<typeof holdRunFailureOf>;
}

/**
 * WHICH fact ended a dev hold, so the resume can say what happened, not only
 * that "it is in": a PR merged or closed, its required checks' verdict (with
 * the run), main green, a devbox job's verdict (with the run), AI back.
 * `eventId` names the `events` row of that fact, so the wake can cite it;
 * absent when the reader did not select row ids.
 */
export type HoldDevSettled = (
  | { by: "merged" | "closed" }
  | { by: "checks"; verdict: "red" | "green"; run: HoldDevRun }
  | { by: "main_green" }
  | { by: "job"; verdict: "passed" | "failed"; run: HoldDevRun }
  | { by: "host_healthy" }
) & { eventId?: string };

/** The `eventId` a settled fact carries: its row's id, when the row has one. */
function factOf(row: { id?: string } | null | undefined): {
  eventId?: string;
} {
  return typeof row?.id === "string" && row.id.length > 0
    ? { eventId: row.id }
    : {};
}

/** Where a failed run broke, as the producer posted it; null when it sent none. */
export function holdRunFailureOf(data: Record<string, unknown>) {
  const failure = ciFailureSchema.safeParse(data.failure);
  return failure.success ? failure.data : null;
}

function runOf(
  data: Record<string, unknown>,
  failing: readonly string[] = []
): HoldDevRun {
  return {
    url: typeof data.url === "string" ? data.url : null,
    failing: [...failing],
    failure: holdRunFailureOf(data),
  };
}

/**
 * The newest CI run of `ref` that ended after `sinceMs` and its
 * required-checks verdict: a run of the PR (`pr`), of CI (not a devbox job,
 * not another workflow: `ciRunCountsAsChecks`), not for a draft (red by
 * design), and with a verdict (`ciVerdictOf`: a cancelled or skipped run
 * settles nothing). A rerun ends later, so its verdict wins. `verdict` is
 * null when that run carries none.
 */
function checksRun(
  ref: { repo: string; number: number },
  sinceMs: number,
  rows: readonly DevLoopEventRowLike[]
): {
  verdict: string | null;
  run: HoldDevRun;
  fact: { eventId?: string };
} | null {
  const run = newest(
    rows,
    (row, data) =>
      row.type === DEV_LOOP_EVENT_TYPES.ciFinished &&
      typeof data.repo === "string" &&
      samePullRequest(ref, { repo: data.repo, number: ref.number }) &&
      data.pr === ref.number &&
      ciRunCountsAsChecks(data.workflow) &&
      devboxJobOf(data.workflow) === null &&
      data.draft !== true &&
      ciVerdictOf(data.status as string) !== undefined &&
      new Date(row.timestamp).getTime() > sinceMs,
    (row) => new Date(row.timestamp).getTime()
  );
  if (!run) return null;
  const checks = requiredChecksSchema.safeParse(run.data.requiredChecks);
  return {
    verdict: checks.success ? checks.data.verdict : null,
    run: runOf(run.data, checks.success ? (checks.data.failing ?? []) : []),
    fact: factOf(run.row),
  };
}

/**
 * What a hold on a dev fact NAMES (`until.moves` = `pr:` / `main:` / `job:` / `host:` /
 * `ai:`): its words (`holdDevRefLabel`: `backend#539`, `backend main`,
 * `job kit-h`, `AI availability`) and, for a PR, its page on GitHub. A repo's
 * main, a devbox job and the AI have no page the pod knows, so they are named
 * only. `null` when `moves` names no dev fact.
 */
export function holdDevRefNamed(
  moves: string
): { ref: HoldDevRef; label: string; url: string | null } | null {
  const ref = parseHoldDevRef(moves);
  if (!ref) return null;
  return {
    ref,
    label: holdDevRefLabel(ref),
    url: ref.kind === "pr" ? pullRequestUrl(ref) : null,
  };
}

function newest(
  rows: readonly DevLoopEventRowLike[],
  keep: (row: DevLoopEventRowLike, data: Record<string, unknown>) => boolean,
  timeOf: (row: DevLoopEventRowLike, data: Record<string, unknown>) => number
): { row: DevLoopEventRowLike; data: Record<string, unknown> } | null {
  let best: {
    row: DevLoopEventRowLike;
    data: Record<string, unknown>;
    at: number;
  } | null = null;
  for (const row of rows) {
    const data = record(row.data);
    if (!keep(row, data)) continue;
    const at = timeOf(row, data);
    if (!Number.isFinite(at)) continue;
    if (!best || at > best.at) best = { row, data, at };
  }
  return best;
}

/** The dev facts a producer posts as events: every `HoldDevRef` but `ai`. */
export type HoldDevEventRef = Exclude<HoldDevRef, { kind: "ai" }>;

/** A hold that ended on a fact: the ref it waited on, and the fact that ended it. */
export interface HoldEnded {
  ref: HoldDevEventRef;
  settled: HoldDevSettled;
}

/**
 * THE rule of a dev hold: the fact that ended it, or null while it waits.
 * One decision for the resume (met or not) and its words (what happened).
 */
export function holdSettled(
  ref: HoldDevEventRef,
  until: { to?: string | null },
  /** When the pause began (`RecordedHold.since`). */
  since: string,
  rows: readonly DevLoopEventRowLike[]
): HoldDevSettled | null {
  const sinceMs = Date.parse(since);
  switch (ref.kind) {
    case "pr": {
      if (holdWaitsOnPrChecks(until.to)) {
        const checks = checksRun(ref, sinceMs, rows);
        const want = CHECKS_VERDICT[until.to];
        return checks?.verdict === want
          ? {
              by: "checks",
              verdict: want,
              run: checks.run,
              ...checks.fact,
            }
          : null;
      }
      const facts = foldPullRequestState(ref, rows);
      // The fact that recorded the end the fold read: the newest event about
      // this PR whose type means that state, for its row id.
      const about = { repo: ref.repo.toLowerCase(), number: ref.number };
      const endOf = (state: "merged" | "closed") =>
        newest(
          rows,
          (row, data) =>
            PR_EVENT_STATE[row.type] === state &&
            data.number === about.number &&
            typeof data.repo === "string" &&
            data.repo.toLowerCase() === about.repo,
          (row) => new Date(row.timestamp).getTime()
        )?.row;
      if (until.to === "settles") {
        // The PR's end comes first: a red recorded before it merged or
        // closed is no longer what the waiter must act on.
        const end = facts?.state;
        if (end === "merged" || end === "closed") {
          return { by: end, ...factOf(endOf(end)) };
        }
        const checks = checksRun(ref, sinceMs, rows);
        return checks?.verdict === "red"
          ? {
              by: "checks",
              verdict: "red",
              run: checks.run,
              ...checks.fact,
            }
          : null;
      }
      if (!facts) return null;
      const want = until.to ?? "merged";
      if (facts.state !== want) return null;
      if (want === "merged" && facts.intoDefault === false) return null;
      const by = want === "closed" ? "closed" : "merged";
      return { by, ...factOf(endOf(by)) };
    }
    case "main": {
      const repo = ref.repo.toLowerCase();
      const seen = newest(
        rows,
        (row, data) =>
          row.type === DEV_LOOP_EVENT_TYPES.repoSnapshot &&
          typeof data.repo === "string" &&
          data.repo.toLowerCase() === repo &&
          typeof data.observedAt === "string" &&
          Date.parse(data.observedAt) > sinceMs,
        (_row, data) => Date.parse(data.observedAt as string)
      );
      const main = seen ? record(seen.data.main) : null;
      return main?.health === "ok"
        ? { by: "main_green", ...factOf(seen?.row) }
        : null;
    }
    case "job": {
      const workflow = devboxJobWorkflow(ref.name);
      const run = newest(
        rows,
        (row, data) =>
          row.type === DEV_LOOP_EVENT_TYPES.ciFinished &&
          data.workflow === workflow &&
          new Date(row.timestamp).getTime() > sinceMs,
        (row) => new Date(row.timestamp).getTime()
      );
      if (!run) return null;
      // A cancelled or skipped run has no verdict: it ended nothing a waiter means.
      const verdict = ciVerdictOf(run.data.status as string);
      if (!verdict) return null;
      if (until.to != null && verdict !== until.to) return null;
      return { by: "job", verdict, run: runOf(run.data), ...factOf(run.row) };
    }
    case "host": {
      const seen = newest(
        rows,
        (row, data) =>
          row.type === HOST_HEALTH_EVENT_TYPE &&
          data.host === ref.name &&
          new Date(row.timestamp).getTime() > sinceMs,
        (row) => new Date(row.timestamp).getTime()
      );
      // The newest reading decides: a host that fell sick again since says
      // nothing a waiter means (the reader hands only the healthy ones).
      return seen?.data.healthy === true
        ? { by: "host_healthy", ...factOf(seen.row) }
        : null;
    }
  }
}

/** The longest log tail a resume note carries (the producer's own bound). */
const SETTLED_TAIL_MAX = 4096;

/**
 * What a resumed dev hold says happened, for the note its agent is woken
 * with: `line`, the POD's own words (what ended the wait, the run's page),
 * and `untrusted`, the failed run's log text (each failing job, step and log
 * tail; the failing required checks), which the caller FENCES as data, never
 * as instructions (`ciFailureSchema`: whoever pushed the branch wrote it).
 * `untrusted` is null when there is none (a merge, a pass, a red with no
 * failure computed).
 */
export function holdEndedNote({ ref, settled }: HoldEnded): {
  line: string;
  untrusted: string | null;
} {
  const note = endedNote(ref, settled);
  // The fact's own record (an `events.id`, a uuid the pod made), so the woken
  // agent can read it.
  return settled.eventId
    ? { ...note, line: `${note.line} Event: ${settled.eventId}.` }
    : note;
}

function endedNote(
  ref: HoldDevEventRef,
  settled: HoldDevSettled
): { line: string; untrusted: string | null } {
  const name = holdDevRefLabel(ref);
  switch (settled.by) {
    case "merged":
      return { line: `${name} merged.`, untrusted: null };
    case "closed":
      return { line: `${name} was closed without merging.`, untrusted: null };
    case "main_green":
      return { line: `${name} is green.`, untrusted: null };
    case "checks":
      return runNote(
        settled.verdict === "red"
          ? `The checks of ${name} failed.`
          : `The checks of ${name} passed.`,
        settled.run
      );
    case "host_healthy":
      return { line: `${name} is healthy.`, untrusted: null };
    case "job":
      return runNote(
        settled.verdict === "failed"
          ? `The tests (${name}) failed.`
          : `The tests (${name}) passed.`,
        settled.run
      );
  }
}

/** A run's page the pod may print as its own: an https GitHub page, one token. */
const RUN_URL_RE = /^https:\/\/github\.com\/[^\s]+$/;

function runNote(
  said: string,
  run: HoldDevRun
): { line: string; untrusted: string | null } {
  const url = run.url && RUN_URL_RE.test(run.url) ? run.url : null;
  const parts: string[] = [];
  if (run.failing.length > 0) {
    parts.push(`failing checks: ${run.failing.join(", ")}`);
  }
  for (const step of run.failure?.steps ?? []) {
    const lines = [`job: ${step.job}`];
    if (step.step) lines.push(`step: ${step.step}`);
    if (step.tail) {
      const tail = step.tail.slice(-SETTLED_TAIL_MAX);
      // A code fence longer than any backtick run inside the tail.
      const longest = Math.max(
        0,
        ...(tail.match(/`+/g) ?? []).map((m) => m.length)
      );
      const fence = "`".repeat(Math.max(3, longest + 1));
      lines.push("log tail:", fence, tail, fence);
    }
    parts.push(lines.join("\n"));
  }
  // A run page the pod cannot vouch for is still shown, as data.
  if (run.url && !url) parts.push(`run: ${run.url}`);
  return {
    line: url ? `${said} Run: ${url}` : said,
    untrusted: parts.length > 0 ? parts.join("\n\n") : null,
  };
}

/**
 * Is AI available again for a hold on `ai:available`? Yes while the pod's
 * LATEST pull reads available (`availableSince` set) and the Control Plane
 * computed that answer AFTER the pause began (`checkedAt`). Met while true,
 * not only on the transition: a pull that saw AI come back before a regrade
 * could run (the AI service's entitlement cache still refusing) must not
 * strand the hold. Only payer states hold on `ai:available` (the pull sees
 * them); the AI service's own states retry on a date instead.
 */
export function aiHoldMet(
  /** When the pause began (`RecordedHold.since`). */
  since: string,
  latest:
    { availableSince: string | null; checkedAt: string } | null | undefined
): boolean {
  if (!latest?.availableSince) return false;
  const checked = Date.parse(latest.checkedAt);
  const from = Date.parse(since);
  return Number.isFinite(checked) && Number.isFinite(from) && checked > from;
}
