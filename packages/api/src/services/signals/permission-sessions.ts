/**
 * SESSIONS WAITING FOR YOU AT THE TERMINAL (decision D-R1, founder
 * 2026-11-01) — the needs-you population a runner's terminal wait makes: one
 * row per session one of whose LIVE runners (0384, `session-runners.ts`) says
 * it waits on the person — a permission dialog (`needs_permission`) or a
 * question / a plan to accept (`needs_answer`; the cockpit plan's named
 * default, extending D-R1 which was worded "permission"). Which words and
 * which session statuses count is THE per-session rule's clause
 * (`waitsOnYouAtTerminal`, `@synap-core/types/units` — the one every row, project
 * tally and session header counts with, over `classifyRunnerWait`), derived
 * here from the one runner order and the one status list, never listed; so
 * the Inbox and a session's own header count one number
 * (`needs-you-one-rule.tripwire.test.ts`). Counted through the same rows as
 * every other item (`countNeedsYou`), never a second counter.
 * A session whose runners say both reads the more urgent word
 * (`RUNNER_STATE_ORDER`), as the session-level fold does.
 *
 * The population is the needs-you owner floor (`sessionListConditions`, the
 * same space / project / track / subject lenses): the person's own sessions,
 * work and runs alike. Unlike the review half, agent DRAFTS stay in (triage
 * lens `all`): a coding agent opens its own session (origin `agent`, never
 * accepted), and its dialog blocks it whether or not the person adopted the
 * work. Drafts out would hide every such session.
 * "Live" is THE runner rule (`runnerLiveSql`, @synap/database): a runner
 * gone quiet says nothing about now. A failed read THROWS (an empty
 * list would read as "nobody waits on you").
 *
 * A DROPPED DEPENDENCY is one more such wait (finding c556973e): an open
 * session waiting on a PR (`blocked_by` with `releaseOn`, backend#2158) that
 * was closed without merging cannot go on until the person re-plans (let the
 * dependency go, or wait on the work that retries it).
 * {@link listSessionsWithDroppedDependency} finds it; the row's wait kind is
 * `decide`.
 *
 * SESSION-KIND-LENS-EXEMPT: returns `session-permission` SIGNAL inputs (id, title, goal, since, project, space), never a session row; the population is sessionListConditions, with lens `all` + kind `all` on purpose (above).
 */
import {
  and,
  db,
  desc,
  drizzleSql,
  eq,
  focusSessions,
  inArray,
  links,
  liveLinkWhere,
  runnerLiveSql,
  sessionRunners,
  waits,
} from "@synap/database";
import {
  DEPENDENCY_LINK_TYPE,
  RELEASE_ON_KEY,
  droppedPrDependency,
  releaseOnOf,
} from "@synap-core/types/connections";
import {
  RUNNER_STATE_ORDER,
  runnerStateRank,
  waitsOnYouAtTerminal,
  type LiveRunnerState,
} from "@synap-core/types/units";
import {
  SESSION_STATUSES,
  isTerminalSessionStatus,
  type SessionStatus,
} from "../focus-sessions/session-statuses.js";
import {
  BLOCKED_BY_WAIT_ORIGIN,
  CLOSED_UNMERGED,
} from "../links/blocked-by-waits.js";
import { readDependencyFacts } from "../links/dependency-links.js";
import { sessionListConditions } from "../focus-sessions/session-list-conditions.js";
import type { SessionSubject } from "../focus-sessions/session-subject-where.js";
import type { PermissionSessionSignalInput } from "./needs-you-union.js";
import { readOpenBlocks } from "../focus-sessions/session-blocks.js";
import { blockLine, type SessionBlock } from "@synap-core/types/blocked";
import { heldCannotRunCode } from "@synap-core/types/vocabulary";
import { lastAgentLinesOfSessions } from "./open-question-sessions.js";
import {
  listSessionsNobodyRuns,
  type NobodyRunningSession,
} from "../agent-dispatch/nobody-running.js";

/** Sessions read at most; past it the count is a floor (`truncated`). */
export const PERMISSION_SCAN_LIMIT = 200;

/**
 * The runner words that put a session in needs-you: THE per-session clause
 * asked of each word of the one order (an active session), never a
 * hand-written list.
 */
export const TERMINAL_WAIT_STATES: readonly LiveRunnerState[] =
  RUNNER_STATE_ORDER.filter((state) =>
    waitsOnYouAtTerminal({ status: "active", runnerState: state })
  );

/**
 * The session statuses in which such a wait needs you: THE per-session clause
 * asked of every stored status, never `OPEN_SESSION_STATUSES` (which leaves
 * out `stale`, a status the rule counts: the row and the Inbox would disagree).
 */
export const TERMINAL_WAIT_SESSION_STATUSES: readonly SessionStatus[] =
  SESSION_STATUSES.filter((status) =>
    TERMINAL_WAIT_STATES.some((runnerState) =>
      waitsOnYouAtTerminal({ status, runnerState })
    )
  );

/**
 * One candidate row → its terminal-wait word when THE per-session clause
 * counts it, else `null`. The SQL only finds candidates; this decides.
 */
export function terminalWaitOf(row: {
  status: string;
  state: string | null;
}): LiveRunnerState | null {
  const state = TERMINAL_WAIT_STATES.find((s) => s === row.state);
  return state &&
    waitsOnYouAtTerminal({ status: row.status, runnerState: state })
    ? state
    : null;
}

export async function listSessionsWaitingForPermission(q: {
  userId: string;
  workspaceId?: string | null;
  projectId?: string;
  trackId?: string;
  sessionId?: string;
  subject?: SessionSubject;
  database?: typeof db;
}): Promise<{ sessions: PermissionSessionSignalInput[]; truncated: boolean }> {
  const database = q.database ?? db;
  const conditions = sessionListConditions({
    userId: q.userId,
    scope: { workspaceLens: q.workspaceId, projectLens: q.projectId },
    status: "all",
    lens: "all",
    kind: "all",
    ...(q.trackId ? { trackId: q.trackId } : {}),
    ...(q.subject ? { subject: q.subject } : {}),
  });
  if (q.sessionId)
    conditions.push(drizzleSql`${focusSessions.id} = ${q.sessionId}`);
  // FROM the runners, not the sessions: the live terminal-wait rows are few,
  // so the read starts there (one grouped scan) and joins the sessions that
  // pass the floor, instead of one correlated subquery per open session.
  // Grouped by (session, word): a session whose runners say both comes back
  // once per word and is folded below. `since`: when its longest-waiting live
  // runner entered that word, the row's age.
  const waiting = database
    .select({
      sessionId: sessionRunners.sessionId,
      state: sessionRunners.state,
      since: drizzleSql<
        Date | string
      >`min(coalesce(${sessionRunners.stateSince}, ${sessionRunners.lastSeenAt}))`.as(
        "since"
      ),
    })
    .from(sessionRunners)
    .where(
      and(
        inArray(sessionRunners.state, [...TERMINAL_WAIT_STATES]),
        runnerLiveSql()
      )
    )
    .groupBy(sessionRunners.sessionId, sessionRunners.state)
    .as("waiting");
  const rows = await database
    .select({
      id: focusSessions.id,
      title: focusSessions.title,
      goal: focusSessions.goal,
      status: focusSessions.status,
      projectId: focusSessions.projectId,
      workspaceId: focusSessions.workspaceId,
      state: waiting.state,
      since: waiting.since,
    })
    .from(waiting)
    .innerJoin(focusSessions, eq(focusSessions.id, waiting.sessionId))
    .where(
      and(
        ...conditions,
        inArray(focusSessions.status, [...TERMINAL_WAIT_SESSION_STATUSES])
      )
    )
    .orderBy(desc(focusSessions.updatedAt), desc(focusSessions.id))
    // At most one row per word per session: enough rows for one more
    // session than the scan keeps.
    .limit((PERMISSION_SCAN_LIMIT + 1) * TERMINAL_WAIT_STATES.length);
  // One row per session, its most urgent word (the order rows came in kept).
  const bySession = new Map<string, (typeof rows)[number]>();
  for (const r of rows) {
    const held = bySession.get(r.id);
    if (!held || runnerStateRank(r.state) < runnerStateRank(held.state)) {
      bySession.set(r.id, r);
    }
  }
  const folded = [...bySession.values()];
  const truncated = folded.length > PERMISSION_SCAN_LIMIT;
  const sessions = folded
    .slice(0, PERMISSION_SCAN_LIMIT)
    // THE per-session clause decides; the SQL only found the candidates.
    .flatMap((r) => {
      const state = terminalWaitOf(r);
      if (!state) return [];
      return [
        {
          id: r.id,
          title: r.title ?? null,
          goal: r.goal ?? null,
          runnerState: state,
          since: new Date(r.since as Date | string),
          projectId: r.projectId ?? null,
          workspaceId: r.workspaceId ?? null,
        },
      ];
    });
  return { sessions, truncated };
}

/** The session statuses a dropped dependency holds: every one not ended. */
const DROPPED_DEPENDENCY_SESSION_STATUSES: readonly SessionStatus[] =
  SESSION_STATUSES.filter((status) => !isTerminalSessionStatus(status));

/**
 * The open sessions whose dependency was DROPPED: a `blocked_by` link that
 * a PR's merge releases, and that PR was closed without merging (finding
 * c556973e). The SQL starts from the few: live PR-released links of open
 * sessions in the needs-you floor whose own Wait ended `closed_unmerged`
 * (`blocked-by-waits.ts`, on `idx_waits_subject`), with when it ended (the
 * row's age). THE dependency rule then decides (`readDependencyFacts` →
 * `droppedPrDependency`), the same read a session row's
 * `unitFacts.droppedDependency` asks; it runs only when a PR closed. A
 * failed read THROWS.
 */
export async function listSessionsWithDroppedDependency(
  q: Parameters<typeof listSessionsWaitingForPermission>[0]
): Promise<{ sessions: PermissionSessionSignalInput[]; truncated: boolean }> {
  const database = q.database ?? db;
  const conditions = sessionListConditions({
    userId: q.userId,
    scope: { workspaceLens: q.workspaceId, projectLens: q.projectId },
    status: "all",
    lens: "all",
    kind: "all",
    ...(q.trackId ? { trackId: q.trackId } : {}),
    ...(q.subject ? { subject: q.subject } : {}),
  });
  if (q.sessionId)
    conditions.push(drizzleSql`${focusSessions.id} = ${q.sessionId}`);
  const rows = await database
    .select({
      sessionId: focusSessions.id,
      title: focusSessions.title,
      goal: focusSessions.goal,
      projectId: focusSessions.projectId,
      workspaceId: focusSessions.workspaceId,
      toType: links.toType,
      toId: links.toId,
      metadata: links.metadata,
      // When its Wait ended: the PR's close as the pod recorded it.
      closedAt: drizzleSql<
        Date | string
      >`coalesce(${waits.settledAt}, ${waits.updatedAt})`,
    })
    .from(focusSessions)
    .innerJoin(
      links,
      and(
        eq(links.fromId, drizzleSql`${focusSessions.id}::text`),
        eq(links.fromType, "session"),
        eq(links.linkType, DEPENDENCY_LINK_TYPE),
        liveLinkWhere(),
        drizzleSql`(${links.metadata} ->> ${RELEASE_ON_KEY}) IS NOT NULL`
      )
    )
    .innerJoin(
      waits,
      and(
        eq(waits.subjectType, "link"),
        eq(waits.subjectId, drizzleSql`${links.id}::text`),
        eq(waits.origin, BLOCKED_BY_WAIT_ORIGIN),
        eq(waits.outcomeCode, CLOSED_UNMERGED)
      )
    )
    .where(
      and(
        ...conditions,
        inArray(focusSessions.status, [...DROPPED_DEPENDENCY_SESSION_STATUSES])
      )
    )
    .orderBy(desc(focusSessions.updatedAt), desc(focusSessions.id))
    .limit(PERMISSION_SCAN_LIMIT + 1);
  const truncated = rows.length > PERMISSION_SCAN_LIMIT;
  const closed = rows.slice(0, PERMISSION_SCAN_LIMIT);
  if (closed.length === 0) return { sessions: [], truncated };
  const ids = [...new Set(closed.map((r) => r.sessionId))];
  // THE rule decides, as it does for the session's own row.
  const facts = await readDependencyFacts(
    ids.map((id) => ({ kind: "session", id })),
    q.userId
  );
  const sessions = ids.flatMap((id): PermissionSessionSignalInput[] => {
    const dropped = droppedPrDependency(
      facts.get(`session:${id}`)?.blockers ?? []
    );
    if (!dropped) return [];
    // Its closed link: the row's session words and the PR's close time.
    const edge = closed.find(
      (r) =>
        r.sessionId === id &&
        r.toType === dropped.kind &&
        r.toId === dropped.id &&
        releaseOnOf(r.metadata) === dropped.releaseOn
    );
    if (!edge) return [];
    return [
      {
        id,
        title: edge.title ?? null,
        goal: edge.goal ?? null,
        runnerState: null,
        droppedDependency: {
          kind: dropped.kind,
          id: dropped.id,
          releaseOn: dropped.releaseOn,
        },
        since: new Date(edge.closedAt),
        projectId: edge.projectId ?? null,
        workspaceId: edge.workspaceId ?? null,
      },
    ];
  });
  return { sessions, truncated };
}

/** A block's reason can be a whole error: a card says this much of it. */
const BLOCK_WHY_MAX = 200;

function blockWhyText(block: SessionBlock): string {
  const t = blockLine(block, "en").replace(/\s+/g, " ").trim();
  return t.length > BLOCK_WHY_MAX
    ? `${t.slice(0, BLOCK_WHY_MAX - 1).trimEnd()}…`
    : t;
}

/**
 * The whole PERMISSION population of needs-you: the sessions waiting at the
 * terminal ({@link listSessionsWaitingForPermission}) and, beside them, the
 * sessions handed to an agent NOBODY RUNS (0497, `listSessionsNobodyRuns`:
 * wait kind `agent_not_running`, the person starts it or picks another
 * runner), or whose agent's run FINISHED since the hand (`finished`: ready
 * to review, never "Agent not running"; plan 25a50ba4 L2), and the
 * sessions whose dependency was dropped
 * ({@link listSessionsWithDroppedDependency}: the person re-plans). One row
 * per session: a terminal wait outranks the rest, then a dropped dependency
 * (re-plan before starting an agent on a broken plan). The reads run
 * together; a failed one THROWS. A session nobody runs also carries the fix
 * of its newest open block that has one and the sentence of its newest block,
 * read once for all of them; else, with no held cannot-run code, the last
 * line an agent wrote in its room.
 */
export async function listSessionsWaitingOnYouToRun(
  q: Parameters<typeof listSessionsWaitingForPermission>[0]
): Promise<{ sessions: PermissionSessionSignalInput[]; truncated: boolean }> {
  const [terminal, dropped, notRunning] = await Promise.all([
    listSessionsWaitingForPermission(q),
    listSessionsWithDroppedDependency(q),
    listSessionsNobodyRuns(q),
  ]);
  const drawn = new Set(terminal.sessions.map((r) => r.id));
  const replan = dropped.sessions.filter((r) => !drawn.has(r.id));
  for (const r of replan) drawn.add(r.id);
  // Newest first, so the first fix seen per session is the one kept.
  const blocks = await readOpenBlocks(
    notRunning.sessions.filter((r) => !drawn.has(r.id)).map((r) => r.id),
    q.database
  );
  const whys = new Map<string, string>();
  const fixes = new Map<string, NonNullable<(typeof blocks)[number]["fix"]>>();
  for (const b of blocks) {
    if (!whys.has(b.sessionId)) whys.set(b.sessionId, blockWhyText(b));
    if (b.fix && !fixes.has(b.sessionId)) fixes.set(b.sessionId, b.fix);
  }
  // Where neither a block nor a held code says why, the room's last word.
  const lines = await lastAgentLinesOfSessions(
    notRunning.sessions
      .filter(
        (r) =>
          !drawn.has(r.id) && !whys.has(r.id) && !heldCannotRunCode(r.cannotRun)
      )
      .map((r) => r.id),
    q.database
  );
  const authors = [...lines.values()].flatMap((l) =>
    l.agentUserId ? [l.agentUserId] : []
  );
  let names = new Map<string, string>();
  if (authors.length > 0) {
    const { participantDisplayNames } =
      await import("../tracks/track-participant-store.js");
    names = await participantDisplayNames(authors);
  }
  const lastLineOf = (sessionId: string) => {
    const line = lines.get(sessionId);
    if (!line) return undefined;
    const from = line.agentUserId ? names.get(line.agentUserId) : undefined;
    return { from: from ?? "the agent", text: line.text };
  };
  const handed = (
    r: NobodyRunningSession,
    by: "notRunning" | "finished"
  ): PermissionSessionSignalInput => {
    const agent = { agentUserId: r.agentUserId, agentName: r.agentName };
    return {
      id: r.id,
      title: r.title,
      goal: r.goal,
      runnerState: null,
      ...(by === "finished"
        ? { finished: agent }
        : {
            notRunning: {
              ...agent,
              // Why its run cannot run (0557): the row says it, with its door.
              ...(r.cannotRun ? { cannotRun: r.cannotRun } : {}),
              ...(fixes.has(r.id) ? { blockFix: fixes.get(r.id) } : {}),
              ...(whys.has(r.id) ? { blockWhy: whys.get(r.id) } : {}),
              ...(lines.has(r.id) ? { lastLine: lastLineOf(r.id) } : {}),
            },
          }),
      since: r.since,
      projectId: r.projectId,
      workspaceId: r.workspaceId,
    };
  };
  return {
    sessions: [
      ...terminal.sessions,
      ...replan,
      ...notRunning.sessions
        .filter((r) => !drawn.has(r.id))
        .map((r) => handed(r, "notRunning")),
      ...(notRunning.finished ?? [])
        .filter((r) => !drawn.has(r.id))
        .map((r) => handed(r, "finished")),
    ],
    truncated: terminal.truncated || dropped.truncated || notRunning.truncated,
  };
}
