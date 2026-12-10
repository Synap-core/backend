/**
 * THE runner liveness rule (0342, 0384, 0497): a `session_runners` row is LIVE
 * while it was seen within {@link RUNNER_LIVE_WINDOW_SECONDS} and did not say
 * `ended`. One rule for "a run works this session now", read by every door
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

/**
 * How long after its last stamp a runner still reads as live. A watcher that
 * keeps re-waiting is stamped every minute (`RUNNER_STAMP_INTERVAL_SECONDS`),
 * a worker's run by its worker's heartbeat every minute; one 90-second wait
 * (the max) plus the gap before the next fits inside this.
 */
export const RUNNER_LIVE_WINDOW_SECONDS = 150;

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
  return drizzleSql<boolean>`(${r}.state IS DISTINCT FROM 'ended' AND ${r}.last_seen_at > ${at} - make_interval(secs => ${RUNNER_LIVE_WINDOW_SECONDS}))`;
}
