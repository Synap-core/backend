/**
 * EVIDENCE UNDER THE CHECK'S OWN KEY. A billing run posted good evidence twice
 * under `payment-matched`, the check's key; the pod only read
 * `payment-reference`, the name the check expects, and never said so. Through
 * the real doors an agent uses (`synap_evaluate_session` and Hub
 * `POST /focus-sessions/:id/evidence`), on PGlite, with the real ledger.
 */
import { describe, it, expect, vi, beforeAll } from "vitest";
import { randomUUID } from "node:crypto";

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
vi.mock("@synap/database", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  db: await h.init(),
  getDb: async () => h.init(),
}));
vi.mock("@synap/jobs", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  broadcastNotification: vi.fn(async () => undefined),
}));
vi.mock("@synap/events", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  dispatchLifecycleTransition: vi.fn(async () => undefined),
  getBoss: () => ({ send: async () => null }),
}));
vi.mock("../../../lib/event-helpers.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  logRequested: async () => undefined,
}));
vi.mock("../../../utils/domain-event-bridge.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  emitHubRealtimeEvent: vi.fn(),
}));

import { OpenAPIHono } from "@hono/zod-openapi";
import { pgliteAllTablesDdl } from "../../../__tests__/pglite-ddl.js";
import type {
  HubHono,
  HubVariables,
} from "../../../routers/hub-protocol/rest/_shared.js";
import { registerFocusSessionsRoutes } from "../../../routers/hub-protocol/rest/focus-sessions.js";
import { sessionEvaluationHandlers } from "../../../routers/mcp/handlers/session-evaluation.js";

const OWNER = randomUUID();
const q = async <T>(sql: string, params?: unknown[]) =>
  (await h.client!.query<T>(sql, params)).rows;

type Posted = Record<string, { passed: boolean; detail?: string }>;
interface Answer {
  results: Array<{ key: string; status: string; reason?: string }>;
  close?: string;
}

async function throughMcp(sessionId: string, evidence?: Posted) {
  const out = (await sessionEvaluationHandlers.synap_evaluate_session({
    toolName: "synap_evaluate_session",
    args: { sessionId, ...(evidence ? { evidence } : {}) },
    userId: OWNER,
    apiKeyScopes: ["mcp.write"],
    agentUserId: null,
  } as never)) as { content: Array<{ text: string }> };
  return JSON.parse(out.content[0]!.text) as Answer;
}
async function throughHub(sessionId: string, evidence: Posted = {}) {
  const app: HubHono = new OpenAPIHono<{ Variables: HubVariables }>();
  app.use("*", async (c, next) => {
    c.set("userId", OWNER);
    c.set("scopes", ["hub-protocol.write"]);
    await next();
  });
  registerFocusSessionsRoutes(app);
  const res = await app.request(`/focus-sessions/${sessionId}/evidence`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ evidence }),
  });
  expect(res.status).toBe(200);
  return (await res.json()) as Answer;
}

const check = (key: string, evidenceKey: string, stageKey?: string) => ({
  key,
  statement: `Check ${key}`,
  check: { kind: "evidence", evidenceKey },
  ...(stageKey ? { stageKey } : {}),
});
const PAYMENT = check("payment-matched", "payment-reference");

async function session(
  criteria: unknown[],
  at: { stages?: string[]; stage?: string } = {}
): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into focus_sessions (id, user_id, goal, status, criteria, expected_outputs, stages, current_stage, metadata, agent_ids, started_at, created_at, updated_at)
     values ($1, $2, 'Bill a client', 'active', $3::jsonb, '[]'::jsonb, $4::jsonb, $5, '{}'::jsonb, '{}', now(), now(), now())`,
    [
      id,
      OWNER,
      JSON.stringify(criteria),
      JSON.stringify((at.stages ?? []).map((key) => ({ key, name: key }))),
      at.stage ?? null,
    ]
  );
  return id;
}
const graded = (id: string) =>
  q<{ criterion_key: string; verdict: string; evidence: Posted }>(
    `select criterion_key, verdict, evidence from session_evaluations where session_id = $1 order by criterion_key`,
    [id]
  );
const reasonOf = (a: Answer, key: string) =>
  a.results.find((r) => r.key === key)?.reason;

beforeAll(async () => {
  await h.init();
  await h.client!.exec(pgliteAllTablesDdl());
  await q(
    `insert into users (id, email, name, user_type) values ($1, 'a@x.test', 'Owner', 'human')`,
    [OWNER]
  );
}, 180_000);

describe.each([
  ["synap_evaluate_session", throughMcp],
  ["Hub POST /focus-sessions/:id/evidence", throughHub],
])("%s", (_door, post) => {
  it("evidence under the check's own key counts, kept under the name it expects", async () => {
    const id = await session([PAYMENT]);
    await post(id, { "payment-matched": { passed: true, detail: "INV-7" } });
    const [row, ...more] = await graded(id);
    expect(more).toEqual([]);
    expect(row).toMatchObject({
      criterion_key: "payment-matched",
      verdict: "pass",
    });
    expect(JSON.stringify(row!.evidence)).toContain("payment-reference");
  });

  it("both names posted: the expected one decides", async () => {
    const id = await session([PAYMENT]);
    await post(id, {
      "payment-matched": { passed: true },
      "payment-reference": { passed: false },
    });
    expect(await graded(id)).toMatchObject([{ verdict: "fail" }]);
  });

  it("a key that is the expected name of another check is that check's, also once it passed", async () => {
    const id = await session([PAYMENT, check("sent", "payment-matched")]);
    for (let i = 0; i < 2; i++) {
      const a = await post(id, { "payment-matched": { passed: true } });
      expect(reasonOf(a, "payment-matched")).toBe(
        'No evidence posted under "payment-reference"; you posted: payment-matched.'
      );
      expect((await graded(id)).map((r) => r.criterion_key)).toEqual(["sent"]);
    }
  });

  it("the name is shared: says which other check one post answers", async () => {
    const id = await session([PAYMENT, check("late", "payment-reference")]);
    const a = await post(id, { paid: { passed: true } });
    expect(reasonOf(a, "payment-matched")).toBe(
      'No evidence posted under "payment-reference" (it answers late too); you posted: paid.'
    );
  });

  it("nothing fits: names what is expected and what came, and records nothing", async () => {
    const id = await session([PAYMENT]);
    const wrong = await post(id, {
      "bank-line": { passed: true },
      paid: { passed: true },
    });
    expect(reasonOf(wrong, "payment-matched")).toBe(
      'No evidence posted under "payment-reference"; you posted: bank-line, paid.'
    );
    expect(await graded(id)).toEqual([]);
  });
});

describe("synap_evaluate_session", () => {
  it("nothing posted: names what is expected, and so does what holds the close", async () => {
    const id = await session([PAYMENT, check("invoice", "invoice")]);
    const a = await throughMcp(id);
    expect(reasonOf(a, "payment-matched")).toBe(
      'No evidence posted under "payment-reference" yet.'
    );
    expect(a.close).toContain(
      'payment-matched (evidence: "payment-reference"), invoice.'
    );
  });

  it("a later stage's check posted for by its own key is graded, as by its expected name", async () => {
    const id = await session(
      [check("payment-matched", "payment-reference", "paid")],
      { stages: ["draft", "paid"], stage: "draft" }
    );
    expect(reasonOf(await throughMcp(id), "payment-matched")).toContain(
      "not reached"
    );
    await throughMcp(id, { "payment-matched": { passed: true } });
    expect(await graded(id)).toMatchObject([{ verdict: "pass" }]);
  });
});
