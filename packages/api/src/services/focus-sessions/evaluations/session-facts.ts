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
 * THE SESSION'S PULL REQUESTS are the ones whose own recorded fact names it on
 * its body's `Pod session:` line, never the ones its outcomes point at: an
 * agent writes an outcome's `ref`, and could point a spent check at any green
 * or merged pull request, or withdraw the red one.
 *
 * TIED TO A COMMIT: the checks, a gate and a negative control count on the pull
 * request's newest commit the pod knows: the newest of its own facts, its CI
 * runs and the repo's newest snapshot (posted every few minutes), which is the
 * only one to name a commit no CI ran on (a conflicting pull request gets
 * none). LIMIT: a push is no fact, so until the first of these reports it the
 * newest commit known is the old one.
 *
 * THIS FILE NAMES PULL REQUESTS AND DEVBOX JOBS on purpose: it is the one
 * allowlisted home of that vocabulary for the checks
 * (`scripts/agnostic-backend-detector.mjs`, founder, 24 Dec 2026).
 */

import {
  and,
  db,
  desc,
  devPrKeyOf,
  devRunPrKeyOf,
  drizzleSql,
  eq,
  focusSessions,
  inArray,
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
  podSessionIdFromBody,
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
import { resolvePullRequestSessions } from "../../dev-loop/pr-session-resolver.js";
import { sessionPullRequestRefs } from "../session-changes.js";
import {
  readSessionDevboxJobs,
  type PacketDevboxJobItem,
} from "../session-notify.js";
import { deriveSlotKeys } from "../slot-keys.js";
import {
  sessionFactSpecSchema,
  type SessionFactSpec,
} from "./session-facts-spec.js";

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
  /**
   * The fact is tied to a pull request that names the session: only then may a
   * pass stand after the two tries. A gate before any pull request may have
   * run on any commit, and a child session is the agent's own act.
   */
  bound?: boolean;
}

interface FactSession {
  id: string;
  userId: string;
  expectedOutputs: unknown;
  createdAt: Date | string;
}

/** A pull request that names the session, with the head its facts recorded. */
interface SessionPullRequest {
  pr: PullRequestRef;
  facts: DevLoopEventRowLike[];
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

/** The head a repo's newest snapshot saw a pull request on. */
export interface SnapshotHead {
  sha: string;
  /** When the producer read it (ms). */
  at: number;
}

/**
 * Pure: the required checks on the PR's newest commit, by THE rule a `pr:`
 * wait reads them with (`holdSettled`), over that commit's runs only: a green
 * on an older commit says nothing, and neither does one with a newer run going.
 * `rows`: its CI runs and its own facts, whose `headSha` (or, opened, `sha`)
 * is a head too. The newest commit is the one FIRST heard of last, not the one
 * reported on last: an old commit's run may end after the next push. (A branch
 * forced back to an earlier commit therefore stays unanswered until a new one.)
 * `seen`: a commit only the snapshot names, read after that, is the head and
 * has no checks yet; one the rows name already says nothing new (a snapshot may
 * be read just before a push it does not show).
 */
export function pullRequestChecks(
  pr: PullRequestRef,
  rows: readonly DevLoopEventRowLike[],
  seen: SnapshotHead | null = null
): PullRequestChecksFact {
  const started = (r: DevLoopEventRowLike) =>
    r.type === DEV_LOOP_EVENT_TYPES.ciStarted;
  const runs = rows
    .flatMap((row) => {
      const d = (row.data ?? {}) as Record<string, unknown>;
      const isRun =
        started(row) || row.type === DEV_LOOP_EVENT_TYPES.ciFinished;
      const sha = isRun
        ? d.sha
        : (d.headSha ??
          (row.type === DEV_LOOP_EVENT_TYPES.prOpened ? d.sha : null));
      return typeof sha === "string" &&
        (!isRun ||
          (ciRunCountsAsChecks(d.workflow) && devboxJobOf(d.workflow) === null))
        ? [{ row, sha, at: new Date(row.timestamp).getTime() }]
        : [];
    })
    // Newest first; at one instant the end of a run comes after its start.
    .sort(
      (a, b) => b.at - a.at || Number(started(a.row)) - Number(started(b.row))
    );
  const firstHeard = (sha: string) =>
    Math.min(...runs.filter((r) => sameCommit(r.sha, sha)).map((r) => r.at));
  let head: string | null = null;
  let headAt = -Infinity;
  for (const { sha } of runs) {
    const first = firstHeard(sha);
    if (first > headAt) [head, headAt] = [sha, first];
  }
  if (head === null) return { pr, head: null, green: null };
  const known = head;
  if (
    seen &&
    seen.at > headAt &&
    !runs.some((r) => sameCommit(r.sha, seen.sha))
  ) {
    return { pr, head: seen.sha, green: null };
  }
  const onHead = runs.filter((r) => sameCommit(r.sha, known)).map((r) => r.row);
  if (started(onHead[0]!)) return { pr, head, green: null };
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
    : {
        met: true,
        detail: `Recorded: ${said.join("; ")}.`,
        commits: about,
        bound: heads.length > 0,
      };
}

/**
 * Pure: did a negative control go red? A `<job>-neg` run whose GATE is red (a
 * run red for another reason tested nothing), beside its green `<job>` on the
 * pull request's HEAD, in the same repo and on ANOTHER commit (one commit both
 * green and red is a flaky test). It must have ended after that green: a
 * control of an earlier version says nothing about this one.
 */
export function negativeControlFact(
  jobs: readonly PacketDevboxJobItem[],
  checks: readonly PullRequestChecksFact[],
  job?: string
): SessionFactAnswer {
  const heads = checks.flatMap((c) =>
    c.head ? [{ repo: c.pr.repo, sha: c.head }] : []
  );
  if (heads.length === 0) {
    return {
      met: null,
      detail: "No pull request that names this session is recorded yet.",
    };
  }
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
    const positive = jobs.find(
      (j) =>
        j.job === base &&
        j.verdict === "passed" &&
        sameRepo(j.repo, neg.repo) &&
        heads.some((c) => onCommit(j, c))
    );
    if (!positive || onCommit(positive, neg) || neg.at < positive.at) continue;
    return {
      met: true,
      detail: `Recorded: ${neg.job} ended red on ${at(neg)}, ${base} green on ${at(positive)}.`,
      commits: [
        { repo: neg.repo, sha: neg.sha },
        { repo: positive.repo, sha: positive.sha },
      ],
      bound: true,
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
          "No red test run of a negative control, after its green job on the pull request's newest commit, is recorded yet.",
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
        bound: true,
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
    bound: true,
    detail: live
      ? `Recorded: a deploy contains ${names}.`
      : `Recorded: ${names} merged into the default branch.`,
  };
}

const PR_FACT_TYPES = [
  DEV_LOOP_EVENT_TYPES.prOpened,
  DEV_LOOP_EVENT_TYPES.prMerged,
  DEV_LOOP_EVENT_TYPES.prClosed,
];

/**
 * The pull requests whose NEWEST recorded body names the session (see the
 * header). Not the fact's `sessionId`: the pod may have stamped it from an
 * outcome (`sessionForDevLoopFact`). One closed unmerged counts only when
 * there is no other: it was replaced.
 */
async function readSessionPullRequests(
  session: FactSession,
  since: Date
): Promise<SessionPullRequest[]> {
  const mayRead = eventVisibleWhere({ userId: session.userId, roster: false });
  // The candidates: every PR one of whose recorded bodies holds the id.
  const holding = await readEvents({ types: PR_FACT_TYPES, since }, (ev) =>
    db
      .selectDistinct({ key: drizzleSql<string>`${devPrKeyOf(ev.c.data)}` })
      .from(ev.from)
      .where(
        and(
          ev.where,
          podRecordedWhere(ev.c.data),
          mayRead,
          drizzleSql`${ev.c.data}->>'body' ilike ${`%${session.id}%`}`
        )
      )
  );
  if (holding.length === 0) return [];
  const rows: DevLoopEventRowLike[] = await readEvents(
    { types: PR_FACT_TYPES, since },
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
            podRecordedWhere(ev.c.data),
            mayRead,
            inArray(
              devPrKeyOf(ev.c.data),
              holding.map((h) => h.key)
            )
          )
        )
        .orderBy(desc(ev.c.timestamp))
  );
  const byPr = new Map<string, SessionPullRequest>();
  const body = new Map<string, string>();
  for (const row of rows) {
    const d = (row.data ?? {}) as Record<string, unknown>;
    if (typeof d.repo !== "string" || typeof d.number !== "number") continue;
    const pr = { repo: d.repo, number: d.number };
    const key = pullRequestKey(pr);
    const seen = byPr.get(key);
    if (seen) seen.facts.push(row);
    else byPr.set(key, { pr, facts: [row] });
    if (!body.has(key) && typeof d.body === "string") body.set(key, d.body);
  }
  const named = [...byPr].flatMap(([key, p]) =>
    podSessionIdFromBody(body.get(key)) === session.id.toLowerCase() ? [p] : []
  );
  const live = named.filter(
    (p) => p.facts[0]!.type !== DEV_LOOP_EVENT_TYPES.prClosed
  );
  return live.length > 0 ? live : named;
}

/** The one the check's output points at, among the session's own; else all. */
function narrowTo(
  prs: readonly SessionPullRequest[],
  expectedOutputs: unknown,
  outputKey: string | undefined
): SessionPullRequest[] {
  if (!outputKey) return [...prs];
  const slots = Array.isArray(expectedOutputs)
    ? (expectedOutputs as ExpectedOutput[])
    : [];
  const keys = deriveSlotKeys(slots);
  const wanted = sessionPullRequestRefs(
    slots.filter((_, i) => keys[i] === outputKey)
  ).map(pullRequestKey);
  // An output that points at no pull request (a document) narrows nothing.
  return wanted.length === 0
    ? [...prs]
    : prs.filter((p) => wanted.includes(pullRequestKey(p.pr)));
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

/** The pull request's head in its repo's newest recorded snapshot, if open there. */
async function readSnapshotHead(
  pr: PullRequestRef,
  userId: string,
  since: Date
): Promise<SnapshotHead | null> {
  const [row] = await readEvents(
    { types: [DEV_LOOP_EVENT_TYPES.repoSnapshot], since },
    (ev) =>
      db
        .select({
          observedAt: drizzleSql<unknown>`${ev.c.data}->>'observedAt'`,
          prs: drizzleSql<unknown>`${ev.c.data}->'prs'`,
        })
        .from(ev.from)
        .where(
          and(
            ev.where,
            drizzleSql`lower(${ev.c.data}->>'repo') = ${pr.repo.toLowerCase()}`,
            podRecordedWhere(ev.c.data),
            eventVisibleWhere({ userId, roster: false })
          )
        )
        .orderBy(desc(ev.c.timestamp))
        .limit(1)
  );
  const at = Date.parse(String(row?.observedAt));
  const open = Array.isArray(row?.prs)
    ? (row.prs as Array<{ number?: unknown; headSha?: unknown }>)
    : [];
  const sha = open.find((p) => p?.number === pr.number)?.headSha;
  return typeof sha === "string" && Number.isFinite(at) ? { sha, at } : null;
}

/**
 * The sessions a finished run or a deploy is about, to read their checks
 * again; `null` for any other fact (a merge's are the ones it swept).
 */
export async function sessionsOfFact(fact: {
  eventType: string;
  userId: string;
  data: Record<string, unknown>;
}): Promise<string[] | null> {
  const { data } = fact;
  if (fact.eventType === DEV_LOOP_EVENT_TYPES.deployed) {
    // The pod's own derivation (`sessionsInDeploy`), never the producer's.
    return Array.isArray(data.sessionIds)
      ? data.sessionIds.filter((id): id is string => typeof id === "string")
      : [];
  }
  if (fact.eventType !== DEV_LOOP_EVENT_TYPES.ciFinished) return null;
  const ids = new Set<string>();
  if (typeof data.sessionId === "string") ids.add(data.sessionId);
  if (typeof data.repo === "string" && typeof data.pr === "number") {
    for (const m of await resolvePullRequestSessions({
      userId: fact.userId,
      pr: { repo: data.repo, number: data.pr },
    })) {
      ids.add(m.sessionId);
    }
  }
  return [...ids];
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

  const since = prFactsSinceFor([session.createdAt]);
  const all = await readSessionPullRequests(session, since);
  const mine = narrowTo(all, session.expectedOutputs, criterion.outputKey);
  // An outcome's `ref` is the agent's to write, so it may choose WHICH of the
  // session's pull requests answers; it may never choose a smaller proof. A
  // narrowing that leaves one out cannot bind, and one that leaves all out
  // (a foreign `ref`) answers nothing.
  const narrowed = mine.length < all.length;
  if (narrowed && mine.length === 0) {
    return {
      met: null,
      detail:
        "The output this check points at names no pull request of this session.",
    };
  }
  const answer = await answerFrom(session, fact, job, mine, since);
  return narrowed && answer.bound ? { ...answer, bound: false } : answer;
}

async function answerFrom(
  session: FactSession,
  fact: SessionFactSpec["fact"],
  job: string | undefined,
  mine: SessionPullRequest[],
  since: Date
): Promise<SessionFactAnswer> {
  const prs = mine.map((p) => p.pr);
  if (prs.length === 0 && fact !== "gate" && fact !== "negative_control") {
    return {
      met: null,
      detail: "No pull request that names this session is recorded yet.",
    };
  }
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
  const checks = await Promise.all(
    mine.map(async ({ pr, facts }) =>
      pullRequestChecks(
        pr,
        [...facts, ...(await readPullRequestRuns(pr, session.userId, since))],
        await readSnapshotHead(pr, session.userId, since)
      )
    )
  );
  if (fact === "negative_control")
    return negativeControlFact(jobs, checks, job);
  return fact === "checks" ? checksFact(checks) : gateFact(jobs, checks, job);
}
