/**
 * WHICH AGENT STARTED a session — a stored fact, never the roster's order.
 *
 * The agent that starts a session is put on its roster (`createFocusSession`,
 * `openRunSession`, an agent's playbook run), so `agentIds` alone cannot tell
 * work handed to an agent from work it started itself. Orient's `handedToYou`
 * needs exactly that difference (plan v2 S8, "computers and adjuncts"): a
 * worker sharing an identity with an interactive session must not launch on
 * every session the interactive one starts.
 *
 * Every door that seeds the roster with its ACTING agent stamps
 * `metadata.startedByAgentId`. A session stamped before this existed has no
 * stamp; for it the client key the start was made with
 * (`metadata.clientKey`, `clientKeyForApiKey`) still names the agent when it is
 * `agent:<id>` or one of that agent's keys (`key:<apiKeyId>…`). A session with
 * neither reads as handed, which is what every reader did before.
 */
import { sql as drizzleSql, type SQL } from "drizzle-orm";
import { focusSessions } from "../schema/focus-sessions.js";
import { uuidFromTextSql } from "./uuid-from-text.js";

/**
 * A `focus_sessions` column, ALWAYS qualified by its table. Drizzle prints a
 * bare column unqualified (`"metadata"`) when it is a top-level chunk of a
 * single-table select's field, and inside a subquery that name resolves to
 * the INNER table first (live pod, 9 Dec 2026: `cm.channel_id =
 * "channel_id"` matched every room). Every session column these rules embed
 * in a subquery goes through here.
 */
export function focusSessionColumnSql(column: { name: string }): SQL {
  return drizzleSql`${focusSessions}.${drizzleSql.identifier(column.name)}`;
}

/** `focus_sessions.metadata` key: the agent user that started the session. */
export const SESSION_STARTED_BY_AGENT_KEY = "startedByAgentId";

/** The metadata stamp for a session `agentUserId` starts (`{}` for a person). */
export function startedByAgentPatch(
  agentUserId: string | null | undefined
): Record<string, string> {
  return agentUserId ? { [SESSION_STARTED_BY_AGENT_KEY]: agentUserId } : {};
}

/**
 * SQL boolean, never NULL: `agentUserId` started the `focus_sessions` row in
 * scope. A row with no stamp and no client key is `false` (not NULL), so a
 * `NOT (…)` over it keeps the row. `agentUserId` is an id, or a SQL text
 * expression over the row (e.g. each of its roster agents), so one scan can
 * ask it of every row's own agents. The key a client key names is probed by
 * its primary key (`uuidFromTextSql`): it runs per row, before a scan's limit.
 */
export function sessionStartedByAgentSql(agentUserId: string | SQL): SQL {
  const meta = focusSessionColumnSql(focusSessions.metadata);
  const agentClientKey =
    typeof agentUserId === "string"
      ? drizzleSql`${`agent:${agentUserId}`}`
      : drizzleSql`('agent:' || ${agentUserId})`;
  return drizzleSql`coalesce((
    ${meta} ->> ${SESSION_STARTED_BY_AGENT_KEY} = ${agentUserId}
    OR (
      ${meta} ->> ${SESSION_STARTED_BY_AGENT_KEY} IS NULL
      AND (
        ${meta} ->> 'clientKey' = ${agentClientKey}
        OR EXISTS (
          SELECT 1 FROM api_keys sb_k
          WHERE sb_k.id = ${uuidFromTextSql(drizzleSql`split_part(split_part(${meta} ->> 'clientKey', '|', 1), 'key:', 2)`)}
            AND sb_k.user_id = ${agentUserId}
        )
      )
    )
  ), false)`;
}

/**
 * SQL boolean, never NULL: the session in scope is HANDED to `agentUserId` —
 * the agent is on its roster and did not start it. THE one rule for "handed
 * to", read by orient's `handedToYou` (what a worker and the waker start) and
 * by "nobody is running it" (`agent-dispatch/nobody-running.ts`), so the
 * person is never told nobody runs a session a worker is in fact running.
 *
 * EVERY agent on the roster is handed the session, not only the last one: a
 * hand-off APPENDS an agent (the one roster door, `attachSessionAgent`) and
 * takes no one off, and each handed agent's worker picks the session up. A
 * removal (`removeAgentId`) takes exactly that agent's hand away; the others
 * were handed it all along.
 */
export function sessionHandedToAgentSql(agentUserId: string | SQL): SQL {
  return drizzleSql`(${agentUserId} = ANY(${focusSessionColumnSql(focusSessions.agentIds)}) AND NOT ${sessionStartedByAgentSql(agentUserId)})`;
}

/**
 * SQL text[]: every agent the session in scope is handed to
 * ({@link sessionHandedToAgentSql}), the latest on the roster first. Empty,
 * never NULL, when it is handed to none.
 */
export function sessionHandedAgentsSql(): SQL<string[]> {
  return drizzleSql<string[]>`ARRAY(
    SELECT handed.agent_id
    FROM unnest(${focusSessionColumnSql(focusSessions.agentIds)}) WITH ORDINALITY AS handed(agent_id, pos)
    WHERE ${sessionHandedToAgentSql(drizzleSql`handed.agent_id`)}
    ORDER BY handed.pos DESC)`;
}

/**
 * `focus_sessions.metadata` key: per agent, when it was last ADDED to the
 * session's roster (`{ [agentUserId]: ISO }`). Written only where an agent
 * joins the roster: the one append door (`attachSessionAgent`) and a
 * wholesale roster replace that brings a NEW agent (`writeSessionPatch`). A
 * roster patch that keeps the agent (another agent removed, a reorder, a set
 * that already held it) never moves it.
 */
export const SESSION_HANDED_AT_KEY = "handedAt";

/**
 * SQL jsonb: the session's metadata with each of `agentUserIds` marked handed
 * now ({@link SESSION_HANDED_AT_KEY}), every other key kept. For an UPDATE's
 * `metadata` on `focus_sessions`.
 */
export function markHandedAtSql(agentUserIds: readonly string[]): SQL {
  const meta = focusSessionColumnSql(focusSessions.metadata);
  if (agentUserIds.length === 0) return drizzleSql`${meta}`;
  const marks = drizzleSql.join(
    agentUserIds.map((id) => drizzleSql`${id}::text, to_jsonb(now())`),
    drizzleSql`, `
  );
  return drizzleSql`(coalesce(${meta}, '{}'::jsonb) || jsonb_build_object(${SESSION_HANDED_AT_KEY}::text, coalesce(${meta} -> ${SESSION_HANDED_AT_KEY}::text, '{}'::jsonb) || jsonb_build_object(${marks})))`;
}

/**
 * SQL timestamptz: when `agentUserId` was last put on the session in scope's
 * roster. The latest of its mark ({@link SESSION_HANDED_AT_KEY}), its entry
 * in the session's room (`attachSessionAgent` enrolls it there in the same
 * transaction: the trace of a hand made before the mark existed; a room
 * member row is kept when the agent leaves, so it never moves on a re-add)
 * and the session's start (a session it was put on when it began).
 * `agentUserId` may be SQL text (parenthesised) naming a different agent per
 * row, as nobody-running reads each session's named agent in one select.
 * Read by orient's `handedToYou` (the worker) and nobody-running (the
 * person): one clock for both.
 */
export function sessionHandedAtSql(
  agentUserId: string | SQL<string>
): SQL<Date | string> {
  return drizzleSql<Date | string>`greatest(
    (${focusSessionColumnSql(focusSessions.metadata)} -> ${SESSION_HANDED_AT_KEY}::text ->> ${agentUserId}::text)::timestamptz,
    (SELECT max(cm.created_at) FROM channel_members cm
      WHERE cm.channel_id = ${focusSessionColumnSql(focusSessions.channelId)}
        AND cm.member_id = ${agentUserId}::text),
    coalesce(${focusSessionColumnSql(focusSessions.startedAt)}, ${focusSessionColumnSql(focusSessions.createdAt)}))`;
}
