/**
 * A RUN THAT CANNOT GO ON ENDS `failed` (findings db27cac2, a00f5eb6,
 * 15835191). An IS turn that reports `outcome: failed` (every pod read failed,
 * the turn threw, its first call did not fit its budget), and a stopped run the
 * pod can neither continue nor ask about, end the run `failed` with the reason,
 * post one notice in the room and close the session `failed` through the ONE
 * close door.
 *
 * Driven through the REAL Hub door `POST /focus-sessions/:id/complete-run`,
 * the real `settleRunTurnEnd`, `applyRunCapture` and `completeFocusSession`,
 * read back out of PGlite built from the real schema.
 *
 * Stubbed, and why: the governance membrane (granted: its own suites), the
 * ephemeral proposal expiry (its own suite), the parent-automation settle
 * (CAPTURED), event appends and realtime (no transport), and the one turn door
 * `triggerAutoRespond` (its answer is the test's switch).
 */

import {
  describe,
  it,
  expect,
  beforeAll,
  beforeEach,
  afterAll,
  vi,
} from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => {
  process.env.DATABASE_URL ??= "postgresql://test:test@localhost:5432/test";
  const state = {
    client: null as null | {
      exec: (sql: string) => Promise<unknown>;
      query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
      close: () => Promise<void>;
    },
    db: null as unknown,
    settled: [] as Array<Record<string, unknown>>,
    /** The payers' notices a held run sent (`notifyPayersOfAiRefusal`). */
    notified: [] as Array<Record<string, unknown>>,
    /** Whether the one turn door dispatches a continuation. */
    dispatchOk: true,
    /** Whether the run's ask to the person lands. */
    askOk: true,
    async init(): Promise<unknown> {
      if (!state.db) {
        const { PGlite } = await import("@electric-sql/pglite");
        const { drizzle } = await import("drizzle-orm/pglite");
        const schema = await import("@synap/database/schema");
        const client = new PGlite();
        state.client = client as unknown as typeof state.client;
        state.db = drizzle(client, { schema });
      }
      return state.db;
    },
    async clientPgModule() {
      const db = await state.init();
      return {
        db,
        sql: undefined,
        getDb: async () => db,
        setCurrentUser: async () => undefined,
        clearCurrentUser: async () => undefined,
        closeDatabase: async () => undefined,
      };
    },
  };
  return state;
});

vi.mock("../../../../../database/dist/client-pg.js", () => h.clientPgModule());
vi.mock("../../../../../database/src/client-pg.js", () => h.clientPgModule());
vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    db: await h.init(),
    getDb: async () => h.init(),
    eventRepository: { append: async () => undefined },
    oweMessageEvent: async () => null,
    dispatchMessageEvent: async () => undefined,
  };
});
vi.mock("@synap/jobs", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  settleParentAutomationRunFromChild: async (p: Record<string, unknown>) => {
    h.settled.push(p);
  },
}));
vi.mock("../../../utils/permission-check.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  checkPermissionOrPropose: async () => ({ granted: true }),
}));
vi.mock(
  "../../proposals/expire-lapsed-proposals.js",
  async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    expireSessionEphemerals: async () => 0,
  })
);
vi.mock("../../../lib/event-helpers.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  logRequested: async () => "evt",
}));
vi.mock("../../../notifications/expo-push.js", () => ({
  sendExpoPush: async () => ({ sent: 1, revoked: 0, failed: 0 }),
}));
vi.mock("../../../utils/chat-realtime-broadcast.js", () => ({
  emitChatEvent: () => undefined,
}));
vi.mock("../../../utils/domain-event-bridge.js", () => ({
  emitHubRealtimeEvent: () => undefined,
}));
vi.mock("../../../utils/channel-visibility.js", async (importOriginal) => {
  const { sql } = await import("drizzle-orm");
  return {
    ...(await importOriginal<
      typeof import("../../../utils/channel-visibility.js")
    >()),
    channelVisibilityWhere: () => sql`true`,
  };
});
vi.mock("../../../utils/trigger-auto-respond.js", () => ({
  triggerAutoRespond: async () => h.dispatchOk,
}));
vi.mock("../../ai-availability/notify.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  notifyPayersOfAiRefusal: async (r: Record<string, unknown>) => {
    h.notified.push(r);
    return { action: "notified", type: "ai.unavailable", sent: 1 };
  },
}));
vi.mock("../run-ask.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../run-ask.js")>();
  return {
    ...actual,
    raiseRunAsk: async (p: Parameters<typeof actual.raiseRunAsk>[0]) =>
      h.askOk ? actual.raiseRunAsk(p) : false,
  };
});

import { holdResumesAt } from "@synap-core/types/lifecycle";
import { OpenAPIHono } from "@hono/zod-openapi";
import type { PgTable } from "drizzle-orm/pg-core";
import * as schema from "@synap/database/schema";
import { registerFocusSessionsRoutes } from "../../../routers/hub-protocol/rest/focus-sessions.js";
import {
  AI_HOLD_PAYER_REVIEW_DAYS,
  AI_HOLD_QUICK_RETRIES,
  AI_HOLD_SLOW_RETRY_MS,
  MAX_AUTO_CONTINUATIONS,
  RUN_TURNS_META_KEY,
  nextUtcMonth,
  aiRetryInstant,
  settleRunTurnPersisted,
} from "../run-turn-end.js";
import { JUDGE_RETRY_AFTER_MS } from "../../playbooks/stage-gate.js";
import {
  eventOutboxDedupeIndexDdl,
  pgliteTableDdl,
  sessionBlocksOpenIndexDdl,
} from "../../../__tests__/pglite-ddl.js";

const OWNER = "11111111-1111-4111-8111-111111111111";
const IS_AGENT = "22222222-2222-4222-8222-222222222222";

const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

/** The IS's internal key: acting for the owner, its agent verified. */
function app() {
  const a = new OpenAPIHono();
  a.use("*", async (c, next) => {
    c.set("userId" as never, OWNER as never);
    c.set(
      "scopes" as never,
      ["hub-protocol.write", "hub-protocol.read"] as never
    );
    c.set("agentUserId" as never, IS_AGENT as never);
    await next();
  });
  registerFocusSessionsRoutes(a as never);
  return a;
}

async function completeRun(
  sessionId: string,
  body: unknown
): Promise<{ code: number; json: Record<string, unknown> }> {
  const res = await app().request(`/focus-sessions/${sessionId}/complete-run`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  return {
    code: res.status,
    json: (await res.json()) as Record<string, unknown>,
  };
}

async function seedRun(
  opts: {
    origin?: string;
    expectedOutputs?: unknown[];
    metadata?: (runId: string) => Record<string, unknown>;
    /** The run's frozen definition (`definition_snapshot`). */
    snapshot?: Record<string, unknown>;
  } = {}
): Promise<{ sessionId: string; runId: string; channelId: string }> {
  const channelId = randomUUID();
  await q(
    `insert into channels (id, user_id, channel_type, title, created_at, updated_at) values ($1, $2, 'group', 'Consolidate findings', now(), now())`,
    [channelId, OWNER]
  );
  const sessionId = randomUUID();
  const playbookId = randomUUID();
  const runId = randomUUID();
  await q(
    `insert into focus_sessions (id, user_id, goal, title, status, origin, playbook_id, expected_outputs, stages, agent_ids, metadata, criteria, channel_id, created_at, updated_at, started_at)
     values ($1, $2, 'Consolidate the open findings', 'Consolidate findings', 'active', $3, $4, $5::jsonb, '[]'::jsonb, $6, $7::jsonb, '[]'::jsonb, $8, now(), now(), now())`,
    [
      sessionId,
      OWNER,
      opts.origin ?? "playbook",
      playbookId,
      JSON.stringify(opts.expectedOutputs ?? []),
      [IS_AGENT],
      JSON.stringify(opts.metadata?.(runId) ?? {}),
      channelId,
    ]
  );
  await q(
    `insert into playbook_runs (id, playbook_id, session_id, executor, status, input, definition_snapshot, created_by, started_at)
     values ($1, $2, $3, 'is-agent', 'running', '{}'::jsonb, $5::jsonb, $4, now())`,
    [runId, playbookId, sessionId, OWNER, JSON.stringify(opts.snapshot ?? {})]
  );
  return { sessionId, runId, channelId };
}

const sessionOf = async (sessionId: string) =>
  (
    await q<{
      status: string;
      closed_at: string | null;
      metadata: Record<string, unknown>;
    }>(`select status, closed_at, metadata from focus_sessions where id = $1`, [
      sessionId,
    ])
  ).rows[0]!;
const runOf = async (runId: string) =>
  (
    await q<{
      status: string;
      error: string | null;
      stop_reason: string | null;
      completed_at: string | null;
    }>(
      `select status, error, stop_reason, completed_at from playbook_runs where id = $1`,
      [runId]
    )
  ).rows[0]!;
const roomOf = async (channelId: string) =>
  (
    await q<{ role: string; content: string }>(
      `select role, content from messages where channel_id = $1 order by timestamp asc`,
      [channelId]
    )
  ).rows;
const transitionsOf = async (sessionId: string) =>
  (
    await q<{ transition: Record<string, unknown> }>(
      `select transition from lifecycle_transition_outbox where transition->>'subjectId' = $1`,
      [sessionId]
    )
  ).rows.map((r) => r.transition);

const failed = (reason: string) => ({
  outcome: "failed",
  reason,
  agentType: "meta",
  turnKey: randomUUID(),
});
const STOPPED = {
  outcome: "stopped",
  reason: "turn_budget",
  agentType: "meta",
};

describe("a run that cannot go on ends failed, and its session closes failed", () => {
  beforeAll(async () => {
    await h.init();
    for (const t of [
      schema.focusSessions,
      schema.playbookRuns,
      schema.playbooks,
      schema.proposals,
      schema.automationRuns,
      schema.channels,
      schema.channelMembers,
      schema.messages,
      schema.users,
      schema.apiKeys,
      schema.links,
      schema.tools,
      schema.notifications,
      schema.notificationPreferences,
      schema.eventOutbox,
      schema.lifecycleTransitionOutbox,
      // A session's end fences its worker runs (0510, `fenceSessionRuns`).
      schema.sessionRunners,
      // A pause's `until` is its Wait (Waits plan W2), bound by the pause door.
      schema.waits,
      // What a turn did (`turn-effect.ts`): its writes and its room posts.
      schema.events,
      schema.chatTurns,
      // Who works each step (0422): a completed turn reads it first.
      schema.sessionStageRuns,
      // The pod's pulled AI availability: an AI-refused turn reads it.
      schema.podSettings,
      // What a gate refused, and in which session (0484).
      schema.accessRefusals,
      // A run held on AI marks its session blocked.
      schema.sessionBlocks,
    ]) {
      await h.client!.exec(pgliteTableDdl(t as unknown as PgTable));
    }
    await h.client!.exec(eventOutboxDedupeIndexDdl());
    await h.client!.exec(sessionBlocksOpenIndexDdl());
    await q(
      `insert into users (id, email, name, timezone, user_type, agent_type) values
        ($1, 'a@example.test', 'Antoine', 'UTC', 'human', null),
        ($2, 'm@example.test', 'Synap AI', 'UTC', 'agent', 'meta')`,
      [OWNER, IS_AGENT]
    );
  }, 120_000);

  beforeEach(() => {
    h.dispatchOk = true;
    h.askOk = true;
    h.settled.length = 0;
    h.notified.length = 0;
  });

  afterAll(async () => {
    await h.client?.close();
  });

  it("a turn whose reads all failed: run failed, session failed by the system, one notice, the reason in the ledger", async () => {
    const { sessionId, runId, channelId } = await seedRun();
    const body = failed("read_failed");
    const r = await completeRun(sessionId, body);
    expect(r).toEqual({ code: 200, json: { status: "failed" } });

    const run = await runOf(runId);
    expect(run.status).toBe("failed");
    expect(run.completed_at).not.toBeNull();
    expect(run.error).toContain("could not reach the pod");
    // A fault, not a budget stop: the automation's breakers must see it.
    expect(run.stop_reason).toBeNull();
    expect(h.settled).toEqual([{ playbookRunId: runId }]);

    const s = await sessionOf(sessionId);
    expect(s.status).toBe("failed");
    expect(s.closed_at).not.toBeNull();
    expect(await transitionsOf(sessionId)).toEqual([
      expect.objectContaining({ to: "failed", actorKind: "system" }),
    ]);
    const turns = (
      s.metadata[RUN_TURNS_META_KEY] as { turns: Record<string, unknown>[] }
    ).turns;
    expect(turns.at(-1)).toMatchObject({
      outcome: "failed",
      reason: "read_failed",
    });

    const room = await roomOf(channelId);
    expect(room).toHaveLength(1);
    expect(room[0]!.role).toBe("system");
    expect(room[0]!.content).toContain("You can run it again");

    // A retry of the same report settles nothing twice.
    const again = await completeRun(sessionId, body);
    expect(again.json.status).toBe("no-running-run");
    expect(await roomOf(channelId)).toHaveLength(1);
  });

  it("a turn that threw ends turn_error; a first call over budget ends budget_exceeded, a budget stop", async () => {
    const thrown = await seedRun();
    expect(
      (await completeRun(thrown.sessionId, failed("turn_error"))).json
    ).toEqual({ status: "failed" });
    expect((await runOf(thrown.runId)).error).toContain("turn broke");
    expect((await sessionOf(thrown.sessionId)).status).toBe("failed");

    const wall = await seedRun();
    expect(
      (await completeRun(wall.sessionId, failed("budget_exceeded"))).json
    ).toEqual({ status: "failed" });
    const run = await runOf(wall.runId);
    expect(run.status).toBe("failed");
    expect(run.stop_reason).toBe("budget");
    expect((await sessionOf(wall.sessionId)).status).toBe("failed");
  });

  /**
   * Finding dd19a067 (session 5e2a465b, 28 Nov 2026): a turn that threw with
   * no model ever answering (its report carries no `turn` measurement) was
   * told in the room as "the AI provider failed". The notice names the
   * provider only when the report says a model answered.
   */
  it("a turn that broke before any model answered never blames the AI provider; one that broke mid-call does", async () => {
    const thrown = await seedRun();
    await completeRun(thrown.sessionId, failed("turn_error"));
    const thrownWhy = (await runOf(thrown.runId)).error;
    expect(thrownWhy).toContain("before any AI model answered it");
    expect(thrownWhy).not.toMatch(/provider/i);
    const thrownRoom = await roomOf(thrown.channelId);
    expect(thrownRoom.map((m) => m.content).join("\n")).not.toMatch(
      /provider/i
    );

    const broke = await seedRun();
    await completeRun(broke.sessionId, {
      ...failed("turn_error"),
      turn: {
        ceiling: 100_000,
        spentInputTokens: 1200,
        model: "claude-sonnet-5-5",
      },
    });
    expect((await runOf(broke.runId)).error).toContain(
      "its AI provider failed partway through"
    );
  });

  it("a slot the person owes keeps the session open where they will answer it; the run still ends", async () => {
    const { sessionId, runId } = await seedRun({
      expectedOutputs: [
        {
          key: "pick-areas",
          kind: "decision",
          label: "Pick the areas",
          owner: "human",
          status: "blocked",
          ask: { mode: "confirm", prompt: "Consolidate these areas?" },
        },
      ],
    });
    expect((await completeRun(sessionId, failed("turn_error"))).json).toEqual({
      status: "failed",
    });
    expect((await runOf(runId)).status).toBe("failed");
    expect((await sessionOf(sessionId)).status).toBe("active");
  });

  it("an unattended run whose continuation cannot be dispatched ends could_not_continue", async () => {
    h.dispatchOk = false;
    const { sessionId, runId } = await seedRun({ origin: "automation" });
    const r = await completeRun(sessionId, {
      ...STOPPED,
      turnKey: randomUUID(),
    });
    expect(r.json).toEqual({ status: "failed" });
    const run = await runOf(runId);
    expect(run.status).toBe("failed");
    expect(run.error).toContain("could neither go on by itself nor ask you");
    expect((await sessionOf(sessionId)).status).toBe("failed");
  });

  /**
   * Finding fee32117 (CRM follow-up run 0c21c33e, 27 Nov 2026): an automation's
   * run that spent its continuations at its token budget ended `failed`
   * (`budget`), but nothing closed its session; the hourly sweep closed it an
   * hour later as `closed`, so a run with 0 of 6 outcomes met read finished.
   */
  it("an unattended run that spends its continuations at its budget ends failed(budget) and its session closes failed, never closed", async () => {
    const { sessionId, runId, channelId } = await seedRun({
      origin: "automation",
      metadata: (id) => ({
        [RUN_TURNS_META_KEY]: {
          runId: id,
          stops: MAX_AUTO_CONTINUATIONS,
          autoContinues: MAX_AUTO_CONTINUATIONS,
          turns: [],
        },
      }),
    });
    // Its step is being worked (the stage runner's row): the run's end ends it.
    const stepId = randomUUID();
    await q(
      `insert into session_stage_runs (id, session_id, playbook_run_id, stage_key, runner_via, status)
       values ($1, $2, $3, 'draft', 'self', 'running')`,
      [stepId, sessionId, runId]
    );
    const r = await completeRun(sessionId, {
      ...STOPPED,
      turnKey: randomUUID(),
    });
    expect(r.json).toEqual({ status: "stopped" });
    const run = await runOf(runId);
    expect(run.status).toBe("failed");
    expect(run.stop_reason).toBe("budget");
    expect(run.error).toContain("Stopped at its token budget");
    const s = await sessionOf(sessionId);
    expect(s.status).toBe("failed");
    expect(s.closed_at).not.toBeNull();
    expect(await transitionsOf(sessionId)).toEqual([
      expect.objectContaining({ to: "failed", actorKind: "system" }),
    ]);
    // The one notice says why; the close adds none.
    const room = await roomOf(channelId);
    expect(room).toHaveLength(1);
    expect(room[0]!.content).toContain("nobody was asked to keep it going");
    // Last, so a regression of the session close above is named first.
    const step = (
      await q<{ status: string; ended_at: string | null }>(
        `select status, ended_at from session_stage_runs where id = $1`,
        [stepId]
      )
    ).rows[0]!;
    expect(step.status).toBe("failed");
    expect(step.ended_at).not.toBeNull();
  });

  it("an attended run whose continuations are spent and whose ask cannot land ends could_not_continue", async () => {
    h.askOk = false;
    const { sessionId, runId } = await seedRun({
      metadata: (id) => ({
        [RUN_TURNS_META_KEY]: {
          runId: id,
          stops: MAX_AUTO_CONTINUATIONS,
          autoContinues: MAX_AUTO_CONTINUATIONS,
          turns: [],
        },
      }),
    });
    const r = await completeRun(sessionId, {
      ...STOPPED,
      turnKey: randomUUID(),
    });
    expect(r.json).toEqual({ status: "failed" });
    expect((await runOf(runId)).status).toBe("failed");
    expect((await sessionOf(sessionId)).status).toBe("failed");
  });

  it("an unattended turn that wrote nothing ends failed(no_effect), counted by the breakers; one that wrote completes", async () => {
    const empty = await seedRun({ origin: "automation" });
    const r = await completeRun(empty.sessionId, {
      outcome: "completed",
      turnKey: randomUUID(),
    });
    expect(r.json).toEqual({ status: "failed" });
    const run = await runOf(empty.runId);
    expect(run.status).toBe("failed");
    expect(run.stop_reason).toBe("no_effect");
    expect(run.error).not.toBeNull();
    expect(h.settled).toEqual([{ playbookRunId: empty.runId }]);
    expect((await sessionOf(empty.sessionId)).status).toBe("failed");

    const wrote = await seedRun({ origin: "automation" });
    await q(
      `insert into proposals (id, session_id, status, proposal_type, target_type, target_id, created_by, agent_user_id, created_at, data)
       values ($1, $2, 'auto_approved', 'entity.create', 'entity', $3, $4, $4, now(), '{"actsWithAccountOf":null}'::jsonb)`,
      [randomUUID(), wrote.sessionId, randomUUID(), IS_AGENT]
    );
    expect(
      (
        await completeRun(wrote.sessionId, {
          outcome: "completed",
          turnKey: randomUUID(),
        })
      ).json
    ).toEqual({ status: "completed" });
    expect((await runOf(wrote.runId)).status).toBe("completed");
  });

  it("an unattended run refused in its session ends failed saying what was refused, even when its turn wrote (21c5b6, 2d35c3); another session's refusal is not its", async () => {
    const refuse = async (sessionId: string | null, permission: string) =>
      q(
        `insert into access_refusals (id, api_key_id, user_id, permissions, permissions_key, door, count, first_seen_at, last_seen_at, last_session_id)
         values ($1, $2, $3, $4, $5, 'write', 1, now(), now() + interval '1 second', $6)`,
        [
          randomUUID(),
          randomUUID(),
          IS_AGENT,
          [permission],
          permission,
          sessionId,
        ]
      );
    const wrote = async (sessionId: string) =>
      q(
        `insert into proposals (id, session_id, status, proposal_type, target_type, target_id, created_by, agent_user_id, created_at, data)
         values ($1, $2, 'auto_approved', 'entity.create', 'entity', $3, $4, $4, now(), '{"actsWithAccountOf":null}'::jsonb)`,
        [randomUUID(), sessionId, randomUUID(), IS_AGENT]
      );

    const refused = await seedRun({ origin: "automation" });
    await wrote(refused.sessionId);
    await refuse(refused.sessionId, "capability.web_search.run");
    const r = await completeRun(refused.sessionId, {
      outcome: "completed",
      turnKey: randomUUID(),
    });
    expect(r.json).toEqual({ status: "failed" });
    const run = await runOf(refused.runId);
    expect(run.status).toBe("failed");
    expect(run.error).toMatch(
      /^This run can't go on: its key isn't allowed to /
    );
    expect(run.error).toContain("(capability.web_search.run)");
    expect((await sessionOf(refused.sessionId)).status).toBe("failed");
    expect(
      (await roomOf(refused.channelId)).some((m) =>
        m.content.includes("This run can't go on")
      )
    ).toBe(true);

    // A refusal made in ANOTHER session (or in none) is not this run's.
    const other = await seedRun({ origin: "automation" });
    await wrote(other.sessionId);
    await refuse(randomUUID(), "document.update");
    await refuse(null, "document.update");
    expect(
      (
        await completeRun(other.sessionId, {
          outcome: "completed",
          turnKey: randomUUID(),
        })
      ).json
    ).toEqual({ status: "completed" });
  });

  it("an agent's room message is an effect; an attended empty turn asks the person instead of completing", async () => {
    const posted = await seedRun({ origin: "automation" });
    await q(
      `insert into messages (id, channel_id, content, role, author_type, user_id, timestamp)
       values ($1, $2, 'Here is the summary', 'assistant', 'ai_agent', $3, now())`,
      [randomUUID(), posted.channelId, IS_AGENT]
    );
    expect(
      (
        await completeRun(posted.sessionId, {
          outcome: "completed",
          turnKey: randomUUID(),
        })
      ).json
    ).toEqual({ status: "completed" });

    const attended = await seedRun();
    const r = await completeRun(attended.sessionId, {
      outcome: "completed",
      agentType: "meta",
      turnKey: randomUUID(),
    });
    expect(r.json).toEqual({ status: "waiting_on_you" });
    expect((await runOf(attended.runId)).status).toBe("waiting_on_you");
  });

  it("a playbook that declares outputs: its reply is narration, only its writes count", async () => {
    const { sessionId, runId, channelId } = await seedRun({
      origin: "automation",
      snapshot: { expectedOutputs: [{ kind: "document", label: "Brief" }] },
    });
    await q(
      `insert into messages (id, channel_id, content, role, author_type, user_id, timestamp)
       values ($1, $2, 'Here is the brief', 'assistant', 'ai_agent', $3, now())`,
      [randomUUID(), channelId, IS_AGENT]
    );
    const r = await completeRun(sessionId, {
      outcome: "completed",
      turnKey: randomUUID(),
    });
    expect(r.json).toEqual({ status: "failed" });
    expect((await runOf(runId)).stop_reason).toBe("no_effect");
  });

  it("the turn's end reported before its reply is saved: judged once the reply lands", async () => {
    const { sessionId, runId, channelId } = await seedRun({
      origin: "automation",
    });
    const turnKey = randomUUID();
    await q(
      `insert into messages (id, channel_id, content, role, author_type, user_id, timestamp)
       values ($1, $2, 'Run the brief', 'user', 'human', $3, now())`,
      [turnKey, channelId, OWNER]
    );
    await q(
      `insert into chat_turns (id, channel_id, user_id, request_id, user_message_id, assistant_message_id, status)
       values ($1, $2, $3, $4, $4, $5, 'running')`,
      [randomUUID(), channelId, OWNER, turnKey, randomUUID()]
    );
    const r = await completeRun(sessionId, { outcome: "completed", turnKey });
    expect(r.json).toEqual({ status: "left_running" });
    expect((await runOf(runId)).status).toBe("running");

    await q(
      `insert into messages (id, channel_id, content, role, author_type, user_id, timestamp)
       values ($1, $2, 'The brief', 'assistant', 'ai_agent', $3, now())`,
      [randomUUID(), channelId, IS_AGENT]
    );
    await q(
      `update chat_turns set status = 'completed' where user_message_id = $1`,
      [turnKey]
    );
    expect(
      await settleRunTurnPersisted({ sessionId, userMessageId: turnKey })
    ).toBe("completed");
    expect((await runOf(runId)).status).toBe("completed");
    // Judged once: a second notice of the same turn does nothing.
    expect(
      await settleRunTurnPersisted({ sessionId, userMessageId: turnKey })
    ).toBe("nothing");
  });

  it("refuses a failed outcome without a failure reason, and a stop reason on a failure", async () => {
    const { sessionId, runId } = await seedRun();
    for (const body of [
      { outcome: "failed" },
      { outcome: "failed", reason: "turn_budget" },
      { outcome: "stopped", reason: "turn_error" },
    ]) {
      expect((await completeRun(sessionId, body)).code).toBe(400);
    }
    expect((await runOf(runId)).status).toBe("running");
  });

  /**
   * AI credits wave, BE-1 (finding fcecb5e8): a turn the IS refused because
   * AI is not available (its `failure` envelope's code proves an
   * availability state) WAITS instead of failing. The run stays live, the
   * session is paused by the system on an `ai` hold that wakes its holder on
   * resume, and a notice from the one deck says why.
   */
  describe("a turn refused because AI is not available waits instead of failing", () => {
    const refused = (failure: unknown) => ({
      ...failed("turn_error"),
      failure,
    });
    /** The session's transitions, the last one a hold: returns that hold. */
    const lastHoldOf = async (sessionId: string, moves = 1) => {
      const ts = await transitionsOf(sessionId);
      expect(ts).toHaveLength(moves);
      expect(ts.at(-1)).toMatchObject({
        to: "paused",
        category: "paused",
        actorKind: "system",
      });
      return ts.at(-1)!.hold as Record<string, unknown>;
    };
    const dateOf = (hold: Record<string, unknown>) =>
      Date.parse((hold.until as { date: string }).date);
    /** The pod's pulled AI availability (`pod_settings`), or none. */
    const pull = async (
      p: { outcome: string; availableSince: string | null } | null
    ) => {
      await q(`delete from pod_settings`);
      if (!p) return;
      const at = new Date().toISOString();
      await q(
        `insert into pod_settings (id, settings, created_at, updated_at) values ($1, $2::jsonb, now(), now())`,
        [
          randomUUID(),
          JSON.stringify({
            aiAvailability: {
              billing: { readFailed: true },
              checkedAt: at,
              availableSince: p.availableSince,
            },
            aiAvailabilitySync: {
              lastAttemptAt: at,
              outcome: p.outcome,
              message: null,
            },
          }),
        ]
      );
    };
    const blocksOf = async (sessionId: string) =>
      (
        await q<{
          what: string;
          why: { reason: string };
          fix: Record<string, unknown> | null;
          lifted_by: string;
        }>(
          `select what, why, fix, lifted_by from session_blocks where session_id = $1`,
          [sessionId]
        )
      ).rows;
    /** The hold came due and resumed (what hold-resume does, in short). */
    const resume = (sessionId: string) =>
      q(`update focus_sessions set status = 'active' where id = $1`, [
        sessionId,
      ]);

    beforeEach(async () => {
      await pull(null);
    });

    it("the AI budget paused: run live, session held until the stated retry, one notice, no payer notice; a retried report changes nothing", async () => {
      const { sessionId, runId, channelId } = await seedRun();
      const before = Date.now();
      const body = refused({
        code: "llm_budget_exceeded",
        retryable: false,
        retryAfterSeconds: 3 * 24 * 3600,
        actor: "operator",
        action: "none",
        message: "raw provider text, never shown",
      });
      const r = await completeRun(sessionId, body);
      expect(r).toEqual({ code: 200, json: { status: "held" } });

      const run = await runOf(runId);
      expect(run.status).toBe("running");
      expect(run.completed_at).toBeNull();
      expect(run.error).toBeNull();
      expect(h.settled).toEqual([]);

      const s = await sessionOf(sessionId);
      expect(s.status).toBe("paused");
      expect(s.closed_at).toBeNull();
      const hold = await lastHoldOf(sessionId);
      expect(hold).toMatchObject({
        on: "external",
        ref: "ai",
        wake: true,
        resumeTo: "active",
      });
      expect(dateOf(hold)).toBeGreaterThanOrEqual(before + 3 * 24 * 3600_000);
      expect(dateOf(hold)).toBeLessThan(
        Date.now() + 3 * 24 * 3600_000 + 60_000
      );
      // The failure code is kept on the turn's record.
      const turns = (
        s.metadata[RUN_TURNS_META_KEY] as { turns: Record<string, unknown>[] }
      ).turns;
      expect(turns.at(-1)).toMatchObject({
        outcome: "failed",
        failureCode: "llm_budget_exceeded",
      });

      const room = await roomOf(channelId);
      expect(room).toHaveLength(1);
      expect(room[0]!.role).toBe("system");
      expect(room[0]!.content).toContain(
        "AI is paused for now, and nobody on this pod needs to act."
      );
      expect(room[0]!.content).toContain("tries again by itself on");
      expect(room[0]!.content).not.toContain("raw provider text");
      expect(room[0]!.content).not.toContain("failed");
      // An operator state: no payer is asked to act.
      expect(h.notified).toEqual([]);

      // A service's wait: blocked, with no door a person could open.
      const blocks = await blocksOf(sessionId);
      expect(blocks).toHaveLength(1);
      expect(blocks[0]).toMatchObject({
        what: "ai_unavailable",
        fix: null,
        lifted_by: "operator",
      });

      // The same turn reported again: nothing held, failed or posted again.
      const again = await completeRun(sessionId, body);
      expect(again.json).toEqual({ status: "duplicate" });
      expect((await runOf(runId)).status).toBe("running");
      expect(await roomOf(channelId)).toHaveLength(1);
      expect(await transitionsOf(sessionId)).toHaveLength(1);
      expect(await blocksOf(sessionId)).toHaveLength(1);
    });

    it("a retried report that arrives after the session resumed neither holds it again nor fails the run", async () => {
      const { sessionId, runId } = await seedRun();
      const body = refused({ code: "llm_budget_exceeded" });
      expect((await completeRun(sessionId, body)).json).toEqual({
        status: "held",
      });
      await resume(sessionId);
      expect((await completeRun(sessionId, body)).json).toEqual({
        status: "duplicate",
      });
      expect((await sessionOf(sessionId)).status).toBe("active");
      expect((await runOf(runId)).status).toBe("running");
      expect(await transitionsOf(sessionId)).toHaveLength(1);
    });

    it("the AI budget paused with no retry stated: held until the next UTC month", async () => {
      const { sessionId } = await seedRun();
      await completeRun(sessionId, refused({ code: "llm_budget_exceeded" }));
      const hold = await lastHoldOf(sessionId);
      // The exact instant of the reset, kept an INSTANT (1 ms past midnight
      // UTC would otherwise read as the whole day `2027-01-01`).
      const reset = aiRetryInstant(nextUtcMonth(new Date()));
      expect(hold.until).toEqual({ date: reset.toISOString() });
      expect(hold.reviewBy).toBeNull();
      // Resumes at that instant in ANY owner zone, never at a zone's day start.
      for (const zone of ["Asia/Tokyo", "America/Los_Angeles", "UTC"]) {
        expect(holdResumesAt(hold as never, zone)).toBe(reset.toISOString());
      }
    });

    it("out of credits while a successful pull reads AI unavailable: held until AI is back, reviewed in a week; the pull's own notice stands", async () => {
      await pull({ outcome: "ok", availableSince: null });
      const { sessionId, runId, channelId } = await seedRun();
      const before = Date.now();
      const r = await completeRun(
        sessionId,
        refused({ code: "credits_empty", actor: "payer", action: "top_up" })
      );
      expect(r.json).toEqual({ status: "held" });
      expect((await runOf(runId)).status).toBe("running");
      const hold = await lastHoldOf(sessionId);
      expect(hold).toMatchObject({
        on: "external",
        ref: "ai",
        wake: true,
        until: { moves: "ai:available" },
      });
      const review = Date.parse(hold.reviewBy as string);
      expect(review).toBeGreaterThanOrEqual(
        before + AI_HOLD_PAYER_REVIEW_DAYS * 24 * 3600_000
      );
      const room = await roomOf(channelId);
      expect(room).toHaveLength(1);
      expect(room[0]!.content).toContain("This pod is out of AI credits");
      expect(room[0]!.content).toContain("goes on by itself once AI is back");
      expect(h.notified).toEqual([]);
      // The session says why, with the payer's door: credits.
      const [block] = await blocksOf(sessionId);
      expect(block).toMatchObject({
        what: "ai_unavailable",
        fix: { door: "target:open", ref: "credits" },
        lifted_by: "payer",
      });
      expect(block!.why.reason.length).toBeGreaterThan(0);
    });

    it("out of credits with NO pull yet (no Control Plane door): retries on a date, and the payers get the Needs-you item", async () => {
      const { sessionId, channelId } = await seedRun();
      const before = Date.now();
      await completeRun(
        sessionId,
        refused({ code: "credits_empty", actor: "payer", action: "top_up" })
      );
      const hold = await lastHoldOf(sessionId);
      expect(hold.ref).toBe("ai");
      expect(dateOf(hold)).toBeGreaterThanOrEqual(
        before + JUDGE_RETRY_AFTER_MS
      );
      expect(dateOf(hold)).toBeLessThan(
        Date.now() + JUDGE_RETRY_AFTER_MS + 60_000
      );
      expect((await roomOf(channelId))[0]!.content).toContain(
        "tries again by itself on"
      );
      expect(h.notified).toEqual([{ code: "credits_empty", action: "top_up" }]);
    });

    it("the owner's monthly limit reached: the raise_limit envelope is kept, held like a payer state, the room and the payers' item say the limit", async () => {
      const { sessionId, runId, channelId } = await seedRun();
      const r = await completeRun(
        sessionId,
        refused({
          code: "spend_limit_reached",
          actor: "payer",
          action: "raise_limit",
        })
      );
      expect(r.json).toEqual({ status: "held" });
      expect((await runOf(runId)).status).toBe("running");
      const hold = await lastHoldOf(sessionId);
      expect(hold).toMatchObject({ on: "external", ref: "ai", wake: true });
      expect((await roomOf(channelId))[0]!.content).toContain(
        "monthly AI spending limit its owner set"
      );
      // The action reached the payers' item: the way out is not lost.
      expect(h.notified).toEqual([
        { code: "spend_limit_reached", action: "raise_limit" },
      ]);
    });

    it("out of credits while a pull reads AI available, or a pull that failed: retries on a date", async () => {
      for (const p of [
        { outcome: "ok", availableSince: new Date().toISOString() },
        { outcome: "unreachable", availableSince: null },
      ]) {
        await pull(p);
        const { sessionId } = await seedRun();
        const before = Date.now();
        await completeRun(
          sessionId,
          refused({ code: "credits_empty", actor: "payer" })
        );
        const hold = await lastHoldOf(sessionId);
        expect(dateOf(hold)).toBeGreaterThanOrEqual(
          before + JUDGE_RETRY_AFTER_MS
        );
        expect(dateOf(hold)).toBeLessThan(
          Date.now() + JUDGE_RETRY_AFTER_MS + 60_000
        );
      }
    });

    it("a read of the pod's availability that FAILS retries on a date, never waits on a pull nobody could read", async () => {
      await q(`alter table pod_settings rename to pod_settings_away`);
      try {
        const { sessionId } = await seedRun();
        const r = await completeRun(
          sessionId,
          refused({ code: "credits_empty", actor: "payer" })
        );
        expect(r.json).toEqual({ status: "held" });
        const hold = await lastHoldOf(sessionId);
        expect(hold.until).toHaveProperty("date");
      } finally {
        await q(`alter table pod_settings_away rename to pod_settings`);
      }
    });

    it(`each re-hold says so in the room; from the ${AI_HOLD_QUICK_RETRIES}th refusal in a row it retries once a day`, async () => {
      const { sessionId, channelId } = await seedRun();
      const dates: number[] = [];
      for (let i = 1; i <= AI_HOLD_QUICK_RETRIES; i++) {
        const before = Date.now();
        expect(
          (
            await completeRun(
              sessionId,
              refused({ code: "insufficient_credit" })
            )
          ).json
        ).toEqual({ status: "held" });
        const hold = await lastHoldOf(sessionId, 2 * i - 1);
        dates.push(dateOf(hold) - before);
        if (i < AI_HOLD_QUICK_RETRIES) {
          await resume(sessionId);
          // What hold-resume records: the resume move.
          await q(
            `insert into lifecycle_transition_outbox (transition_id, transition, created_at) values ($1, $2::jsonb, now())`,
            [
              randomUUID(),
              JSON.stringify({
                subjectType: "focus_session",
                subjectId: sessionId,
                from: "paused",
                to: "active",
                category: "active",
                actorKind: "system",
                recordedAt: new Date().toISOString(),
              }),
            ]
          );
        }
      }
      expect(dates[0]).toBeLessThan(JUDGE_RETRY_AFTER_MS + 60_000);
      expect(dates[1]).toBeLessThan(JUDGE_RETRY_AFTER_MS + 60_000);
      expect(dates[2]).toBeGreaterThanOrEqual(AI_HOLD_SLOW_RETRY_MS - 1_000);
      const room = await roomOf(channelId);
      expect(room).toHaveLength(AI_HOLD_QUICK_RETRIES);
      expect(room.at(-1)!.content).toContain(
        `AI refused this run ${AI_HOLD_QUICK_RETRIES} times in a row`
      );
    });

    it("a session that is not active (paused by something else) is not held: the run fails as before", async () => {
      const { sessionId, runId } = await seedRun();
      await q(`update focus_sessions set status = 'paused' where id = $1`, [
        sessionId,
      ]);
      const r = await completeRun(
        sessionId,
        refused({ code: "llm_budget_exceeded" })
      );
      expect(r.json).toEqual({ status: "failed" });
      expect((await runOf(runId)).status).toBe("failed");
    });

    it("a transient fault, a code nobody classified, or a malformed envelope still fails the run as before", async () => {
      for (const failure of [
        { code: "rate_limit", retryable: true, retryAfterSeconds: 30 },
        { code: "timeout", retryable: true },
        { code: "some_new_code" },
        "credits_empty",
      ]) {
        const { sessionId, runId } = await seedRun();
        const r = await completeRun(sessionId, refused(failure));
        expect(r).toEqual({ code: 200, json: { status: "failed" } });
        expect((await runOf(runId)).status).toBe("failed");
        expect((await sessionOf(sessionId)).status).toBe("failed");
      }
      expect(h.notified).toEqual([]);
    });
  });
});
