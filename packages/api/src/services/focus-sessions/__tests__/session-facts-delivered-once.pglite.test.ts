/**
 * THE SESSION FACTS ARE DELIVERED EXACTLY ONCE, THROUGH THE OUTBOX
 * (durable-events plan E2, the switch to FULL delivery), on one PGlite with
 * the REAL doors, the REAL `oweEvent` / `dispatchOwed` / sweeper, the REAL
 * `event_outbox` (migration 0502) and the REAL `EventRepository.append`:
 *
 *  - a close (`focus_session.closed`) and an answer
 *    (`focus_session.slot_answered`) each reach a reactor ONCE, carrying the
 *    fact's id as a durable `eventId`, and leave ONE `events` row under that
 *    id; the outbox row is delivered with that reactor recorded;
 *  - a crash after the commit and before the dispatch (the inline dispatch
 *    lost) is delivered by the sweep, once, and a second sweep delivers
 *    nothing more;
 *  - an agent's close names the agent on its `events` row but is never an
 *    "ungoverned AI write": it spends nothing of the agent's daily write
 *    budget (`countAgentWritesTodayUtc`). Negative control: `isAgent: true`
 *    back on the delivery's append, and the count is one.
 *
 * The counting reactor stands for every reactor: it is registered in the
 * one registry the fan-out reads. Negative control: put a door's older
 * `emitSideEffects` back and the reactor counts two.
 * (`stage_changed` is pinned at its door, `advance-stage.test.ts` "FULL".)
 */
import { describe, it, expect, beforeAll, beforeEach, vi } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => {
  process.env.DATABASE_URL ??= "postgresql://test:test@localhost:5432/test";
  const state = {
    client: null as null | {
      exec: (sql: string) => Promise<unknown>;
      query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
    },
    db: null as unknown,
    /** The inline dispatch is lost (the process died after the commit). */
    crash: false,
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

vi.mock("../needs-you-raised.js", async () => ({
  ...(await import("../../../__tests__/needs-you-inline.js")).needsYouInline(),
}));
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
    // The REAL repository on this PGlite: the ONE `events` row is appended
    // through it, as on a pod.
    eventRepository: new EventRepository({
      unsafe: async (text: string, params: unknown[]) =>
        (await h.client!.query(text, params)).rows,
    }),
  };
});
vi.mock("@synap/events", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const dispatch = actual.dispatchOwed as (o: unknown) => Promise<number>;
  return {
    ...actual,
    // The REAL dispatch, unless the test kills the process first.
    dispatchOwed: async (owed: unknown) => (h.crash ? 0 : dispatch(owed)),
  };
});
vi.mock("../../../utils/permission-check.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  checkPermissionOrPropose: async () => ({ granted: true }),
}));
vi.mock("../../proposals/expire-lapsed-proposals.js", () => ({
  expireSessionEphemerals: async () => 0,
}));
vi.mock("../accept-on-engagement.js", () => ({
  acceptDraftOnEngagement: async () => undefined,
}));
vi.mock("../notify-needs-you.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  notifySessionNeedsYou: async () => false,
  settleSessionNeedsYou: async () => undefined,
}));
vi.mock("../block-guidelines.js", () => ({
  guidanceForBlockedSlots: async () => undefined,
}));
vi.mock("../assert-output-ref-visible.js", () => ({
  findUnreachableOutputRefs: async () => [],
  unreachableOutputRefError: () => "",
}));

import { dispatchDueOwedEvents, registerReactor } from "@synap/events";
import { countAgentWritesTodayUtc } from "@synap/database/agent-governance";
import { completeFocusSession } from "../complete-session.js";
import { answerExpectedOutput } from "../answer-slot.js";
import { pgliteAllTablesDdl } from "../../../__tests__/pglite-ddl.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const M0502 = readFileSync(
  resolve(HERE, "../../../../../database/migrations/0502_event_outbox.sql"),
  "utf8"
);

const USER = "user-facts-once";
const COUNTER = "test-session-fact-counter";
const LABEL = "The go-ahead";

/** Every delivery the counting reactor saw, per `<action>:<session>`. */
const seen = new Map<
  string,
  Array<{
    eventId?: string | null;
    durable?: boolean;
    owedDelivery?: "full" | "shadow" | "signal" | "log";
  }>
>();
/** pg-boss, faked: the built-in reactors enqueue into it. */
const boss = { send: vi.fn(async () => "job") };

const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

beforeAll(async () => {
  await h.init();
  // Every schema table (the doors read beside the session), then the REAL
  // event outbox: its `seq`, its defaults and its partial indexes.
  await h.client!.exec(pgliteAllTablesDdl());
  await h.client!.exec(`DROP TABLE IF EXISTS "event_outbox"`);
  await h.client!.exec(M0502);
  (globalThis as Record<string, unknown>).__synap_pg_boss__ = boss;
  registerReactor({
    id: COUNTER,
    match: (p) =>
      p.subjectType === "focus_session" &&
      (p.action === "closed" || p.action === "slot_answered"),
    async handler(p) {
      const key = `${p.action}:${p.subjectId}`;
      seen.set(key, [
        ...(seen.get(key) ?? []),
        {
          eventId: p.eventId,
          durable: p.durable,
          owedDelivery: p.owedDelivery,
        },
      ]);
    },
  });
}, 180_000);

beforeEach(() => {
  h.crash = false;
});

/** An active session; `asking`: with one slot owed by the person. */
async function session(asking: boolean): Promise<string> {
  const id = randomUUID();
  const slots = asking
    ? [
        {
          kind: "document",
          label: LABEL,
          owner: "human",
          owedSince: "2026-12-01T00:00:00.000Z",
        },
      ]
    : [];
  await q(
    `insert into focus_sessions (id, user_id, goal, status, expected_outputs, agent_ids, metadata, created_at, updated_at, started_at)
     values ($1, $2, 'g', 'active', $3::jsonb, '{}', '{}'::jsonb, now(), now(), now())`,
    [id, USER, JSON.stringify(slots)]
  );
  return id;
}

/** The fact's outbox row (one per session and type). */
async function factOf(id: string, type: string) {
  const r = await q<{
    id: string;
    delivered: string[] | null;
    emitted: boolean;
    payload: { delivery: string };
  }>(
    `select id, delivered, emitted_at is not null as emitted, payload from event_outbox where subject_key = $1 and type = $2`,
    [`focus_session:${id}`, type]
  );
  expect(r.rows, `one owed ${type}`).toHaveLength(1);
  return r.rows[0]!;
}

async function eventRows(factId: string, type: string): Promise<number> {
  const r = await q<{ n: number }>(
    `select count(*)::int as n from events where id = $1 and type = $2`,
    [factId, type]
  );
  return r.rows[0]!.n;
}

const close = (id: string, cause?: Record<string, unknown>) =>
  completeFocusSession({
    sessionId: id,
    userId: USER,
    ...(cause ? { cause: cause as never } : {}),
  });
const answer = (id: string, cause?: Record<string, unknown>) =>
  answerExpectedOutput({
    sessionId: id,
    userId: USER,
    expectedLabel: LABEL,
    text: "Go ahead",
    messageId: null,
    ...(cause ? { cause: cause as never } : {}),
  });

const FACTS = [
  {
    name: "a close",
    action: "closed",
    type: "focus_session.closed.completed",
    act: close,
    asking: false,
  },
  {
    name: "an answer",
    action: "slot_answered",
    type: "focus_session.slot_answered.completed",
    act: answer,
    asking: true,
  },
] as const;

describe("each session fact reaches every reactor exactly once, through the outbox", () => {
  for (const f of FACTS) {
    it(`${f.name}: once, durable, one events row, the outbox row delivered`, async () => {
      const id = await session(f.asking);
      await f.act(id);

      const fact = await factOf(id, f.type);
      expect(fact.payload.delivery).toBe("full");
      // `owedDelivery` is set only by the outbox's own delivery (never by a
      // door's older emit): a reactor that must hear a fact only durably
      // (reactions, R4) requires it.
      expect(seen.get(`${f.action}:${id}`)).toEqual([
        { eventId: fact.id, durable: true, owedDelivery: "full" },
      ]);
      expect(await eventRows(fact.id, f.type)).toBe(1);
      expect(fact.emitted).toBe(true);
      expect(fact.delivered).toContain(COUNTER);
    });

    it(`${f.name}: owed with the chain its move came with, so a fact rule counts it (R4)`, async () => {
      const cause = {
        by: "reaction",
        reactionId: "r-loop",
        transitionId: randomUUID(),
        chainId: randomUUID(),
        depth: 3,
      };
      const id = await session(f.asking);
      await f.act(id, cause);
      const r = await q<{ cause: unknown }>(
        `select cause from event_outbox where subject_key = $1 and type = $2`,
        [`focus_session:${id}`, f.type]
      );
      expect(r.rows).toEqual([{ cause }]);

      // Without one, it starts a chain.
      const own = await session(f.asking);
      await f.act(own);
      const none = await q<{ cause: unknown }>(
        `select cause from event_outbox where subject_key = $1 and type = $2`,
        [`focus_session:${own}`, f.type]
      );
      expect(none.rows).toEqual([{ cause: null }]);
    });

    it(`${f.name}: a crash after the commit is delivered by the sweep, once`, async () => {
      const id = await session(f.asking);
      h.crash = true;
      await f.act(id);
      h.crash = false;

      const owed = await factOf(id, f.type);
      expect(owed.emitted).toBe(false);
      expect(seen.get(`${f.action}:${id}`)).toBeUndefined();
      expect(await eventRows(owed.id, f.type)).toBe(0);

      // Past the sweep grace (the inline dispatch's window).
      await q(
        `update event_outbox set created_at = now() - interval '5 minutes' where id = $1`,
        [owed.id]
      );
      await dispatchDueOwedEvents();
      await dispatchDueOwedEvents(); // nothing left to deliver

      const delivered = await factOf(id, f.type);
      expect(delivered.emitted).toBe(true);
      expect(seen.get(`${f.action}:${id}`)).toEqual([
        { eventId: owed.id, durable: true, owedDelivery: "full" },
      ]);
      expect(await eventRows(owed.id, f.type)).toBe(1);
    });
  }
});

describe("an agent's session fact spends none of its daily write budget", () => {
  it("an agent close names the agent and leaves countAgentWritesTodayUtc where it was", async () => {
    const AGENT = randomUUID();
    const id = await session(false);
    const before = await countAgentWritesTodayUtc(h.db as never, AGENT);
    await completeFocusSession({
      sessionId: id,
      userId: USER,
      agentUserId: AGENT,
    });

    const fact = await factOf(id, "focus_session.closed.completed");
    expect(fact.emitted).toBe(true);
    const row = await q<{
      agent_user_id: string | null;
      is_agent: boolean | null;
    }>(`select agent_user_id, is_agent from events where id = $1`, [fact.id]);
    expect(row.rows).toEqual([{ agent_user_id: AGENT, is_agent: null }]);
    expect(await countAgentWritesTodayUtc(h.db as never, AGENT)).toBe(before);
  });
});
