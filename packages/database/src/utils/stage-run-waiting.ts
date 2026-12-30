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
import { runnerIsRunSql, runnerLiveSql } from "./runner-live.js";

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
 * and `computer_user_id`) AND that agent works it:
 *   - a LIVE runner row of that agent on that session (THE runner rule,
 *     `runnerLiveSql`); or
 *   - the agent is reached by DISPATCH through a binding that can be used:
 *     exactly one LIVE `dispatched_via` edge (a rebind releases the old
 *     one, L7a), to a tool that exists, is an
 *     `external` / `external-agent` tool and is not inactive. Its provider
 *     works the step and writes no runner row. The SQL reading of
 *     `resolveAgentBinding`'s health (@synap/api `agent-binding.ts`, which
 *     the reaper cannot import), except its `malformed` config check. Held
 *     equal by `agent-binding-reaper-parity.pglite.test.ts` (@synap/api).
 * While true the playbook-run reaper does not count the run as quiet. A key
 * used by another conversation on the same identity is not a run working
 * the step. A run started by a CLI from before 0497 (no run headers, no
 * heartbeat) has no runner row: its run is judged by the run's own window.
 */
export function stageRunAgentLiveWhere(sessionId: AnyPgColumn | SQL): SQL {
  return drizzleSql`EXISTS (
    SELECT 1 FROM session_stage_runs ssr
    WHERE ssr.session_id = ${sessionId}
      AND ssr.status = 'running'
      AND ssr.ended_at IS NULL
      AND ssr.runner_agent_user_id IS NOT NULL
      AND ssr.computer_user_id IS NOT NULL
      AND (
        EXISTS (
          SELECT 1 FROM session_runners ssr_runner
          WHERE ssr_runner.session_id = ssr.session_id
            AND ssr_runner.agent_user_id = ssr.runner_agent_user_id
            AND ${runnerLiveSql("ssr_runner")}
            AND ${runnerIsRunSql("ssr_runner")}
        )
        OR (
          (SELECT count(*) FROM links ssr_bind
            WHERE ssr_bind.from_type = 'participant'
              AND ssr_bind.from_id = ssr.runner_agent_user_id
              AND ssr_bind.to_type = 'tool'
              AND ssr_bind.link_type = 'dispatched_via'
              AND ssr_bind.state = 'active'
              AND ssr_bind.replaced_by_link_id IS NULL) = 1
          AND EXISTS (
            SELECT 1 FROM links ssr_bind
            JOIN tools ssr_tool ON ssr_tool.id::text = ssr_bind.to_id
            WHERE ssr_bind.from_type = 'participant'
              AND ssr_bind.from_id = ssr.runner_agent_user_id
              AND ssr_bind.to_type = 'tool'
              AND ssr_bind.link_type = 'dispatched_via'
              AND ssr_bind.state = 'active'
              AND ssr_bind.replaced_by_link_id IS NULL
              AND ssr_tool.kind = 'external'
              AND ssr_tool.executor = 'external-agent'
              AND coalesce(nullif(ssr_tool.status, ''), 'active') = 'active'
          )
        )
      )
  )`;
}
