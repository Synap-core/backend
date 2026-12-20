/**
 * Orchestration facts are OWED with their write (wave "One wake door", lane
 * A), on PGlite with every @synap/database table and the event outbox as
 * shipped (0502):
 *
 *   - a hand-off (`attachSessionAgent`) writes the agent AND one owed
 *     `focus_session.agent_handed`, in its own transaction or the caller's;
 *     a rolled-back caller leaves neither; an attach that writes nothing owes
 *     nothing;
 *   - a Wait change (`createWait`, `fireWait`) owes its `wait.*` fact through
 *     the REAL door @synap/events registers (`WAIT_FACT_DOOR`), delivery
 *     "log", under the id the Wait door hands back; a rolled-back caller
 *     leaves no Wait and no fact; with no door registered the history row is
 *     appended to `events` directly, as before the door.
 *
 * A run's end (`focus_session.run_ended`) is proven where the run reports
 * are driven: `session-change-feed.pglite.test.ts`.
 *
 * Stubbed: the delivery after commit (`dispatchOwed`, recorded), so each
 * owed row stays readable.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
  db: null as unknown,
  dispatched: [] as unknown[],
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const schema = await import("@synap/database/schema");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  h.db = drizzle(client, { schema });
  return { ...actual, db: h.db, getDb: async () => h.db };
});
vi.mock("@synap/events", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@synap/events")>()),
  dispatchOwed: async (owed: unknown) => {
    h.dispatched.push(owed);
    return 0;
  },
}));

import {
  createWait,
  fireWait,
  registerWaitFactDoor,
  type WaitsExecutor,
} from "@synap/database";
import { WAIT_FACT_DOOR } from "@synap/events";
import { pgliteAllTablesDdl } from "../../../__tests__/pglite-ddl.js";
import { attachSessionAgent } from "../attach-session-agent.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const M0502 = readFileSync(
  resolve(HERE, "../../../../../database/migrations/0502_event_outbox.sql"),
  "utf8"
);

const OWNER = "11111111-1111-4111-8111-111111111111";
const AGENT = "22222222-2222-4222-8222-222222222222";
const WS = "33333333-3333-4333-8333-333333333333";

const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params).then((r) => r.rows);
const db = () =>
  h.db as WaitsExecutor & {
    transaction: <T>(fn: (tx: unknown) => Promise<T>) => Promise<T>;
  };

/** Owed rows of one subject, oldest first. */
const owed = (subjectKey: string) =>
  q<{
    id: string;
    type: string;
    user_id: string;
    workspace_id: string | null;
    payload: {
      subjectType: string;
      subjectId: string;
      action: string;
      delivery: string;
      data: Record<string, unknown>;
    };
  }>(
    `select id, type, user_id, workspace_id, payload from event_outbox where subject_key = $1 order by seq`,
    [subjectKey]
  );

async function session(): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into focus_sessions (id, user_id, workspace_id, goal, title, status, expected_outputs, agent_ids, metadata, criteria, created_at, updated_at, started_at)
     values ($1, $2, $3, 'Ship it', 'Ship it', 'active', '[]'::jsonb, '{}', '{}'::jsonb, '[]'::jsonb, now(), now(), now())`,
    [id, OWNER, WS]
  );
  return id;
}

const agentsOf = async (id: string) =>
  (
    await q<{ agent_ids: string[] }>(
      `select agent_ids from focus_sessions where id = $1`,
      [id]
    )
  )[0]!.agent_ids;

const waitInput = (subjectId: string) => ({
  userId: OWNER,
  workspaceId: WS,
  subjectType: "focus_session" as const,
  subjectId,
  until: { moves: `focus_session:${randomUUID()}` },
  then: { kind: "notify" as const },
  origin: "test",
});

beforeAll(async () => {
  await h.client!.exec(pgliteAllTablesDdl());
  await h.client!.exec(`DROP TABLE IF EXISTS "event_outbox"`);
  await h.client!.exec(M0502);
  await q(
    `insert into users (id, email, name, user_type) values ($1, 'o@x.test', 'Owner', 'human'), ($2, 'a@x.test', 'Agent', 'agent')`,
    [OWNER, AGENT]
  );
}, 120_000);

afterAll(() => {
  registerWaitFactDoor(WAIT_FACT_DOOR);
});

describe("a hand-off is an owed fact (focus_session.agent_handed)", () => {
  it("the attach writes the agent AND one owed fact, delivered after commit", async () => {
    const s = await session();
    h.dispatched.length = 0;
    const result = await attachSessionAgent({
      sessionId: s,
      agentId: AGENT,
      userId: OWNER,
    });
    expect(result).toMatchObject({ status: "attached", added: true });
    expect(await agentsOf(s)).toEqual([AGENT]);

    const facts = await owed(`focus_session:${s}`);
    expect(facts).toHaveLength(1);
    expect(facts[0]).toMatchObject({
      type: "focus_session.agent_handed.completed",
      user_id: OWNER,
      workspace_id: WS,
      payload: {
        subjectType: "focus_session",
        subjectId: s,
        action: "agent_handed",
        delivery: "full",
        data: {
          sessionId: s,
          agentUserId: AGENT,
          role: null,
          rehanded: false,
          viaProposalId: null,
        },
      },
    });
    expect(h.dispatched).toEqual([
      expect.objectContaining({ id: facts[0]!.id }),
    ]);

    // Attached again: nothing written, nothing owed.
    await attachSessionAgent({ sessionId: s, agentId: AGENT, userId: OWNER });
    expect(await owed(`focus_session:${s}`)).toHaveLength(1);
  });

  it("in a caller's transaction that rolls back: no agent and no fact", async () => {
    const s = await session();
    const handedBack: unknown[] = [];
    await expect(
      db().transaction(async (tx) => {
        await attachSessionAgent({
          sessionId: s,
          agentId: AGENT,
          userId: OWNER,
          tx: tx as never,
          owedAfterCommit: handedBack as never,
        });
        // Owed inside it, handed back for the caller to deliver after ITS
        // commit (none comes). PGlite has one connection: nothing is read
        // outside the open transaction here.
        expect(handedBack).toHaveLength(1);
        throw new Error("the caller's write failed");
      })
    ).rejects.toThrow(/caller's write failed/);
    expect(await agentsOf(s)).toEqual([]);
    expect(await owed(`focus_session:${s}`)).toEqual([]);
  });
});

describe("a Wait's history is owed through the registered door (wait.*)", () => {
  it("a Wait made and fired owes wait.created then wait.fired, delivery log, under the ids it hands back", async () => {
    const subject = randomUUID();
    const made = await createWait(db(), waitInput(subject));
    expect(made.status).toBe("created");
    if (made.status !== "created") return;
    const fired = await fireWait(db(), { id: made.wait.id });
    expect(fired.status).toBe("settled");
    if (fired.status !== "settled") return;

    const facts = await owed(`wait:${made.wait.id}`);
    expect(facts.map((f) => [f.id, f.type, f.payload.delivery])).toEqual([
      [made.eventId, "wait.created", "log"],
      [fired.eventId, "wait.fired", "log"],
    ]);
    expect(facts[1]).toMatchObject({
      user_id: OWNER,
      workspace_id: WS,
      payload: {
        subjectType: "wait",
        subjectId: made.wait.id,
        action: "fired",
        data: { waitId: made.wait.id, state: "fired", outcomeCode: "met" },
      },
    });
    // Owed, not appended beside it: the sweeper appends the one events row.
    expect(
      await q(
        `select id from events where subject_type = 'wait' and subject_id = $1`,
        [made.wait.id]
      )
    ).toEqual([]);
  });

  it("a Wait made in a caller's transaction that rolls back: no Wait, no fact", async () => {
    const subject = randomUUID();
    let waitId: string | null = null;
    await expect(
      db().transaction(async (tx) => {
        const made = await createWait(tx as WaitsExecutor, waitInput(subject));
        if (made.status === "created") waitId = made.wait.id;
        throw new Error("the caller's write failed");
      })
    ).rejects.toThrow(/caller's write failed/);
    expect(waitId).not.toBeNull();
    expect(
      await q(`select id from waits where subject_id = $1`, [subject])
    ).toEqual([]);
    expect(await owed(`wait:${waitId}`)).toEqual([]);
  });

  it("with no door registered, the history row is appended to events in the same transaction, as before", async () => {
    registerWaitFactDoor(null);
    try {
      const made = await createWait(db(), waitInput(randomUUID()));
      expect(made.status).toBe("created");
      if (made.status !== "created") return;
      expect(await owed(`wait:${made.wait.id}`)).toEqual([]);
      expect(
        await q<{ id: string; type: string }>(
          `select id, type from events where subject_type = 'wait' and subject_id = $1`,
          [made.wait.id]
        )
      ).toEqual([{ id: made.eventId, type: "wait.created" }]);
    } finally {
      registerWaitFactDoor(WAIT_FACT_DOOR);
    }
  });
});
