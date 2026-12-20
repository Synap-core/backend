/**
 * A run whose step is HANDED to an agent on a computer is not failed by the
 * 2-hour window while a run of that agent is LIVE on its session (THE runner
 * rule, `runnerLiveSql`: a `session_runners` row seen within the window and
 * not `ended`; finding 58b10b9a). A key of the agent used a minute ago is NOT
 * that (an interactive conversation on the same identity kept a dead run
 * "live" for hours: audit of 10 Dec 2026); a runner gone quiet or ended is
 * not either. A run with no agent step fails at 2 hours.
 *
 * The REAL `handlePlaybookRunReaper` against PGlite.
 */
import { describe, it, expect, vi, beforeAll, beforeEach } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  return { ...actual, db: drizzle(client) };
});

import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
import {
  chatTurns,
  events,
  focusSessions,
  playbookRuns,
  messages,
  proposals,
  automationRuns,
  lifecycleTransitionOutbox,
  sessionStageRuns,
  sessionRunners,
  links,
  tools,
  apiKeys,
} from "@synap/database/schema";
import { handlePlaybookRunReaper } from "../playbook-run-reaper.js";
import { registerSessionCloser } from "../../utils/session-close.js";

const BASIC =
  /^(text|uuid|jsonb|json|boolean|integer|bigint|real|numeric|timestamp|date|varchar|double precision|smallint)/;

function ddlFor(table: PgTable): string {
  const cfg = getTableConfig(table);
  const cols = cfg.columns.map((c) => {
    const t = c.getSQLType();
    const type = BASIC.test(t) ? t.replace(/\(.*\)/, "") : "text";
    return `"${c.name}" ${type}${c.primary ? " primary key" : ""}`;
  });
  return `create table "${cfg.name}" (${cols.join(", ")});`;
}

const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

const closed: string[] = [];

/**
 * An IS run started 3 hours ago, its session quiet as long. `agent`: its step
 * is handed to an agent on a computer; `keyAgeMin` = its key was last used
 * that many minutes ago; `runner` = its runner row on the session, last seen
 * `ageMin` minutes ago, in `state`; `dispatch` = it is bound for dispatch to
 * an external-agent tool in that `status` (null = no agent step).
 */
async function isRun(
  agent: {
    keyAgeMin?: number;
    runner?: { ageMin: number; state: string | null };
    dispatch?: { toolStatus: string };
  } | null
): Promise<{ run: string; sess: string }> {
  const sess = randomUUID();
  await q(
    `insert into focus_sessions (id, user_id, goal, status, metadata, expected_outputs, started_at, updated_at, channel_id)
     values ($1, 'u1', 'g', 'paused', '{}'::jsonb, '[]'::jsonb, now() - interval '3 hours', now() - interval '3 hours', $2)`,
    [sess, randomUUID()]
  );
  const agentId = `agent-${randomUUID()}`;
  await q(
    `insert into session_stage_runs (id, session_id, stage_key, attempt, runner_agent_user_id, computer_user_id, runner_via, status, started_at)
     values ($1, $2, 'enrich', 1, $3, $4, 'stage', 'running', now() - interval '3 hours')`,
    [randomUUID(), sess, agent ? agentId : null, agent ? "computer-1" : null]
  );
  if (agent?.keyAgeMin !== undefined) {
    await q(
      `insert into api_keys (id, user_id, key_type, last_used_at)
       values ($1, $2, 'hub_inbound', now() - ($3::int * interval '1 minute'))`,
      [randomUUID(), agentId, agent.keyAgeMin]
    );
  }
  if (agent?.dispatch) {
    const tool = randomUUID();
    await q(
      `insert into tools (id, name, kind, executor, status, config)
       values ($1, 'provider', 'external', 'external-agent', $2, '{}'::jsonb)`,
      [tool, agent.dispatch.toolStatus]
    );
    await q(
      `insert into links (id, from_type, from_id, to_type, to_id, link_type)
       values ($1, 'participant', $2, 'tool', $3, 'dispatched_via')`,
      [randomUUID(), agentId, tool]
    );
  }
  if (agent?.runner) {
    await q(
      `insert into session_runners (session_id, client_key, user_id, agent_user_id, harness, conversation_id, process_key, state, first_seen_at, last_seen_at)
       values ($1, $2, 'u1', $3, 'claude-code', $4, 'host:1:1', $5, now() - interval '3 hours', now() - ($6::int * interval '1 minute'))`,
      [
        sess,
        `key:${randomUUID()}|conv:claude-code:x`,
        agentId,
        randomUUID(),
        agent.runner.state,
        agent.runner.ageMin,
      ]
    );
  }
  const run = randomUUID();
  await q(
    `insert into playbook_runs (id, playbook_id, session_id, executor, status, started_at, created_by, input)
     values ($1, $2, $3, 'is-agent', 'running', now() - interval '3 hours', 'u1', '{}'::jsonb)`,
    [run, randomUUID(), sess]
  );
  return { run, sess };
}

const statusOf = async (id: string) =>
  (
    await q<{ status: string }>(
      `select status from playbook_runs where id = $1`,
      [id]
    )
  ).rows[0]!.status;

beforeAll(async () => {
  for (const t of [
    // The run reaper reads its agent's Working clock (turns, events).
    chatTurns,
    events,
    focusSessions,
    playbookRuns,
    messages,
    proposals,
    automationRuns,
    lifecycleTransitionOutbox,
    sessionStageRuns,
    sessionRunners,
    links,
    tools,
    apiKeys,
  ])
    await h.client!.exec(ddlFor(t as unknown as PgTable));
  // As the migrations build it (0495): a link is written `active`, and the
  // binding readers count only live links (`liveLinkWhere`).
  await h.client!.exec(
    `alter table links alter column state set default 'active';`
  );
  registerSessionCloser(async ({ sessionId }) => {
    closed.push(sessionId);
    return {
      session: { id: sessionId, status: "closed" },
      counts: { pending: 0, unfinishedOutputs: 0, expiredEphemerals: 0 },
      warnings: [],
    };
  });
}, 120_000);

beforeEach(async () => {
  closed.length = 0;
  await h.client!.exec(
    "delete from focus_sessions; delete from playbook_runs; delete from session_stage_runs; delete from lifecycle_transition_outbox; delete from api_keys; delete from session_runners; delete from links; delete from tools;"
  );
});

describe("a step handed to a computer agent", () => {
  it("is exempt from the 2-hour window while a run of the agent is live there, never for a key's use; quiet, ended or no agent step fails", async () => {
    const live = await isRun({ runner: { ageMin: 1, state: "busy" } });
    // The defect: a key used a minute ago by another conversation of the
    // agent kept a run nobody works "live".
    const keyOnly = await isRun({ keyAgeMin: 1 });
    const quiet = await isRun({
      keyAgeMin: 1,
      runner: { ageMin: 10, state: "busy" },
    });
    const ended = await isRun({ runner: { ageMin: 1, state: "ended" } });
    const noAgent = await isRun(null);
    await handlePlaybookRunReaper();
    expect(await statusOf(live.run)).toBe("running");
    expect(await statusOf(keyOnly.run)).toBe("failed");
    expect(await statusOf(quiet.run)).toBe("failed");
    expect(await statusOf(ended.run)).toBe("failed");
    expect(await statusOf(noAgent.run)).toBe("failed");
    expect(closed.sort()).toEqual(
      [keyOnly.sess, quiet.sess, ended.sess, noAgent.sess].sort()
    );
  });

  it("a step handed to an agent reached by dispatch through a binding that works is exempt; an inactive binding is not", async () => {
    // Its provider works the step and writes no runner row (review of #1805).
    const bound = await isRun({ dispatch: { toolStatus: "active" } });
    const broken = await isRun({ dispatch: { toolStatus: "inactive" } });
    await handlePlaybookRunReaper();
    expect(await statusOf(bound.run)).toBe("running");
    expect(await statusOf(broken.run)).toBe("failed");
  });
});
