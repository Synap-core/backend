/**
 * `start_playbook` delivered twice, through the REAL reactions job, the REAL
 * run door (`runPlaybook`) and the REAL receipts on one PGlite: one move opens
 * one session, also when the first run has ended before the job comes back (the
 * door's own reuse sees only a LIVE run), and when the job failed halfway. A
 * second move opens its own.
 *
 * Stubbed as in `routers/playbooks.one-live-run.pglite.test.ts`: the executor,
 * the agent turn, the needs-you notice, recall, realtime, the skill preflight
 * and governance (allows).
 *
 * NEGATIVE CONTROL: `oncePerFact` taken off the effect, and the first case has
 * two sessions.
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
    run: async () => ({ status: "running" }),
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
    "delete from focus_sessions; delete from playbook_runs;"
  );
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

  it("a start that failed halfway fails the job, and its retry leaves one session", async () => {
    const id = await lease();
    const transitionId = await signed(id);
    // The run's room cannot be opened.
    await whileWritesFail(h.client, "channels", () =>
      expect(handleReactions({ transitionId })).rejects.toThrow()
    );
    await handleReactions({ transitionId });
    expect(await sessionsOn(id)).toHaveLength(1);
    await handleReactions({ transitionId });
    expect(await sessionsOn(id)).toHaveLength(1);
  });
});
