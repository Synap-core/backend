/**
 * `start_playbook` delivered twice, through the REAL reactions job, the REAL
 * run door (`runPlaybook`) and the REAL receipts on one PGlite: one move opens
 * one session, also when the first run has ended before the job comes back (the
 * door's own reuse sees only a LIVE run). A second move opens its own. A start
 * that failed halfway (its session there, its run not) is finished by the next
 * one, a rule's retry or an automation's next fire: one session, one room, one
 * run, dispatched once.
 *
 * Stubbed as in `routers/playbooks.one-live-run.pglite.test.ts`: the executor,
 * the agent turn, the needs-you notice, recall, realtime, the skill preflight
 * and governance (allows).
 *
 * NEGATIVE CONTROL: `oncePerFact` taken off the effect, and the first case has
 * two sessions. `startNeverFinished` answering false, and every "failed
 * halfway" case has no run; answering true for any session with no run, and an
 * approved start is run by the automation. `firstRun` off the dispatch, and
 * two retries at once dispatch two runs.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";

vi.setConfig({ testTimeout: 120_000, hookTimeout: 180_000 });

const h = vi.hoisted(() => {
  process.env.DATABASE_URL ??= "postgresql://test:test@localhost:5432/test";
  const state = {
    client: null as null | {
      exec: (sql: string) => Promise<unknown>;
      query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
    },
    db: null as unknown,
    /** The sessions the executor was given a run of, in order. */
    dispatched: [] as string[],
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
  const db = await h.init();
  return { ...actual, db, getDb: async () => db };
});
vi.mock("@synap/events", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  emitSideEffects: vi.fn(async () => undefined),
  dispatchLifecycleTransition: vi.fn(async () => undefined),
  getBoss: () => ({ send: async () => null }),
}));
vi.mock("../../focus-sessions/needs-you-raised.js", async () => ({
  ...(await import("../../../__tests__/needs-you-inline.js")).needsYouInline(),
}));
vi.mock("../../focus-sessions/notify-needs-you.js", () => ({
  notifySessionNeedsYou: async () => undefined,
}));
vi.mock("../../focus-sessions/session-recall.js", () => ({
  enqueueSessionRecall: async () => undefined,
}));
vi.mock("../../playbooks/executors/registry.js", () => ({
  resolveExecutor: (ref: string) => ({
    ref,
    run: async (ctx: { sessionId: string }) => {
      h.dispatched.push(ctx.sessionId);
      return { status: "running" };
    },
  }),
}));
vi.mock("../../../utils/trigger-auto-respond.js", () => ({
  triggerAutoRespond: async () => true,
}));
vi.mock("../../../utils/domain-event-bridge.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  emitHubRealtimeEvent: () => undefined,
}));
vi.mock("../../../utils/workspace-write-access.js", () => ({
  assertWorkspaceWrite: async () => undefined,
}));
vi.mock("../../playbooks/playbook-skill-preflight.js", () => ({
  findUnenabledPlaybookSkills: async () => [],
}));
vi.mock("../../../utils/permission-check.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  checkPermissionOrPropose: async () => ({ granted: true }),
}));

import { pgliteAllTablesDdl } from "../../../__tests__/pglite-ddl.js";
import { whileWritesFail } from "../../../__tests__/while-writes-fail.js";
import { handleReactions } from "@synap/jobs/workers/reactions.js";
import { registerReactionSource } from "@synap/jobs/utils/reactions.js";
import { registerReactionEffect } from "@synap/jobs/utils/reaction-effects.js";
import { startPlaybookReactionEffect } from "../start-playbook-effect.js";
import { runPlaybook } from "../../playbooks/run-playbook.js";

const OWNER = randomUUID();
const SPACE = randomUUID();
const PLAYBOOK = randomUUID();

const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

beforeAll(async () => {
  await h.init();
  await h.client!.exec(pgliteAllTablesDdl());
  await h.client!.exec(
    `create unique index on write_receipts (principal, door, key, request_hash);
     create unique index on links (from_type, from_id, to_type, to_id, link_type);
     create unique index on channel_members (channel_id, member_id);`
  );
  await q(
    `insert into users (id, email, name, user_type) values ($1, 'a@x.test', 'Antoine', 'human')`,
    [OWNER]
  );
  await q(`insert into workspaces (id, name) values ($1, 'Legal')`, [SPACE]);
  await q(
    `insert into workspace_members (workspace_id, user_id, role) values ($1, $2, 'owner')`,
    [SPACE, OWNER]
  );
  await q(
    `insert into agents (id, name, agent_slug, active, owner_type) values ($1, 'Meta', 'meta', true, 'system')`,
    [randomUUID()]
  );
  await q(
    `insert into playbooks (id, workspace_id, created_by, name, goal_template, executor, status, metadata, params, input_strategy, channel_spec, expected_outputs, stages, criteria, requires, version)
     values ($1, $2, $3, 'Close the lease', 'Close it', 'is-agent', 'active', '{}'::jsonb, '[]'::jsonb, '{"kind":"none"}'::jsonb, '{}'::jsonb, '[]'::jsonb, $4::jsonb, '[]'::jsonb, '[]'::jsonb, 1)`,
    [
      PLAYBOOK,
      SPACE,
      OWNER,
      JSON.stringify([{ key: "work", name: "Work", category: "started" }]),
    ]
  );
  registerReactionEffect(startPlaybookReactionEffect);
  registerReactionSource({
    id: "test",
    subjectTypes: ["entity"],
    list: async () => [
      {
        id: "r-start-twice",
        title: "A signed lease starts its closing",
        when: { subjectType: "entity", category: ["done"] },
        via: { link: "subject" },
        do: { effect: "start_playbook", playbookId: PLAYBOOK },
        order: 50,
        source: "declared",
        enabled: true,
      },
    ],
  });
});

beforeEach(async () => {
  await h.client!.exec(
    `delete from focus_sessions; delete from playbook_runs;
     delete from channels; delete from links;`
  );
  h.dispatched.length = 0;
});

async function lease(): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into entities (id, user_id, workspace_id, type, title, properties, created_at, updated_at)
     values ($1, $2, $3, 'note', 'Lease', '{}'::jsonb, now(), now())`,
    [id, OWNER, SPACE]
  );
  return id;
}

/** The lease's move to done, as the log records it (what the job reads). */
async function signed(subjectId: string): Promise<string> {
  const transitionId = randomUUID();
  const at = new Date().toISOString();
  await q(
    `insert into lifecycle_transition_outbox (transition_id, transition, created_at)
     values ($1, $2::jsonb, now())`,
    [
      transitionId,
      JSON.stringify({
        transitionId,
        subjectType: "entity",
        subjectId,
        property: "status",
        from: "active",
        to: "done",
        fromCategory: "active",
        category: "done",
        actorKind: "human",
        actorClass: "human",
        userId: OWNER,
        agentUserId: null,
        sessionId: null,
        workspaceId: SPACE,
        reason: null,
        staleExpected: false,
        occurredAt: at,
        recordedAt: at,
        backdated: false,
        hold: null,
      }),
    ]
  );
  return transitionId;
}

const sessionsOn = async (subjectId: string) =>
  (
    await q<{ id: string }>(
      `select id from focus_sessions where playbook_id = $1 and subject_entity_id = $2`,
      [PLAYBOOK, subjectId]
    )
  ).rows.map((r) => r.id);

/** Everything a start leaves behind for its subject, told apart by count. */
async function startOn(subjectId: string) {
  const [session, ...others] = await sessionsOn(subjectId);
  const count = async (sql: string, params: unknown[] = []) =>
    Number((await q<{ n: string }>(sql, params)).rows[0]!.n);
  return {
    sessions: session ? 1 + others.length : 0,
    rooms: await count(`select count(*) n from channels`),
    wired: await count(
      `select count(*) n from focus_sessions s join channels c on c.id = s.channel_id where s.id = $1`,
      [session]
    ),
    edges: await count(
      `select count(*) n from links where from_id = $1 and link_type = 'instantiated_from'`,
      [session]
    ),
    runs: await count(
      `select count(*) n from playbook_runs where session_id = $1 and status = 'running'`,
      [session]
    ),
    dispatched: h.dispatched.filter((id) => id === session).length,
  };
}
const STARTED_ONCE = {
  sessions: 1,
  rooms: 1,
  wired: 1,
  edges: 1,
  runs: 1,
  dispatched: 1,
};

/** An automation's step on the same thing (`steps/playbook-run.ts`). */
const automationRuns = (subjectId: string) =>
  runPlaybook({
    playbookId: PLAYBOOK,
    workspaceId: SPACE,
    userId: OWNER,
    subjectId,
    idempotentBySubject: true,
  });

describe("start_playbook, delivered twice", () => {
  it("a move delivered again after its run ended starts no second session", async () => {
    const id = await lease();
    const transitionId = await signed(id);
    expect((await handleReactions({ transitionId })).applied).toBe(1);
    const started = await sessionsOn(id);
    expect(started).toHaveLength(1);
    const end = async () => {
      await q(
        `update playbook_runs set status = 'completed', completed_at = now()`
      );
      await q(`update focus_sessions set status = 'closed', closed_at = now()`);
    };
    await end();

    expect((await handleReactions({ transitionId })).applied).toBe(0);
    expect(await sessionsOn(id)).toEqual(started);

    // Another move is another wish: its run starts.
    expect(
      (await handleReactions({ transitionId: await signed(id) })).applied
    ).toBe(1);
    expect(await sessionsOn(id)).toHaveLength(2);
  });

  // Where a start can stop once its session exists, in order.
  const HALFWAY = [
    ["its edges", "links"],
    ["its room", "channels"],
    ["its run", "playbook_runs"],
  ] as const;

  it.each(HALFWAY)(
    "a start that failed at %s fails the job, and its retry finishes that start",
    async (_what, table) => {
      const id = await lease();
      const transitionId = await signed(id);
      await whileWritesFail(h.client, table, () =>
        expect(handleReactions({ transitionId })).rejects.toThrow()
      );
      expect(await startOn(id)).toMatchObject({
        sessions: 1,
        runs: 0,
        dispatched: 0,
      });

      expect((await handleReactions({ transitionId })).applied).toBe(1);
      expect(await startOn(id)).toEqual(STARTED_ONCE);
      expect((await handleReactions({ transitionId })).applied).toBe(0);
      expect(await startOn(id)).toEqual(STARTED_ONCE);
    }
  );

  it.each(HALFWAY)(
    "an automation's start that failed at %s is finished by its next fire",
    async (_what, table) => {
      const id = await lease();
      await whileWritesFail(h.client, table, () =>
        expect(automationRuns(id)).rejects.toThrow()
      );
      const next = await automationRuns(id);
      expect(next.reused).toBeUndefined();
      expect(next.run?.sessionId).toBe((await sessionsOn(id))[0]);
      expect(await startOn(id)).toEqual(STARTED_ONCE);
      // Now it is a run in flight: reused.
      expect((await automationRuns(id)).reused).toBe(true);
      expect(await startOn(id)).toEqual(STARTED_ONCE);
    }
  );

  /** RED on either side of `FINISH_START_WITHIN_MS`. */
  it.each([
    ["an hour and 50 minutes", "110 minutes", undefined, 1],
    ["two hours and 10 minutes", "130 minutes", true, 0],
  ])("a start that died %s ago", async (_ago, interval, reused, runs) => {
    const id = await lease();
    await whileWritesFail(h.client, "channels", () =>
      expect(automationRuns(id)).rejects.toThrow()
    );
    await q(
      `update focus_sessions set created_at = now() - $1::interval, started_at = now() - $1::interval`,
      [interval]
    );
    expect((await automationRuns(id)).reused).toBe(reused);
    expect(await startOn(id)).toMatchObject({
      sessions: 1,
      rooms: runs,
      runs,
      dispatched: runs,
    });
  });

  it("two starts finishing the same session at once run it once", async () => {
    const id = await lease();
    await whileWritesFail(h.client, "channels", () =>
      expect(automationRuns(id)).rejects.toThrow()
    );
    await Promise.all([automationRuns(id), automationRuns(id)]);
    expect(await startOn(id)).toEqual(STARTED_ONCE);
  });

  it.each([
    ["an approved start", "playbook", { startedByAgentId: randomUUID() }],
    ["a draft that waits for its yes", "playbook", { heldRun: { params: {} } }],
    ["an opened appointment", "human", {}],
  ])(
    "NEGATIVE: %s has no run and is left as it is",
    async (_w, origin, meta) => {
      const id = await lease();
      await q(
        `insert into focus_sessions (id, user_id, workspace_id, goal, status, origin, playbook_id, subject_entity_id, metadata, started_at, created_at, updated_at)
       values ($1, $2, $3, 'g', 'active', $4, $5, $6, $7::jsonb, now(), now(), now())`,
        [randomUUID(), OWNER, SPACE, origin, PLAYBOOK, id, JSON.stringify(meta)]
      );
      expect((await automationRuns(id)).reused).toBe(true);
      expect(await startOn(id)).toMatchObject({
        sessions: 1,
        rooms: 0,
        runs: 0,
        dispatched: 0,
      });
    }
  );
});
