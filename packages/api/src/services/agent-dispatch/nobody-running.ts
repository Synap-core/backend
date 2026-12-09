/**
 * NOBODY IS RUNNING IT — a session handed to an agent that no run is working
 * reaches the person (wave "agent wake path", plan 822c8843; the wait kind
 * `agent_not_running`, ball: the person, `@synap-core/types/units`).
 *
 * THE rule, one place (read by the needs-you population,
 * `signals/permission-sessions.ts`, and by the session holder,
 * `focus-sessions/session-holder.ts`):
 *   a session that is `active`, whose LAST roster agent (the one it was handed
 *   to) is a pull agent of the person that can take their work and is not
 *   paused, that the agent did not start itself, with no LIVE runner row of
 *   that agent on it (`session_runners`, 0497: a worker's run names its
 *   session) and no claimed run (`playbook_runs` `running`), waits on the
 *   person:
 *     - at once when the agent cannot be woken (`wake.state` `cant_wake`:
 *       nothing on its computer can start it);
 *     - when it can be woken (`can_wake`), once {@link NOBODY_RUNNING_AFTER_MS}
 *       passed since it was handed: the waker's lease (it polls well inside
 *       it) plus the live claim window (a started run calls the pod within
 *       it). Principled default, named so it can be overridden;
 *     - never while a runner serves the agent (`awake`): that runner takes it.
 * Handed at: the run's `holder.assignedAt`, else the session's start.
 *
 * The agent's wake is THE wake rule's (`deriveAgentWake`, read through the
 * hand-off roster `readAgentsForHandoff`); nothing here re-derives it. The
 * roster is read only for the person whose sessions are asked about, and the
 * sessions only for the agents that could be waiting. A failed read THROWS:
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
  inArray,
  not,
  sessionStartedByAgentSql,
} from "@synap/database";
import { WORK_CLOCK } from "@synap-core/types/work-clock";
import type { AgentWake } from "@synap-core/types/agents";
import { WAKE_LEASE_MS } from "../computer-waker.js";
import { RUNNER_LIVE_WINDOW_SECONDS } from "../focus-sessions/session-runners.js";
import { sessionListConditions } from "../focus-sessions/session-list-conditions.js";
import type { SessionSubject } from "../focus-sessions/session-subject-where.js";

/** How long a session handed to a wakeable agent waits for a run before the person is told. */
export const NOBODY_RUNNING_AFTER_MS = WAKE_LEASE_MS + WORK_CLOCK.live;

/** Candidate sessions read at most; past it the list is a floor (`truncated`). */
export const NOBODY_RUNNING_SCAN_LIMIT = 200;

/**
 * Since when the person has been waited on, or `null` when not (yet). Pure:
 * the caller already found no live runner and no claim.
 */
export function nobodyRunningSince(p: {
  wake: AgentWake["state"];
  handedAt: Date | null;
  now: Date;
}): Date | null {
  if (p.wake === "cant_wake") return p.handedAt ?? p.now;
  if (p.wake !== "can_wake" || !p.handedAt) return null;
  const due = p.handedAt.getTime() + NOBODY_RUNNING_AFTER_MS;
  return p.now.getTime() >= due ? new Date(due) : null;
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
}

/**
 * The person's sessions nobody runs, in the needs-you lenses. `sessionIds`
 * narrows to those sessions (the holder's read). THROWS on a failed read.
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
}): Promise<{ sessions: NobodyRunningSession[]; truncated: boolean }> {
  const now = q.now ?? new Date();
  const database = q.database ?? db;
  if (q.sessionIds && q.sessionIds.length === 0) {
    return { sessions: [], truncated: false };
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
  const lastAgent = drizzleSql`${focusSessions.agentIds}[array_upper(${focusSessions.agentIds}, 1)]`;
  // 1. The candidates, with no roster read: active sessions handed to an
  // agent with no live run of it and no claimed run. Most reads stop here.
  const candidates = await database
    .select({ id: focusSessions.id })
    .from(focusSessions)
    .where(
      and(
        ...conditions,
        eq(focusSessions.status, "active"),
        drizzleSql`${lastAgent} IS NOT NULL`,
        drizzleSql`NOT EXISTS (
          SELECT 1 FROM session_runners sr
          WHERE sr.session_id = ${focusSessions.id}
            AND sr.agent_user_id = ${lastAgent}
            AND sr.state IS DISTINCT FROM 'ended'
            AND sr.last_seen_at > now() - make_interval(secs => ${RUNNER_LIVE_WINDOW_SECONDS}))`,
        drizzleSql`NOT EXISTS (
          SELECT 1 FROM playbook_runs pr
          WHERE pr.session_id = ${focusSessions.id}
            AND pr.status = 'running')`
      )
    )
    .orderBy(desc(focusSessions.updatedAt), desc(focusSessions.id))
    .limit(NOBODY_RUNNING_SCAN_LIMIT + 1);
  if (candidates.length === 0) return { sessions: [], truncated: false };
  const truncatedScan = candidates.length > NOBODY_RUNNING_SCAN_LIMIT;
  const ids = candidates.slice(0, NOBODY_RUNNING_SCAN_LIMIT).map((c) => c.id);

  // 2. The agents that could be waiting on, by THE wake rule. Imported at
  // call time: the roster reads the agent-users router, which a static
  // import from here would close into a module cycle.
  const { readAgentsForHandoff } = await import("./agents-for-handoff.js");
  const roster = await readAgentsForHandoff(q.userId);
  const waiting = roster.agents.filter(
    (a) =>
      a.reach === "pull" &&
      a.canTakeYourWork &&
      !a.paused &&
      (a.wake.state === "cant_wake" || a.wake.state === "can_wake")
  );
  if (waiting.length === 0) return { sessions: [], truncated: false };

  // The run of the session, newest first: when it was handed.
  const handedAt = drizzleSql<Date | string | null>`coalesce(
    (SELECT (pr.holder ->> 'assignedAt')::timestamptz FROM playbook_runs pr
      WHERE pr.session_id = ${focusSessions.id}
      ORDER BY pr.started_at DESC NULLS LAST LIMIT 1),
    ${focusSessions.startedAt}, ${focusSessions.createdAt})`;

  // 3. Per waiting agent, the candidates handed to it that it did not start.
  const perAgent = await Promise.all(
    waiting.map((a) =>
      database
        .select({
          id: focusSessions.id,
          title: focusSessions.title,
          goal: focusSessions.goal,
          projectId: focusSessions.projectId,
          workspaceId: focusSessions.workspaceId,
          handedAt,
        })
        .from(focusSessions)
        .where(
          and(
            inArray(focusSessions.id, ids),
            // Handed to THIS agent: the last id on the roster.
            drizzleSql`${lastAgent} = ${a.agentUserId}`,
            // Its own session is its conversation's, not handed work.
            not(sessionStartedByAgentSql(a.agentUserId))
          )
        )
        .orderBy(desc(focusSessions.updatedAt), desc(focusSessions.id))
        .then((rows) => ({ a, rows }))
    )
  );

  const sessions: NobodyRunningSession[] = [];
  for (const { a, rows } of perAgent) {
    for (const r of rows) {
      const at = r.handedAt ? new Date(r.handedAt) : null;
      const since = nobodyRunningSince({
        wake: a.wake.state,
        handedAt: at && Number.isFinite(at.getTime()) ? at : null,
        now,
      });
      if (!since) continue;
      sessions.push({
        id: r.id,
        title: r.title ?? null,
        goal: r.goal ?? null,
        projectId: r.projectId ?? null,
        workspaceId: r.workspaceId ?? null,
        agentUserId: a.agentUserId,
        agentName: a.name,
        since,
      });
    }
  }
  return { sessions, truncated: truncatedScan };
}
