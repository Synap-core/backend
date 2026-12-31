/**
 * A decision linked to a pull request: once a `dev.pr_merged` fact for it is
 * recorded, the decision's needs-you row asks to accept it instead of to
 * decide. A session it names does the same once closed with its work done.
 */
import { describe, it, expect, beforeAll, vi } from "vitest";
import { randomUUID } from "node:crypto";

vi.setConfig({ testTimeout: 180_000 });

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

vi.mock("../../../../database/dist/client-pg.js", () => h.clientPgModule());
vi.mock("../../../../database/src/client-pg.js", () => h.clientPgModule());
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

import { DEV_LOOP_EVENT_TYPES } from "@synap-core/types";
import { pgliteAllTablesDdl } from "../../__tests__/pglite-ddl.js";
import { listProposedDecisionsPerson } from "./proposed-decisions.js";
import {
  signalFromLandedNeed,
  signalsFromAccessRequests,
} from "./needs-you-union.js";

const USER = "user-decision-realised";
const q = (sql: string, params?: unknown[]) => h.client!.query(sql, params);

beforeAll(async () => {
  await h.init();
  await h.client!.exec(pgliteAllTablesDdl());
}, 180_000);

async function decision(title: string, realisedBy: string): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into entities (id, user_id, type, title, properties, status, created_by_kind, created_at, updated_at)
     values ($1, $2, 'decision', $3, $4::jsonb, 'proposed', 'ai_agent', now(), now())`,
    [
      id,
      USER,
      title,
      JSON.stringify({ decisionStatus: "proposed", realisedBy }),
    ]
  );
  return id;
}

const merged = (userId: string, number: number) =>
  q(
    `insert into events (id, user_id, type, subject_id, subject_type, data, timestamp)
     values ($1, $2, $3, $4, 'observation', $5::jsonb, now())`,
    [
      randomUUID(),
      userId,
      DEV_LOOP_EVENT_TYPES.prMerged,
      `acme/api#${number}`,
      JSON.stringify({ repo: "acme/api", number, intoDefault: true }),
    ]
  );

const titleOf = async (id: string) => {
  const { rows } = await listProposedDecisionsPerson({ userId: USER });
  return signalFromLandedNeed(rows.find((r) => r.id === id)!).title;
};

describe("a decision is done once what carries it out is seen", () => {
  it("reads Done in <PR>: accept it? after the merge fact", async () => {
    const id = await decision("Use health.read", "pr:acme/api#7");
    expect(await titleOf(id)).toContain("Decide");

    // Another person's fact about the same PR moves nothing.
    await merged("someone-else", 7);
    expect(await titleOf(id)).toContain("Decide");

    await merged(USER, 7);
    expect(await titleOf(id)).toBe(
      'Done in api#7: accept it? "Use health.read"'
    );
  });

  it("does the same once the session it names closed with its work done", async () => {
    const sessionId = randomUUID();
    await q(
      `insert into focus_sessions (id, user_id, goal, title, status, expected_outputs, created_at, updated_at)
       values ($1, $2, 'g', 'Ship the door', 'active', '[]'::jsonb, now(), now())`,
      [sessionId, USER]
    );
    const id = await decision("One door", `focus_session:${sessionId}`);
    expect(await titleOf(id)).toContain("Decide");

    await q(`update focus_sessions set status = 'closed' where id = $1`, [
      sessionId,
    ]);
    expect(await titleOf(id)).toBe(
      'Done in Ship the door: accept it? "One door"'
    );
  });

  it("offers Accept on the card only once it is realised", async () => {
    const ready = await decision("Accept me", "pr:acme/api#10");
    const waiting = await decision("Still open", "pr:acme/api#11");
    await merged(USER, 10);

    const { rows } = await listProposedDecisionsPerson({ userId: USER });
    const card = (id: string) =>
      signalFromLandedNeed(rows.find((r) => r.id === id)!);
    expect(card(ready).target).toEqual({ kind: "entity", id: ready });
    expect(card(ready).action).toEqual({
      kind: "door",
      door: "decision:accept",
      label: "Accept",
      secondary: ["target:open"],
    });
    expect(card(waiting).action).toMatchObject({
      kind: "door",
      door: "target:open",
    });
    expect(card(waiting).action).not.toHaveProperty("secondary");
  });

  it("keeps its own card while the other decisions fold into one row", async () => {
    const ready = await decision("Ready one", "pr:acme/api#8");
    const waiting = await decision("Not yet", "pr:acme/api#9");
    await merged(USER, 8);

    const { rows } = await listProposedDecisionsPerson({ userId: USER });
    const signals = signalsFromAccessRequests({
      issuers: [],
      applications: [],
      landed: rows.filter((r) => r.id === ready || r.id === waiting),
    });
    expect(signals.map((s) => [s.target?.kind, s.target?.id])).toEqual([
      ["entity", ready],
      ["decision-set", waiting],
    ]);
    expect(signals[0]!.title).toBe('Done in api#8: accept it? "Ready one"');
  });
});
