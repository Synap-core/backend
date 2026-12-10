/**
 * SQL: a step of the session whose id is `sessionId` WAITS — on a child run
 * (`waiting_child`, a step that IS a playbook), on tools being installed
 * (`waiting_tools`) or on the approval to start its agent's task
 * (`waiting_start`) — through its open `session_stage_runs` row (0422).
 *
 * A run or session in that state is waiting, not idle: the playbook-run
 * reaper and the session stale flip skip it (runner engine spec 7111934d,
 * risk 3). One rule, read by both reapers.
 */
import { sql as drizzleSql, type SQL } from "drizzle-orm";
import type { AnyPgColumn } from "drizzle-orm/pg-core";
import { runnerLiveSql } from "./runner-live.js";

export const WAITING_STAGE_RUN_STATUSES = [
  "waiting_child",
  "waiting_tools",
  // Starting its agent's provider task waits for the person's approval.
  "waiting_start",
] as const;

const WAITING_SQL_LIST = drizzleSql.raw(
  WAITING_STAGE_RUN_STATUSES.map((s) => `'${s}'`).join(", ")
);

export function stageRunWaitsWhere(sessionId: AnyPgColumn | SQL): SQL {
  return drizzleSql`EXISTS (
    SELECT 1 FROM session_stage_runs ssr
    WHERE ssr.session_id = ${sessionId}
      AND ssr.status IN (${WAITING_SQL_LIST})
  )`;
}

/**
 * SQL: the session whose id is `sessionId` has a step HANDED to an agent on a
 * computer (open `session_stage_runs` row, `running`, with `runner_agent_user_id`
 * and `computer_user_id`) AND that agent works it: a LIVE runner row of that
 * agent on that session (THE runner rule, `runnerLiveSql`). While true the
 * playbook-run reaper does not count the run as quiet. A key used by another
 * conversation on the same identity is not a run working the step; once no
 * run of the agent is live there, the run's own window applies.
 */
export function stageRunAgentLiveWhere(sessionId: AnyPgColumn | SQL): SQL {
  return drizzleSql`EXISTS (
    SELECT 1 FROM session_stage_runs ssr
    WHERE ssr.session_id = ${sessionId}
      AND ssr.status = 'running'
      AND ssr.ended_at IS NULL
      AND ssr.runner_agent_user_id IS NOT NULL
      AND ssr.computer_user_id IS NOT NULL
      AND EXISTS (
        SELECT 1 FROM session_runners ssr_runner
        WHERE ssr_runner.session_id = ssr.session_id
          AND ssr_runner.agent_user_id = ssr.runner_agent_user_id
          AND ${runnerLiveSql("ssr_runner")}
      )
  )`;
}
