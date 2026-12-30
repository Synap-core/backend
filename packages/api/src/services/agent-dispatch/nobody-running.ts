/**
 * NOBODY IS RUNNING IT — a session handed to an agent that no run is working
 * reaches the person (wave "agent wake path", plan 822c8843; the wait kind
 * `agent_not_running`, ball: the person, `@synap-core/types/units`).
 *
 * THE rule, one place (read by the needs-you population,
 * `signals/permission-sessions.ts`, and by the session holder,
 * `focus-sessions/session-holder.ts`):
 *   a session that is `active`, HANDED to agents (`sessionHandedAgentsSql`:
 *   every roster agent that did not start it, the very rule orient's
 *   `handedToYou` reads, so the waker and the worker start exactly these),
 *   with no LIVE runner row of any of them on it (THE runner rule,
 *   `runnerLiveSql`; `session_runners`, 0497: a worker's run names its
 *   session) and no claim (a `running` playbook run) unless the runner
 *   ledger says its run died: an agent's claim stops counting once that
 *   agent has rows on the session, none live, and its newest said `ended` or
 *   was last seen longer ago than `WORK_CLOCK.quiet`; so a claimed run that
 *   died no longer hides that nobody runs it, while a claim made by a write
 *   (no runner row at all) still counts. And one
 *   of them a pull agent of the person that can take their work and is not
 *   paused (the latest handed such agent is named, and the session holder
 *   names that same one: `withNobodyRunning`), waits on the person:
 *     - at once when the agent cannot be woken (`wake.state` `cant_wake`:
 *       nothing on its computer can start it);
 *     - when it can be woken (`can_wake`), or reads `awake` through a runner
 *       (`how: "runner"`), once {@link NOBODY_RUNNING_AFTER_MS} passed since
 *       it was handed: the waker's lease (it polls well inside it) plus the
 *       live claim window (a started run calls the pod within it).
 *       Principled default, named so it can be overridden. A runner's stamp
 *       (`awake`) is when a process running the agent last called, and it
 *       outlives that process by `PULL_LIVE_WINDOW_MS`: it never says this
 *       SESSION is run. The live runner rows do (finding be72c0ea: a session
 *       handed to an agent stamped awake waited 13 minutes, the person told
 *       nothing). An agent `awake` through a runner that has a live runner
 *       row on ANY session is BUSY, not gone ({@link agentsWithLiveRun}): a
 *       worker runs one session at a time (`--max-parallel 1` by default)
 *       and takes the next one after, so nothing waits on the person.
 * Not when that agent's newest run on the session FINISHED since the hand
 * (`finishedSinceHanded`: it ended saying `done`): nobody runs it because the
 * work is done, and the person reviews it (`finished`, plan 25a50ba4 L2,
 * finding 78c71db2: a finished hand-back read "Agent not running").
 * Handed at: when the NAMED agent was last put on the roster,
 * `sessionHandedAtSql`, the very clock orient's `handedToYou` gives the
 * worker. Never the run's `holder.assignedAt`: that is when the RUN's holder
 * was named (its claim window; the holder may be the person or Synap AI, and
 * a run born on a session already handed hands nothing new), a fact about
 * the run, not about the hand.
 *
 * WHY IT CANNOT RUN (0557): the named agent's newest run on the session
 * carries a HELD cannot-run code (`session_runners.reason_code`, from its
 * end report or the pod's refusal of its GitHub pass) and was not replaced:
 * the row names that code ({@link cannotRunOfLastRun}), so Needs-you says the
 * vocabulary's line and its door instead of "Agent not running". A transient
 * code is never stored; one that reads back anyway names nothing.
 *
 * The agent's wake is THE wake rule's (`deriveAgentWake`, read through the
 * hand-off roster's derivation, `readAgentWakes`); nothing here re-derives
 * it. Only the candidates' handed agents are read, for the person whose
 * sessions are asked about, and the sessions only for the agents that could
 * be waiting. A failed read THROWS:
 * "nobody waits" and "could not tell" are different answers.
 *
 * SESSION-KIND-LENS-EXEMPT: returns needs-you `session-permission` signal inputs and holder facts (id, title, goal, since, agent), never a session row; lens `all` + kind `all` on purpose, as `permission-sessions.ts`.
 */

import {
  and,
  db,
  desc,
  drizzleSql,
  eq,
  focusSessions,
  focusSessionColumnSql,
  inArray,
  runnerIsRunSql,
  runnerLiveSql,
  sessionRunners,
  sessionHandedAgentsSql,
  sessionHandedAtSql,
  sessionHandedToAgentSql,
} from "@synap/database";
import { WORK_CLOCK } from "@synap-core/types/work-clock";
import type { AgentWake } from "@synap-core/types/agents";
import {
  heldCannotRunCode,
  type CannotRunCode,
} from "@synap-core/types/vocabulary";
import { WAKE_LEASE_MS } from "../computer-waker.js";
import { sessionListConditions } from "../focus-sessions/session-list-conditions.js";
import type { SessionSubject } from "../focus-sessions/session-subject-where.js";

/** How long a session handed to a wakeable agent waits for a run before the person is told. */
export const NOBODY_RUNNING_AFTER_MS = WAKE_LEASE_MS + WORK_CLOCK.live;

/**
 * How long an agent's run may go unheard before its claim stops counting,
 * when it has runner rows here and none is live: the quiet clock.
 */
const CLAIM_QUIET_SECONDS = WORK_CLOCK.quiet / 1000;

/** Candidate sessions read at most; past it the list is a floor (`truncated`). */
export const NOBODY_RUNNING_SCAN_LIMIT = 200;

/**
 * Since when the person has been waited on, or `null` when not (yet). Pure:
 * the caller already found no live runner and no claim still counted.
 */
export function nobodyRunningSince(p: {
  wake: AgentWake["state"];
  handedAt: Date | null;
  now: Date;
}): Date | null {
  if (p.wake === "cant_wake") return p.handedAt ?? p.now;
  // `can_wake`, or `awake` through a runner (`waitsOnPerson`): a run is due
  // as soon as either can start one.
  if (!p.handedAt) return null;
  const due = p.handedAt.getTime() + NOBODY_RUNNING_AFTER_MS;
  return p.now.getTime() >= due ? new Date(due) : null;
}

/**
 * Whether a session handed to this agent, with no live run of it and no
 * claim still counted, can wait on the person: a pull agent of the person
 * that can take their work and is not paused, whatever its wake, except
 * `awake` through something other than a runner (the pod itself, a
 * connector: those take the work, they leave no runner row to read). One
 * `awake` through a runner is then kept only when no run of it is live
 * anywhere ({@link agentsWithLiveRun}, read by the caller).
 */
export function waitsOnPerson(a: {
  reach: string;
  canTakeYourWork: boolean;
  paused: boolean;
  wake: Pick<AgentWake, "state" | "how">;
}): boolean {
  if (a.reach !== "pull" || !a.canTakeYourWork || a.paused) return false;
  return a.wake.state !== "awake" || a.wake.how === "runner";
}

/**
 * Which of these agents a run is on now, on ANY session: ONE grouped read of
 * the live runner rows (THE runner rule, `runnerLiveSql`). Read for the
 * agents `awake` through a runner only, by "nobody is running it" and by the
 * waker's list (`GET /computers/me/wakes`): such an agent with a live run is
 * busy, and its worker takes the next session when it is done. The ids come
 * from the person's own roster. THROWS on a failed read.
 */
export async function agentsWithLiveRun(
  agentUserIds: readonly string[],
  database: typeof db = db
): Promise<Set<string>> {
  if (agentUserIds.length === 0) return new Set();
  const rows = await database
    .select({ agentUserId: sessionRunners.agentUserId })
    .from(sessionRunners)
    .where(
      and(
        inArray(sessionRunners.agentUserId, [...agentUserIds]),
        runnerLiveSql(),
        runnerIsRunSql()
      )
    )
    .groupBy(sessionRunners.agentUserId);
  return new Set(rows.flatMap((r) => (r.agentUserId ? [r.agentUserId] : [])));
}

/**
 * The named agent's newest run on the session FINISHED its work since it was
 * handed (plan 25a50ba4 L2, finding 78c71db2): its newest runner row there
 * said `ended` with the verdict `done` (`RUN_VERDICTS`), was not replaced
 * (`fenced_at`), and its last word (seen, or its end report) came at or
 * after the hand. Nobody runs it
 * because the work is done: the person reviews it, never "Agent not
 * running". A newer hand (the person handed it again) is a new run owed.
 * Pure.
 */
export function finishedSinceHanded(
  lastRun: {
    state?: unknown;
    verdict?: unknown;
    fenced?: unknown;
    at?: unknown;
  } | null,
  handedAt: Date | null
): Date | null {
  if (!lastRun || lastRun.state !== "ended" || lastRun.verdict !== "done")
    return null;
  if (lastRun.fenced === true) return null;
  const at =
    typeof lastRun.at === "string" || lastRun.at instanceof Date
      ? new Date(lastRun.at)
      : null;
  if (!at || !Number.isFinite(at.getTime())) return null;
  if (handedAt && at.getTime() < handedAt.getTime()) return null;
  return at;
}

/**
 * Why the named agent's newest run on the session cannot run (0557): its
 * held cannot-run code, when that run was not replaced (`fenced`). null =
 * none known, a transient or unknown code, or a replaced run. Pure.
 */
export function cannotRunOfLastRun(
  lastRun: { reasonCode?: unknown; fenced?: unknown } | null
): CannotRunCode | null {
  if (!lastRun || lastRun.fenced === true) return null;
  return heldCannotRunCode(lastRun.reasonCode);
}

/** One session nobody runs, as the needs-you row and the holder read it. */
export interface NobodyRunningSession {
  id: string;
  title: string | null;
  goal: string | null;
  projectId: string | null;
  workspaceId: string | null;
  /** The agent it was handed to. */
  agentUserId: string;
  agentName: string | null;
  /** Since when it waits on the person. */
  since: Date;
  /** Why its agent's newest run cannot run (0557, {@link cannotRunOfLastRun}); null = not known. */
  cannotRun: CannotRunCode | null;
}

/**
 * The person's sessions nobody runs, in the needs-you lenses. `sessionIds`
 * narrows to those sessions (the holder's read). THROWS on a failed read.
 *
 * `finished`: the sessions the rule would have named, whose named agent's
 * run FINISHED since the hand ({@link finishedSinceHanded}). They are not in
 * `sessions` (nobody runs them because the work is done); the needs-you read
 * draws them as ready to review.
 */
export async function listSessionsNobodyRuns(q: {
  userId: string;
  workspaceId?: string | null;
  projectId?: string;
  trackId?: string;
  sessionId?: string;
  sessionIds?: readonly string[];
  subject?: SessionSubject;
  database?: typeof db;
  now?: Date;
}): Promise<{
  sessions: NobodyRunningSession[];
  finished: NobodyRunningSession[];
  truncated: boolean;
}> {
  const now = q.now ?? new Date();
  const database = q.database ?? db;
  if (q.sessionIds && q.sessionIds.length === 0) {
    return { sessions: [], finished: [], truncated: false };
  }
  const conditions = sessionListConditions({
    userId: q.userId,
    scope: { workspaceLens: q.workspaceId, projectLens: q.projectId },
    status: "all",
    lens: "all",
    kind: "all",
    ...(q.trackId ? { trackId: q.trackId } : {}),
    ...(q.subject ? { subject: q.subject } : {}),
    ...(q.sessionIds ? { ids: q.sessionIds } : {}),
  });
  if (q.sessionId) conditions.push(eq(focusSessions.id, q.sessionId));
  const handedAgents = sessionHandedAgentsSql();
  // 1. The candidates, with no roster read: active sessions HANDED to agents
  // (every roster agent that did not start the session itself: its own
  // session is its conversation's, not handed work), with no live run of any
  // of them and no claim still counted. Most reads stop here. The handed
  // test is HERE, before the limit: idle sessions agents started themselves
  // are common, and filtered after the limit they would fill it and hide a
  // session really handed (review of #1753).
  //
  // The subqueries name the session's columns QUALIFIED
  // (`focusSessionColumnSql`), never `${focusSessions.id}`: drizzle may print
  // a column unqualified (`"id"`), which inside a subquery resolves to the
  // INNER table (`pr.id`; `cm.channel_id = "channel_id"` is always true), so
  // every session read its agents' latest entry in ANY room and no run (live
  // pod, 9 Dec 2026: 1,377 memberships matched where 0 were the session's).
  const outer = focusSessionColumnSql;
  const candidates = await database
    .select({ id: focusSessions.id, handedTo: handedAgents })
    .from(focusSessions)
    .where(
      and(
        ...conditions,
        eq(focusSessions.status, "active"),
        drizzleSql`cardinality(${handedAgents}) > 0`,
        drizzleSql`NOT EXISTS (
          SELECT 1 FROM session_runners sr
          WHERE sr.session_id = ${outer(focusSessions.id)}
            AND ${runnerLiveSql("sr")}
            AND ${runnerIsRunSql("sr")}
            AND ${sessionHandedToAgentSql(drizzleSql`sr.agent_user_id`)})`,
        // A claim hides it unless the runner ledger says its run DIED. An
        // agent claims a run by waiting on the session (`stampSessionRunner`)
        // AND by writing to it (`reviveSessionForWrite`, no runner headers:
        // Cursor, claude.ai, an old CLI, a long edit), so no row is no
        // evidence. Died = the holder has rows on the session, none live,
        // and its newest one said `ended`, was replaced (fenced, 0510) or was
        // last seen longer ago than the quiet clock. A person's or Synap AI's
        // claim always counts.
        drizzleSql`NOT EXISTS (
          SELECT 1 FROM playbook_runs claim_pr
          WHERE claim_pr.session_id = ${outer(focusSessions.id)}
            AND claim_pr.status = 'running'
            AND (claim_pr.holder ->> 'kind' IS DISTINCT FROM 'agent'
              OR NOT EXISTS (
                SELECT 1 FROM session_runners claim_sr
                WHERE claim_sr.session_id = claim_pr.session_id
                  AND claim_sr.agent_user_id = claim_pr.holder ->> 'id'
                  AND ${runnerIsRunSql("claim_sr")})
              OR EXISTS (
                SELECT 1 FROM session_runners claim_sr
                WHERE claim_sr.session_id = claim_pr.session_id
                  AND claim_sr.agent_user_id = claim_pr.holder ->> 'id'
                  AND ${runnerLiveSql("claim_sr")}
                  AND ${runnerIsRunSql("claim_sr")})
              OR coalesce((
                SELECT claim_sr.state IS DISTINCT FROM 'ended'
                  AND claim_sr.fenced_at IS NULL
                  AND claim_sr.last_seen_at > now() - make_interval(secs => ${CLAIM_QUIET_SECONDS})
                FROM session_runners claim_sr
                WHERE claim_sr.session_id = claim_pr.session_id
                  AND claim_sr.agent_user_id = claim_pr.holder ->> 'id'
                  AND ${runnerIsRunSql("claim_sr")}
                ORDER BY claim_sr.last_seen_at DESC
                LIMIT 1), false)))`
      )
    )
    .orderBy(desc(focusSessions.updatedAt), desc(focusSessions.id))
    .limit(NOBODY_RUNNING_SCAN_LIMIT + 1);
  if (candidates.length === 0)
    return { sessions: [], finished: [], truncated: false };
  const truncatedScan = candidates.length > NOBODY_RUNNING_SCAN_LIMIT;
  const scanned = candidates.slice(0, NOBODY_RUNNING_SCAN_LIMIT);

  // 2. The agents that could be waiting on, by THE wake rule: the roster's
  // own derivation, read for the handed agents of these candidates only
  // (`readAgentWakes`), never the person's whole roster. Imported at call
  // time: the roster reads the agent-users router, which a static import
  // from here would close into a module cycle.
  const { readAgentWakes } = await import("./agents-for-handoff.js");
  const agentRows = await readAgentWakes(q.userId, [
    ...new Set(scanned.flatMap((c) => c.handedTo ?? [])),
  ]);
  const waiting = new Map(
    [...agentRows.values()]
      .filter(waitsOnPerson)
      .map((a) => [a.agentUserId, a] as const)
  );
  // An agent `awake` through a runner with a live run on ANY session is busy:
  // its worker takes these after. ONE grouped read, for those agents only.
  const busy = await agentsWithLiveRun(
    [...waiting.values()]
      .filter((a) => a.wake.state === "awake")
      .map((a) => a.agentUserId),
    database
  );
  for (const id of busy) waiting.delete(id);
  if (waiting.size === 0)
    return { sessions: [], finished: [], truncated: false };
  // The agent named: the latest handed one that could be waited on.
  const handed = scanned.flatMap((c) => {
    const a = (c.handedTo ?? []).find((id) => waiting.has(id));
    return a ? [{ id: c.id, agentUserId: a }] : [];
  });
  if (handed.length === 0)
    return { sessions: [], finished: [], truncated: truncatedScan };

  // When it was handed: when the NAMED agent was last put on the roster,
  // THE clock the worker reads (`sessionHandedAtSql`, orient's handedToYou),
  // each session's own agent read from one map, so the facts stay ONE read.
  // The session id is qualified: inside the rule's room subquery a bare
  // `"id"` would be `cm.id`.
  const namedAgent = drizzleSql<string>`(${JSON.stringify(
    Object.fromEntries(handed.map((c) => [c.id, c.agentUserId]))
  )}::jsonb ->> ${outer(focusSessions.id)}::text)`;
  const handedAt = sessionHandedAtSql(namedAgent);
  // The named agent's NEWEST run on the session, whatever it says: whether it
  // finished its work ({@link finishedSinceHanded}). Qualified ids, as above.
  // Its clock is its LAST WORD: the end report stamps `state_reported_at`,
  // not `last_seen_at` (`reportRunnerState`), so a run that said `done` after
  // its last call is dated by that end, never before a hand made in between.
  const lastWord = drizzleSql`greatest(last_sr.last_seen_at, last_sr.state_reported_at)`;
  const lastRun = drizzleSql<Record<string, unknown> | null>`(
    SELECT json_build_object(
      'state', last_sr.state,
      'verdict', last_sr.verdict,
      'fenced', last_sr.fenced_at IS NOT NULL,
      'reasonCode', last_sr.reason_code,
      'at', ${lastWord})
    FROM session_runners last_sr
    WHERE last_sr.session_id = ${outer(focusSessions.id)}
      AND last_sr.agent_user_id = ${namedAgent}
      AND ${runnerIsRunSql("last_sr")}
    ORDER BY ${lastWord} DESC
    LIMIT 1)`;

  // 3. The handed candidates' facts, in ONE read.
  const rows = await database
    .select({
      id: focusSessions.id,
      title: focusSessions.title,
      goal: focusSessions.goal,
      projectId: focusSessions.projectId,
      workspaceId: focusSessions.workspaceId,
      handedAt,
      lastRun,
    })
    .from(focusSessions)
    .where(
      inArray(
        focusSessions.id,
        handed.map((c) => c.id)
      )
    )
    .orderBy(desc(focusSessions.updatedAt), desc(focusSessions.id));
  const agentOf = new Map(
    handed.map((c) => [c.id, waiting.get(c.agentUserId)!])
  );

  const sessions: NobodyRunningSession[] = [];
  const finished: NobodyRunningSession[] = [];
  for (const r of rows) {
    const a = agentOf.get(r.id);
    if (!a) continue;
    const at = r.handedAt ? new Date(r.handedAt) : null;
    const handed = at && Number.isFinite(at.getTime()) ? at : null;
    const since = nobodyRunningSince({
      wake: a.wake.state,
      handedAt: handed,
      now,
    });
    if (!since) continue;
    const row = {
      id: r.id,
      title: r.title ?? null,
      goal: r.goal ?? null,
      projectId: r.projectId ?? null,
      workspaceId: r.workspaceId ?? null,
      agentUserId: a.agentUserId,
      agentName: a.name,
    };
    const done = finishedSinceHanded(r.lastRun, handed);
    if (done) finished.push({ ...row, since: done, cannotRun: null });
    else
      sessions.push({
        ...row,
        since,
        cannotRun: cannotRunOfLastRun(r.lastRun),
      });
  }
  return { sessions, finished, truncated: truncatedScan };
}
