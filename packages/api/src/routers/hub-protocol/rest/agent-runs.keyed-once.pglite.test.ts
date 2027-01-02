/**
 * A RETRIED AGENT RUN IS RECORDED ONCE (durable events E-δ1, the doors from
 * outside), on one PGlite with the REAL door (`POST /agent-runs`), the REAL
 * `oweEvent` / `dispatchOwed` / sweeper, the REAL `event_outbox` (migration
 * 0502, its `event_outbox_dedupe_uq` index) and the REAL
 * `EventRepository.append`:
 *
 *  - the same sender key twice (a satellite's retry after a timeout): ONE
 *    owed row, ONE `events` row, both answers name the same run, and a failed
 *    run notifies ONCE. Negative control: owe without the key and the retry
 *    owes a second row (this case goes red);
 *  - two different keys: two runs, two rows; no key: every call is a run;
 *  - a rollback owes nothing: the transaction that owed the run aborts, so no
 *    outbox row, no `events` row and no notification, and the sender's retry
 *    with the same key is then recorded, once;
 *  - the run's telemetry columns (cost, tokens, latency, status, its request
 *    chain) land on its ONE `events` row, inline and on a sweep after the
 *    inline delivery was lost.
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
    /** The transaction aborts right after the run was owed in it. */
    abortAfterOwe: false,
    /** Every owe waits on this while set: requests held IN FLIGHT together. */
    holdOwe: null as null | Promise<void>,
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
    // The loader reads the package's own pool: named here.
    loadAgentDisplayName: async () => "Brand reviewer",
    // The REAL repository on this PGlite: the run's ONE `events` row is
    // appended through it, as on a pod.
    eventRepository: new EventRepository({
      unsafe: async (text: string, params: unknown[]) =>
        (await h.client!.query(text, params)).rows,
    }),
  };
});
vi.mock("@synap/events", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const owe = actual.oweEvent as (tx: unknown, f: unknown) => Promise<unknown>;
  const dispatch = actual.dispatchOwed as (o: unknown) => Promise<number>;
  return {
    ...actual,
    // The REAL owe; the test may abort its transaction right after it.
    oweEvent: async (tx: unknown, f: unknown) => {
      if (h.holdOwe) await h.holdOwe;
      const owed = await owe(tx, f);
      if (h.abortAfterOwe) throw new Error("the transaction aborts (test)");
      return owed;
    },
    // The REAL dispatch, unless the test kills the process first.
    dispatchOwed: async (owed: unknown) => (h.crash ? 0 : dispatch(owed)),
  };
});

const notify = vi.hoisted(() => ({
  // Leaves its row, as the service does: the alert's cooldown probe reads it.
  create: vi.fn(async (input: unknown) => {
    const n = input as { userId: string; type: string; groupKey: string };
    await h.client!.query(
      `insert into notifications (user_id, type, category, title, body, source_type, group_key)
       values ($1, $2, 'ai', 't', 'b', 'agent', $3)`,
      [n.userId, n.type, n.groupKey]
    );
    return "notif-pod";
  }),
  createForWorkspace: vi.fn(async (_input: unknown) => ["notif-ws"]),
}));
vi.mock("../../../notifications/NotificationService.js", () => ({
  NotificationService: notify,
}));

import { OpenAPIHono } from "@hono/zod-openapi";
import { dispatchDueOwedEvents } from "@synap/events";
import { pgliteAllTablesDdl } from "../../../__tests__/pglite-ddl.js";
import { registerEventsRoutes } from "./events.js";
import { guardHubWrites } from "../_middleware/guarded-write.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const M0502 = readFileSync(
  resolve(HERE, "../../../../../database/migrations/0502_event_outbox.sql"),
  "utf8"
);

const USER = "user-agent-runs-keyed";
const TYPE = "agentRun.create.completed";

const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params).then((r) => r.rows);

/** `guarded`: behind the Hub write wrapper, as `hub-protocol-rest.ts` serves it. */
function buildApp(guarded = false) {
  const app = new OpenAPIHono();
  app.use("*", async (c, next) => {
    c.set("scopes" as never, ["hub-protocol.write"] as never);
    c.set("userId" as never, USER as never);
    c.set("agentUserId" as never, "agent-1" as never);
    // Two agent hosts of one user are two api keys.
    const apiKey = c.req.header("x-test-api-key");
    if (apiKey) c.set("apiKeyId" as never, apiKey as never);
    await next();
  });
  if (guarded) guardHubWrites(app);
  registerEventsRoutes(app as never);
  return app;
}
const app = buildApp();
const servedApp = buildApp(true);

/** A run report, as a satellite sends it; `key` in the header, `bodyKey` in the body. */
async function report(
  run: Record<string, unknown>,
  opts: {
    key?: string;
    bodyKey?: string;
    apiKey?: string;
    /** Through the Hub write wrapper (`servedApp`). */
    served?: boolean;
  } = {}
) {
  const res = await (opts.served ? servedApp : app).request("/agent-runs", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(opts.key ? { "Idempotency-Key": opts.key } : {}),
      ...(opts.apiKey ? { "x-test-api-key": opts.apiKey } : {}),
    },
    body: JSON.stringify({
      ...run,
      ...(opts.bodyKey ? { idempotencyKey: opts.bodyKey } : {}),
    }),
  });
  return {
    status: res.status,
    body: (await res.json()) as {
      eventId?: string;
      runId?: string;
      duplicate?: boolean;
    },
  };
}

/** A run of its own: its summary names it in the rows. */
function run(over: Record<string, unknown> = {}) {
  return {
    agentUserId: "agent-1",
    agentType: "meta",
    latencyMs: 1234,
    toolCount: 2,
    tokensIn: 100,
    tokensOut: 20,
    costUsd: 0.0163,
    runStatus: "succeeded",
    correlationId: randomUUID(),
    summary: `run ${randomUUID()}`,
    ...over,
  };
}

/** The owed rows of one run report (by its summary). */
const owedRows = (summary: string) =>
  q<{ id: string; dedupe_key: string | null; emitted: boolean }>(
    `select id, dedupe_key, emitted_at is not null as emitted from event_outbox
     where type = $1 and payload->'data'->>'summary' = $2`,
    [TYPE, summary]
  );

/** The `events` rows of one run report (by its summary). */
const eventRows = (summary: string) =>
  q<{
    id: string;
    subject_id: string;
    is_agent: boolean | null;
    agent_user_id: string | null;
    cost_usd: string | number | null;
    tokens_in: number | null;
    latency_ms: number | null;
    run_status: string | null;
    correlation_id: string | null;
  }>(
    `select id, subject_id, is_agent, agent_user_id, cost_usd, tokens_in,
            latency_ms, run_status, correlation_id
       from events where type = $1 and data->>'summary' = $2`,
    [TYPE, summary]
  );

beforeAll(async () => {
  await h.init();
  // Every schema table, then the REAL event outbox: its `seq`, its defaults
  // and its partial unique index on the dedupe key.
  await h.client!.exec(pgliteAllTablesDdl());
  await h.client!.exec(`DROP TABLE IF EXISTS "event_outbox"`);
  await h.client!.exec(M0502);
}, 180_000);

beforeEach(async () => {
  // The alert's cooldown reads the notifications the mock leaves: each test
  // starts with none.
  await h.client!.query(`delete from notifications`);
  h.crash = false;
  h.abortAfterOwe = false;
  notify.create.mockClear();
  notify.createForWorkspace.mockClear();
});

describe("POST /agent-runs: a retried run is recorded once", () => {
  it("the same key twice: one owed row, one events row, the same run, one notification", async () => {
    const r = run({ runStatus: "failed", errorMessage: "boom" });
    const key = `retry-${randomUUID()}`;
    const first = await report(r, { key });
    const retry = await report(r, { key });

    expect(first.status).toBe(200);
    expect(retry.status).toBe(200);
    expect(first.body.duplicate).toBeUndefined();
    expect(retry.body.duplicate).toBe(true);
    // The retry answers the FIRST run.
    expect(retry.body.runId).toBe(first.body.runId);
    expect(retry.body.eventId).toBe(first.body.eventId);

    const owed = await owedRows(r.summary);
    expect(owed, "one owed row").toHaveLength(1);
    expect(owed[0]!.dedupe_key).toBe(`agent-run:${USER}:agent-1:${key}`);
    expect(owed[0]!.emitted, "delivered inline").toBe(true);
    const rows = await eventRows(r.summary);
    expect(rows, "one events row").toHaveLength(1);
    expect(rows[0]!.id).toBe(first.body.eventId);
    expect(rows[0]!.subject_id).toBe(first.body.runId);
    // A failed run alerts its owner once, never again on the retry.
    expect(notify.create).toHaveBeenCalledTimes(1);
  });

  it("the key in the body counts as the header's", async () => {
    const r = run();
    const key = `body-${randomUUID()}`;
    await report(r, { bodyKey: key });
    const retry = await report(r, { bodyKey: key });
    expect(retry.body.duplicate).toBe(true);
    expect(await owedRows(r.summary)).toHaveLength(1);
    expect(await eventRows(r.summary)).toHaveLength(1);
  });

  it("a retry whose first request died before its alert still alerts, once", async () => {
    const r = run({ runStatus: "failed", errorMessage: "boom" });
    const key = `alert-${randomUUID()}`;
    // The first request owed and delivered the run, then lost its alert.
    notify.create.mockRejectedValueOnce(new Error("notify down"));
    await report(r, { key });
    const retry = await report(r, { key });
    expect(retry.body.duplicate).toBe(true);
    expect(notify.create, "the duplicate ran the alert").toHaveBeenCalledTimes(
      2
    );
    // ...and the cooldown stops a third.
    await report(r, { key });
    expect(notify.create).toHaveBeenCalledTimes(2);
    expect(await owedRows(r.summary)).toHaveLength(1);
    expect(await eventRows(r.summary)).toHaveLength(1);
  });

  it("two agent hosts of one user with the same key: two runs, not one duplicate", async () => {
    const r = run();
    const key = `shared-${randomUUID()}`;
    const a = await report(r, { key, apiKey: "key-host-a" });
    const b = await report(r, { key, apiKey: "key-host-b" });
    expect(b.body.duplicate).toBeUndefined();
    expect(b.body.runId).not.toBe(a.body.runId);
    expect(await owedRows(r.summary)).toHaveLength(2);
    // Each host's own retry is still one run.
    const again = await report(r, { key, apiKey: "key-host-a" });
    expect(again.body.duplicate).toBe(true);
    expect(again.body.runId).toBe(a.body.runId);
    expect(await owedRows(r.summary)).toHaveLength(2);
  });

  it("an oversized key (header or body) is a 400, never a 500; nothing is owed", async () => {
    const r = run();
    const big = "k".repeat(257);
    const viaHeader = await report(r, { key: big });
    const viaBody = await report(r, { bodyKey: big });
    expect(viaHeader.status).toBe(400);
    expect(viaBody.status).toBe(400);
    expect(await owedRows(r.summary)).toHaveLength(0);
    // The longest allowed key is fine.
    const edge = await report(r, { key: "k".repeat(256) });
    expect(edge.status).toBe(200);
  });

  it("two different keys: two runs, two rows", async () => {
    const r = run();
    const a = await report(r, { key: `a-${randomUUID()}` });
    const b = await report(r, { key: `b-${randomUUID()}` });
    expect(a.body.runId).not.toBe(b.body.runId);
    expect(await owedRows(r.summary)).toHaveLength(2);
    expect(await eventRows(r.summary)).toHaveLength(2);
  });

  it("no key: every call is a run of its own (as before)", async () => {
    const r = run();
    await report(r);
    await report(r);
    const owed = await owedRows(r.summary);
    expect(owed).toHaveLength(2);
    expect(owed.every((o) => o.dedupe_key === null)).toBe(true);
    expect(await eventRows(r.summary)).toHaveLength(2);
  });

  it("a rollback owes nothing, and the sender's retry is then recorded once", async () => {
    const r = run({ runStatus: "failed", errorMessage: "boom" });
    const key = `rollback-${randomUUID()}`;
    h.abortAfterOwe = true;
    const lost = await report(r, { key });
    expect(lost.status).toBeGreaterThanOrEqual(500);
    expect(await owedRows(r.summary), "nothing owed").toHaveLength(0);
    expect(await eventRows(r.summary), "nothing logged").toHaveLength(0);
    expect(notify.create).not.toHaveBeenCalled();

    h.abortAfterOwe = false;
    const retry = await report(r, { key });
    expect(retry.status).toBe(200);
    expect(retry.body.duplicate).toBeUndefined();
    expect(await owedRows(r.summary)).toHaveLength(1);
    expect(await eventRows(r.summary)).toHaveLength(1);
    expect(notify.create).toHaveBeenCalledTimes(1);
  });
});

describe("POST /agent-runs: the telemetry lands on the run's ONE events row", () => {
  it("inline: cost, tokens, latency, status, agent and request chain", async () => {
    const r = run();
    const res = await report(r, { key: `t-${randomUUID()}` });
    const [row] = await eventRows(r.summary);
    expect(row!.id).toBe(res.body.eventId);
    expect(Number(row!.cost_usd)).toBeCloseTo(0.0163);
    expect(row!.tokens_in).toBe(100);
    expect(row!.latency_ms).toBe(1234);
    expect(row!.run_status).toBe("succeeded");
    expect(row!.agent_user_id).toBe("agent-1");
    expect(row!.is_agent).toBe(true);
    expect(row!.correlation_id).toBe(r.correlationId);
  });

  it("on a sweep, after the inline delivery was lost: the same columns, once", async () => {
    const r = run();
    h.crash = true;
    const res = await report(r, { key: `s-${randomUUID()}` });
    expect(res.status).toBe(200);
    expect(await eventRows(r.summary), "not delivered yet").toHaveLength(0);
    h.crash = false;
    // The sweep only lists rows owed longer than OUTBOX_SWEEP_GRACE_SECONDS
    // (30s, database/services/outbox/engine.ts; not exported from the package
    // root), the inline dispatch's window: age the row well past it.
    await q(
      `update event_outbox set created_at = now() - interval '5 minutes'
        where type = $1 and payload->'data'->>'summary' = $2`,
      [TYPE, r.summary]
    );
    await dispatchDueOwedEvents();
    await dispatchDueOwedEvents();
    const rows = await eventRows(r.summary);
    expect(rows, "the sweep appends it once").toHaveLength(1);
    expect(rows[0]!.id).toBe(res.body.eventId);
    expect(Number(rows[0]!.cost_usd)).toBeCloseTo(0.0163);
    expect(rows[0]!.correlation_id).toBe(r.correlationId);
  });
});

describe("POST /agent-runs as served (behind the Hub write wrapper): the route's key is the truth (#2127)", () => {
  beforeAll(async () => {
    // The REAL write receipts (0531 + 0543): their claim index included.
    await h.client!.exec(`DROP TABLE IF EXISTS "write_receipts"`);
    for (const m of [
      "0531_write_receipts.sql",
      "0543_write_receipts_operations.sql",
    ])
      await h.client!.exec(
        readFileSync(
          resolve(HERE, `../../../../../database/migrations/${m}`),
          "utf8"
        )
      );
  });

  it("the same HEADER key twice: the retry says duplicate:true, as the body key does, and names the first run", async () => {
    const r = run();
    const key = `served-${randomUUID()}`;
    const first = await report(r, { key, served: true });
    const retry = await report(r, { key, served: true });
    expect(first.status).toBe(200);
    expect(retry.status).toBe(200);
    expect(first.body.duplicate).toBeUndefined();
    expect(retry.body.duplicate).toBe(true);
    expect(retry.body.runId).toBe(first.body.runId);
    expect(await owedRows(r.summary)).toHaveLength(1);
    expect(await eventRows(r.summary)).toHaveLength(1);
  });

  it("ONE length rule: a 1-character header key is the route's to accept (1-256), never the wrapper's 400", async () => {
    const r = run();
    const key = `${randomUUID().slice(0, 1)}`;
    const first = await report(r, {
      key,
      served: true,
      apiKey: `k-${key}-${randomUUID()}`,
    });
    expect(first.status).toBe(200);
    const big = await report(run(), { key: "k".repeat(257), served: true });
    expect(big.status).toBe(400);
  });

  it("two different header keys for the same body, IN FLIGHT together: two runs, never collapsed into the first", async () => {
    const r = run();
    // Both requests are held inside the route until both have entered the
    // wrapper: without the key in the fingerprint the second is the first's
    // running twin (409 IN_PROGRESS).
    let release!: () => void;
    h.holdOwe = new Promise<void>((done) => (release = done));
    try {
      const pa = report(r, { key: `a-${randomUUID()}`, served: true });
      await new Promise((tick) => setTimeout(tick, 50));
      const pb = report(r, { key: `b-${randomUUID()}`, served: true });
      await new Promise((tick) => setTimeout(tick, 50));
      release();
      const [a, b] = await Promise.all([pa, pb]);
      expect([a.status, b.status]).toEqual([200, 200]);
      expect(b.body.duplicate).toBeUndefined();
      expect(b.body.runId).not.toBe(a.body.runId);
    } finally {
      h.holdOwe = null;
    }
    expect(await owedRows(r.summary)).toHaveLength(2);
  });
});
