/**
 * THE runner liveness rule (0342, 0384, 0497, 0510): a `session_runners` row is
 * LIVE while it was seen within `RUNNER_LIVE_WINDOW_SECONDS` (the one window,
 * `@synap-core/types/units`), did not say `ended` and was not replaced (a
 * fenced run, 0510, is never live however recently it called). One rule for "a run works this session now", read by every door
 * that asks it: the runner loader and the state report
 * (`focus-sessions/session-runners.ts`), a conversation's sessions
 * (`conversation-changes.ts`), the terminal waits in needs-you
 * (`signals/permission-sessions.ts`), "nobody is running it"
 * (`agent-dispatch/nobody-running.ts`) and the playbook-run reaper's "a step's
 * agent works it" (`stageRunAgentLiveWhere`). Lives here so the reapers,
 * which cannot import @synap/api, read the same rule.
 *
 * Whether a WORKER serves an agent at all (`api_keys.worker_served_at`, the
 * hand-off roster's `nobodyRuns`, `agent-presence.ts`) is another fact on
 * another clock; a key's use (`api_keys.last_used_at`) is neither.
 */
import { sql as drizzleSql, type SQL } from "drizzle-orm";
import { RUNNER_LIVE_WINDOW_SECONDS } from "@synap-core/types/units";

/**
 * SQL boolean, never NULL: the `session_runners` row named `row` (a table
 * alias; default the table's own name) is live. Its columns are always
 * qualified by that name, so the rule means the same inside any subquery.
 * `now` pins the clock for a caller that reads at a given instant; else the
 * database's `now()`.
 */
export function runnerLiveSql(
  row = "session_runners",
  opts: { now?: Date } = {}
): SQL<boolean> {
  const r = drizzleSql.identifier(row);
  const at = opts.now
    ? drizzleSql`${opts.now.toISOString()}::timestamptz`
    : drizzleSql`now()`;
  return drizzleSql<boolean>`(${r}.state IS DISTINCT FROM 'ended' AND ${r}.fenced_at IS NULL AND ${r}.last_seen_at > ${at} - make_interval(secs => ${RUNNER_LIVE_WINDOW_SECONDS}))`;
}

/**
 * A row only SEEN working: a write by an agent's key that named no
 * conversation (`stampWritingRunner`). It carries the program and no
 * conversation, a pair no other door writes. It says who worked a session,
 * never that a process will take the work handed to that agent.
 */
export function isSeenOnlyRunner(row: {
  harness: string;
  conversationId: string;
}): boolean {
  return row.harness !== "" && row.conversationId === "";
}

/**
 * SQL boolean, the other side of {@link isSeenOnlyRunner}: the row is a RUN's.
 * Every read that decides a hand-off, a wake, a claim or "nobody is running
 * it" takes only these.
 */
export function runnerIsRunSql(row = "session_runners"): SQL<boolean> {
  const r = drizzleSql.identifier(row);
  return drizzleSql<boolean>`(${r}.harness = '' OR ${r}.conversation_id <> '')`;
}
