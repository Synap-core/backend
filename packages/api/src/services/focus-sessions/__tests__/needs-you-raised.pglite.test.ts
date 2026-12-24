/**
 * The needs-you FACT, through the real door, outbox, reactions reactor and job: an agent
 * hands the person a slot → one owed fact → one push; delivering the fact
 * again pushes nothing; a push that fails leaves the fact owed and the retry
 * pushes once; a write that rolls back owes and pushes nothing.
 *
 * Real: `blockExpectedOutput`, `needs-you-raised.ts`, the producer, the event
 * outbox and its fan-out on PGlite. Only the notification write is recorded.
 */
import { describe, it, expect, beforeAll, beforeEach, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

vi.setConfig({ testTimeout: 180_000 });

const h = vi.hoisted(() => {
  process.env.DATABASE_URL ??= "postgresql://test:test@localhost:5432/test";
  const state = {
    client: null as null | {
      exec: (sql: string) => Promise<unknown>;
      query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
    },
    db: null as unknown,
    notified: [] as Array<Record<string, unknown>>,
    fail: false,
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
  const EventRepository = actual.EventRepository as new (
    sql: unknown
  ) => unknown;
  return {
    ...actual,
    db,
    getDb: async () => db,
    eventRepository: new EventRepository({
      unsafe: async (text: string, params: unknown[]) =>
        (await h.client!.query(text, params)).rows,
    }),
  };
});
vi.mock("../block-guidelines.js", () => ({
  guidanceForBlockedSlots: async () => undefined,
}));
vi.mock("../../../notifications/NotificationService.js", async (orig) => {
  const actual = await orig<Record<string, unknown>>();
  return {
    ...actual,
    NotificationService: {
      ...(actual.NotificationService as object),
      create: async (input: Record<string, unknown>) => {
        if (h.fail) throw new Error("push write failed");
        h.notified.push(input);
        return "n-1";
      },
    },
  };
});

import { db } from "@synap/database";
import { dispatchOwed } from "@synap/events";
import { blockExpectedOutput } from "../block-output.js";
import { registerReactionEffect } from "@synap/jobs/utils/reaction-effects.js";
import {
  handleReactions,
  registerReactionsReactor,
  REACTIONS_QUEUE,
  type ReactionsJobData,
} from "@synap/jobs/workers/reactions.js";
import { pushNeedsYouReactionEffect } from "../../reactions/push-needs-you-effect.js";
import { oweSessionNeedsYou } from "../needs-you-raised.js";
import { pgliteAllTablesDdl } from "../../../__tests__/pglite-ddl.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const M0502 = readFileSync(
  resolve(HERE, "../../../../../database/migrations/0502_event_outbox.sql"),
  "utf8"
);

const USER = "user-needs-you-raised";
const AGENT = "agent-needs-you-raised";
const LABEL = "Stripe key";
const TYPE = "focus_session.needs_you_raised.completed";

const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

const jobs: ReactionsJobData[] = [];
/** Run the reactions job of this fact, as the worker would. */
const runJob = (eventId: string) => handleReactions({ eventId });

beforeAll(async () => {
  await h.init();
  await h.client!.exec(pgliteAllTablesDdl());
  await h.client!.exec(`DROP TABLE IF EXISTS "event_outbox"`);
  await h.client!.exec(M0502);
  (globalThis as Record<string, unknown>).__synap_pg_boss__ = {
    send: async (queue: string, data: ReactionsJobData) => {
      if (queue === REACTIONS_QUEUE) jobs.push(data);
      return "job";
    },
  };
  registerReactionEffect(pushNeedsYouReactionEffect);
  registerReactionsReactor();
}, 180_000);

beforeEach(() => {
  h.notified.length = 0;
  h.fail = false;
});

async function session(): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into focus_sessions (id, user_id, goal, status, expected_outputs, agent_ids, metadata, created_at, updated_at, started_at)
     values ($1, $2, 'g', 'active', $3::jsonb, '{}', '{}'::jsonb, now(), now(), now())`,
    [id, USER, JSON.stringify([{ kind: "document", label: LABEL }])]
  );
  return id;
}

const block = (sessionId: string) =>
  blockExpectedOutput({
    sessionId,
    userId: USER,
    agentUserId: AGENT,
    expectedLabel: LABEL,
    blockedReason: "credential",
    why: "the live key",
  });

async function facts(id: string) {
  const r = await q<{ id: string; emitted: boolean }>(
    `select id, emitted_at is not null as emitted from event_outbox where subject_key = $1 and type = $2`,
    [`focus_session:${id}`, TYPE]
  );
  return r.rows;
}

describe("the needs-you fact", () => {
  it("an agent's hand-over owes one fact and pushes once, however often it is delivered", async () => {
    const id = await session();
    expect((await block(id)).status).toBe("blocked");
    const [fact] = await facts(id);
    expect(await facts(id)).toHaveLength(1);
    expect(fact!.emitted).toBe(true);
    await dispatchOwed(fact!.id);
    expect(jobs.filter((j) => j.eventId === fact!.id)).toHaveLength(1);
    await runJob(fact!.id);
    expect(h.notified).toHaveLength(1);
    expect(h.notified[0]).toMatchObject({
      type: "session.needs_you",
      userId: USER,
      sourceId: id,
    });
  });

  it("a push that fails fails the job, and its retry pushes once", async () => {
    const id = await session();
    h.fail = true;
    await block(id);
    const [fact] = await facts(id);
    await expect(runJob(fact!.id)).rejects.toThrow("push write failed");
    expect(h.notified).toHaveLength(0);
    h.fail = false;
    await runJob(fact!.id);
    expect(h.notified).toHaveLength(1);
  });

  it("a write that rolls back owes nothing; a repeat in one transaction owes once", async () => {
    const id = await session();
    const handOver = {
      sessionId: id,
      byAgent: true,
      agentUserId: AGENT,
      reason: {
        kind: "slots" as const,
        before: [],
        after: [{ kind: "document", label: LABEL, owner: "human" }],
      },
    };
    await expect(
      db.transaction(async (tx) => {
        await oweSessionNeedsYou(tx, handOver);
        throw new Error("rolled back");
      })
    ).rejects.toThrow("rolled back");
    expect(await facts(id)).toHaveLength(0);
    expect(h.notified).toHaveLength(0);

    await db.transaction(async (tx) => {
      await oweSessionNeedsYou(tx, handOver);
      await oweSessionNeedsYou(tx, handOver);
    });
    expect(await facts(id)).toHaveLength(1);
  });
});
