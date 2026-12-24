/**
 * The READ half of `session.facts` (`session-facts-spec.ts`): what the pod
 * recorded about one session, as a check's answer.
 *
 * THREE answers, never two. `met: true` and `met: false` are facts; `met:
 * null` says the pod has none yet (no report, still running, another commit),
 * which is never a failure of the work: the caller grades nothing on it. A
 * failed read THROWS.
 *
 * ONLY FACTS THE POD RECORDED (`podRecordedWhere`): posted by a key that can
 * do nothing but post events (the devbox's, the CI's), or by the pod itself.
 * An agent's own key may post a `ci.finished` too; that row is not read here,
 * because the pass this gives is accepted after the two tries (`record.ts`).
 *
 * TIED TO A COMMIT: the checks count on the pull request's newest commit only,
 * and a gate counts on that commit (before there is a pull request, on the
 * newest commit a job of the session checked).
 */

import {
  and,
  db,
  desc,
  devRunPrKeyOf,
  drizzleSql,
  eq,
  focusSessions,
  links,
  notInArray,
  podRecordedWhere,
  uuidFromTextSql,
} from "@synap/database";
import { readEvents } from "@synap/database/read-events";
import {
  DEV_LOOP_EVENT_TYPES,
  ciRunCountsAsChecks,
  devboxJobOf,
  holdSettled,
  pullRequestKey,
  sameCommit,
  type DevLoopEventRowLike,
  type PullRequestRef,
  type PullRequestStateFacts,
} from "@synap-core/types";
import { sessionStatusesIn } from "@synap-core/types/focus-sessions";
import type { ExpectedOutput, SessionCriterion } from "@synap/playbooks";
import { eventVisibleWhere } from "../../../access/event-visibility.js";
import {
  prFactsSinceFor,
  readPullRequestStates,
} from "../../dev-loop/pr-state.js";
import { sessionPullRequestRefs } from "../session-changes.js";
import {
  readSessionDevboxJobs,
  type PacketDevboxJobItem,
} from "../session-notify.js";
import { deriveSlotKeys } from "../slot-keys.js";
import { sessionFactSpecSchema } from "./session-facts-spec.js";

/** A commit of a repo. */
interface CommitRef {
  repo: string;
  sha: string;
}

export interface SessionFactAnswer {
  /** `null`: the pod has no fact that settles it yet. */
  met: boolean | null;
  /** One line: the fact, or what is missing. */
  detail: string;
  /** The commits the answer is about, when it is about some. */
  commits?: CommitRef[];
}

interface FactSession {
  id: string;
  userId: string;
  expectedOutputs: unknown;
  createdAt: Date | string;
}

const NEG = "-neg";
/** Newest CI runs read per pull request. */
const PR_RUNS_CAP = 200;

const short = (sha: string) => sha.slice(0, 8);
const at = (c: CommitRef) => `${c.repo.split("/").pop()}@${short(c.sha)}`;
const sameRepo = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
const onCommit = (job: CommitRef, c: CommitRef) =>
  sameRepo(job.repo, c.repo) && sameCommit(job.sha, c.sha);

/** What the recorded CI runs say of a pull request's NEWEST commit. */
export interface PullRequestChecksFact {
  pr: PullRequestRef;
  /** The newest commit CI ran on; null when no run is recorded. */
  head: string | null;
  green: boolean | null;
}

/**
 * Pure: the required checks on the PR's newest commit, by THE rule a `pr:`
 * wait reads them with (`holdSettled`), over that commit's runs only: a green
 * on an older commit says nothing, and neither does one with a newer run going.
 */
export function pullRequestChecks(
  pr: PullRequestRef,
  rows: readonly DevLoopEventRowLike[]
): PullRequestChecksFact {
  const started = (r: DevLoopEventRowLike) =>
    r.type === DEV_LOOP_EVENT_TYPES.ciStarted;
  const runs = rows
    .flatMap((row) => {
      const d = (row.data ?? {}) as { sha?: unknown; workflow?: unknown };
      return typeof d.sha === "string" &&
        ciRunCountsAsChecks(d.workflow) &&
        devboxJobOf(d.workflow) === null
        ? [{ row, sha: d.sha, at: new Date(row.timestamp).getTime() }]
        : [];
    })
    // Newest first; at one instant the end of a run comes after its start.
    .sort(
      (a, b) => b.at - a.at || Number(started(a.row)) - Number(started(b.row))
    );
  const newest = runs[0];
  if (!newest) return { pr, head: null, green: null };
  const head = newest.sha;
  if (started(newest.row)) return { pr, head, green: null };
  const onHead = runs.filter((r) => sameCommit(r.sha, head)).map((r) => r.row);
  const since = new Date(0).toISOString();
  const ends = (to: "checks_green" | "checks_failed") =>
    holdSettled(
      { kind: "pr", repo: pr.repo, number: pr.number },
      { to },
      since,
      onHead
    ) !== null;
  return {
    pr,
    head,
    green: ends("checks_green") ? true : ends("checks_failed") ? false : null,
  };
}

/** Pure: did the session's gate end green on the commit that counts? */
export function gateFact(
  jobs: readonly PacketDevboxJobItem[],
  checks: readonly PullRequestChecksFact[],
  job?: string
): SessionFactAnswer {
  const mine = jobs.filter((j) => (job ? j.job === job : !j.job.endsWith(NEG)));
  const heads = checks.flatMap((c) =>
    c.head ? [{ repo: c.pr.repo, sha: c.head, green: c.green }] : []
  );
  const newest = mine[0];
  const commits: Array<CommitRef & { green?: boolean | null }> =
    heads.length > 0
      ? heads
      : newest
        ? [{ repo: newest.repo, sha: newest.sha }]
        : [];
  if (commits.length === 0) {
    return { met: null, detail: "No finished devbox job is recorded yet." };
  }
  const about = commits.map(({ repo, sha }) => ({ repo, sha }));
  const said: string[] = [];
  let missing: string | null = null;
  for (const c of commits) {
    const on = mine.filter((j) => onCommit(j, c));
    const red = on.find((j) => j.verdict === "failed");
    if (red) {
      return {
        met: false,
        detail: `The devbox job ${red.job} ended red on ${at(c)}.`,
        commits: about,
      };
    }
    const green = on.find((j) => j.verdict === "passed");
    if (green) said.push(`${green.job} ended green on ${at(c)}`);
    // A named job is that job; without one, the required checks ran the gate.
    else if (!job && c.green === true)
      said.push(`the required checks are green on ${at(c)}`);
    else missing ??= `No green devbox job is recorded on ${at(c)}.`;
  }
  return missing
    ? { met: null, detail: missing, commits: about }
    : { met: true, detail: `Recorded: ${said.join("; ")}.`, commits: about };
}

/**
 * Pure: did a negative control go red? A `<job>-neg` run whose GATE is red (a
 * run red for another reason tested nothing), beside its green `<job>` on
 * ANOTHER commit: one commit both green and red is a flaky test, not a control.
 */
export function negativeControlFact(
  jobs: readonly PacketDevboxJobItem[],
  job?: string
): SessionFactAnswer {
  const controls = jobs.filter((j) =>
    job ? j.job === `${job}${NEG}` : j.job.endsWith(NEG)
  );
  if (controls.length === 0) {
    return { met: null, detail: "No negative control is recorded yet." };
  }
  let green: PacketDevboxJobItem | null = null;
  for (const neg of controls) {
    if (neg.verdict === "passed") {
      green ??= neg;
      continue;
    }
    if (neg.verdict !== "failed") continue;
    if (!neg.gates.some((g) => g.status.toLowerCase() === "red")) continue;
    const base = neg.job.slice(0, -NEG.length);
    const positive = jobs.find((j) => j.job === base);
    if (positive?.verdict !== "passed" || onCommit(positive, neg)) continue;
    return {
      met: true,
      detail: `Recorded: ${neg.job} ended red on ${at(neg)}, ${base} green on ${at(positive)}.`,
      commits: [
        { repo: neg.repo, sha: neg.sha },
        { repo: positive.repo, sha: positive.sha },
      ],
    };
  }
  return green
    ? {
        met: false,
        detail: `The negative control ${green.job} ended green on ${at(green)}: the test does not fail without the change.`,
        commits: [{ repo: green.repo, sha: green.sha }],
      }
    : {
        met: null,
        detail:
          "No red test run of a negative control beside its green job is recorded yet.",
      };
}

/** Pure: the required checks of every pull request, on its newest commit. */
export function checksFact(
  checks: readonly PullRequestChecksFact[]
): SessionFactAnswer {
  const name = (c: PullRequestChecksFact) => pullRequestKey(c.pr);
  const commits = checks.flatMap((c) =>
    c.head ? [{ repo: c.pr.repo, sha: c.head }] : []
  );
  const red = checks.find((c) => c.green === false);
  if (red) {
    return {
      met: false,
      detail: `The required checks of ${name(red)} are red.`,
      commits,
    };
  }
  const open = checks.find((c) => c.green === null);
  return open
    ? {
        met: null,
        detail: `The required checks of ${name(open)} have not all reported on its newest commit.`,
        commits,
      }
    : {
        met: true,
        detail: `Recorded: the required checks are green on ${commits.map(at).join(", ")}.`,
        commits,
      };
}

/** Pure: did every pull request merge into the default branch (and go live)? */
export function mergedFact(
  prs: readonly PullRequestRef[],
  states: ReadonlyMap<string, PullRequestStateFacts>,
  live: boolean
): SessionFactAnswer {
  for (const pr of prs) {
    const key = pullRequestKey(pr);
    const s = states.get(key);
    if (s?.state === "closed") {
      return { met: false, detail: `${key} was closed without merging.` };
    }
    // `intoDefault` must be SAID: a stacked merge into another branch, or a
    // merge that names no branch, is not on main.
    if (s?.state !== "merged" || s.intoDefault !== true) {
      return {
        met: null,
        detail: `No merge of ${key} into the default branch is recorded yet.`,
      };
    }
    if (live && s.deployed !== true && s.liveOnPod !== true) {
      return {
        met: null,
        detail: `No deploy that contains ${key} is recorded yet.`,
      };
    }
  }
  const names = prs.map(pullRequestKey).join(", ");
  return {
    met: true,
    detail: live
      ? `Recorded: a deploy contains ${names}.`
      : `Recorded: ${names} merged into the default branch.`,
  };
}

/**
 * The pull requests a check is about: the output it names (`outputKey`), else
 * every one the session declared and did not withdraw.
 */
function pullRequestsOf(
  expectedOutputs: unknown,
  outputKey: string | undefined
): PullRequestRef[] {
  const slots = Array.isArray(expectedOutputs)
    ? (expectedOutputs as ExpectedOutput[])
    : [];
  const keys = deriveSlotKeys(slots);
  return sessionPullRequestRefs(
    slots.filter((s, i) =>
      outputKey ? keys[i] === outputKey : s?.retiredAt == null
    )
  );
}

/** The recorded CI runs of one pull request, newest first. */
async function readPullRequestRuns(
  pr: PullRequestRef,
  userId: string,
  since: Date
): Promise<DevLoopEventRowLike[]> {
  return readEvents(
    {
      types: [DEV_LOOP_EVENT_TYPES.ciStarted, DEV_LOOP_EVENT_TYPES.ciFinished],
      since,
    },
    (ev) =>
      db
        .select({
          id: ev.c.id,
          type: ev.c.type,
          timestamp: ev.c.timestamp,
          data: ev.c.data,
        })
        .from(ev.from)
        .where(
          and(
            ev.where,
            eq(devRunPrKeyOf(ev.c.data), pullRequestKey(pr)),
            podRecordedWhere(ev.c.data),
            eventVisibleWhere({ userId, roster: false })
          )
        )
        .orderBy(desc(ev.c.timestamp))
        .limit(PR_RUNS_CAP)
  );
}

/** The session's lanes: live `spawned_from` edges to it, not called off. */
async function countLanes(session: FactSession): Promise<number> {
  const [row] = await db
    .select({ n: drizzleSql<number>`count(*)::int` })
    .from(links)
    .innerJoin(
      focusSessions,
      eq(focusSessions.id, uuidFromTextSql(drizzleSql`${links.fromId}`))
    )
    .where(
      and(
        eq(links.linkType, "spawned_from"),
        eq(links.fromType, "session"),
        eq(links.toType, "session"),
        eq(links.toId, session.id),
        eq(links.state, "active"),
        eq(focusSessions.userId, session.userId),
        notInArray(focusSessions.status, sessionStatusesIn(["lost"]))
      )
    );
  return Number(row?.n ?? 0);
}

/** What the pod recorded about this criterion's fact. THROWS on a failed read. */
export async function readSessionFact(
  session: FactSession,
  criterion: Pick<SessionCriterion, "check" | "outputKey">
): Promise<SessionFactAnswer> {
  const spec = sessionFactSpecSchema.safeParse(criterion.check.params ?? {});
  if (!spec.success) {
    return {
      met: null,
      detail: `The check names no fact the pod reads: ${spec.error.issues.map((i) => i.message).join("; ")}`,
    };
  }
  const { fact, job } = spec.data;
  if (fact === "links") {
    const n = await countLanes(session);
    return n > 0
      ? { met: true, detail: `Recorded: ${n} child session(s) linked.` }
      : { met: null, detail: "No child session is linked yet." };
  }

  const prs = pullRequestsOf(session.expectedOutputs, criterion.outputKey);
  if (prs.length === 0 && fact !== "gate" && fact !== "negative_control") {
    return { met: null, detail: "The session records no pull request yet." };
  }
  const since = prFactsSinceFor([session.createdAt]);
  if (fact === "merged" || fact === "live") {
    const states = await readPullRequestStates(
      prs,
      { userId: session.userId, roster: false },
      db,
      { since, podRecorded: true }
    );
    return mergedFact(prs, states, fact === "live");
  }

  const jobs =
    fact === "checks"
      ? []
      : (
          await readSessionDevboxJobs(
            db,
            { userId: session.userId, roster: false },
            session,
            { uncapped: true, podRecorded: true }
          )
        ).items;
  if (fact === "negative_control") return negativeControlFact(jobs, job);
  const checks = await Promise.all(
    prs.map(async (pr) =>
      pullRequestChecks(
        pr,
        await readPullRequestRuns(pr, session.userId, since)
      )
    )
  );
  return fact === "checks" ? checksFact(checks) : gateFact(jobs, checks, job);
}
