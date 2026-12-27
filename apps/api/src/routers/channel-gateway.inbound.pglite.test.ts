/**
 * `POST /inbound` of the channel gateway on a real Postgres (PGlite): the REAL
 * route, store, dispatcher and owe door. Only the AI service is faked.
 *
 *  - the message is stored and recorded with its `message.received` before the
 *    AI is asked; one that could not be stored is not a 2xx, and asks nothing;
 *  - the same key again gives the same answer, with one message, one fact and
 *    one AI turn, and nothing in memory is needed for it;
 *  - a message whose recording failed is finished by the retry, once.
 *
 * NEGATIVE CONTROLS: in `recordGatewayMessage`, insert under a fresh id instead
 * of the row's (the duplicate), or drop `oweMessageEvent` (the fact); in the
 * route, continue after the store failed (the store test).
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

vi.setConfig({ testTimeout: 120_000 });

const h = vi.hoisted(() => {
  process.env.DATABASE_URL ??= "postgresql://test:test@localhost:5432/test";
  const state = {
    client: null as null | {
      exec: (sql: string) => Promise<unknown>;
      query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
    },
    db: null as unknown,
    /** What the AI was asked, and whether it is reachable. */
    asked: [] as string[],
    aiDown: false,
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

vi.mock("../../../../packages/database/dist/client-pg.js", () =>
  h.clientPgModule()
);
vi.mock("../../../../packages/database/src/client-pg.js", () =>
  h.clientPgModule()
);
vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const db = await h.init();
  return { ...actual, db, getDb: async () => db };
});
vi.mock("@synap/api", () => ({
  getAgentIdBySlug: async () => null,
  ensureAgentThread: async () => {
    throw new Error("not asked: the link names its channel");
  },
  getPodCallback: () => ({}),
  resolveIntelligenceService: async () => ({
    client: {
      sendMessage: async ({ query }: { query: string }) => {
        h.asked.push(query);
        if (h.aiDown) throw new Error("ai down");
        return { content: `answer ${h.asked.length}` };
      },
    },
  }),
}));

import { SQL } from "drizzle-orm";
import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
import * as schema from "@synap/database/schema";
import { dispatchInboundDelivery } from "@synap/events";
import {
  channelGatewayApp,
  registerChannelGatewayHandler,
} from "./channel-gateway.js";

const KEY = "gateway-test-key";
const OWNER = "gateway-owner";
const WS = randomUUID();
const CHANNEL = randomUUID();

/** CREATE TABLE from the drizzle definition: columns, types, literal defaults. */
function ddlFor(table: PgTable): string {
  const cfg = getTableConfig(table);
  const columns = cfg.columns.map((c) => {
    let type = c.getSQLType();
    if (/vector/.test(type) || c.columnType === "PgEnumColumn") type = "text";
    let def = "";
    const d = c.default as unknown;
    if (d !== undefined && !(d instanceof SQL)) {
      if (typeof d === "string") def = ` default '${d.replace(/'/g, "''")}'`;
      else if (typeof d === "number" || typeof d === "boolean")
        def = ` default ${d}`;
      else if (type.endsWith("[]")) def = ` default '{}'`;
      else def = ` default '${JSON.stringify(d).replace(/'/g, "''")}'::jsonb`;
    } else if (type.startsWith("timestamp") && c.hasDefault) {
      def = " default now()";
    } else if (c.primary && type === "uuid") {
      def = " default gen_random_uuid()";
    }
    return `"${c.name}" ${type}${c.primary ? " primary key" : ""}${def}`;
  });
  return `create table "${cfg.name}" (${columns.join(", ")});`;
}
const migration = (name: string) =>
  readFileSync(
    resolve(
      dirname(fileURLToPath(import.meta.url)),
      `../../../../packages/database/migrations/${name}`
    ),
    "utf8"
  );

const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params).then((r) => r.rows);
const count = async (sql: string) =>
  (await q<{ n: number }>(`select count(*)::int as n from ${sql}`))[0]!.n;

const send = (message: string, idempotencyKey?: string) =>
  channelGatewayApp.request("/inbound", {
    method: "POST",
    headers: { "content-type": "application/json", "x-channel-key": KEY },
    body: JSON.stringify({
      channel: "telegram",
      channelUserId: "tg-1",
      message,
      ...(idempotencyKey ? { idempotencyKey } : {}),
    }),
  });

beforeAll(async () => {
  process.env.CHANNEL_GATEWAY_KEY = KEY;
  await h.init();
  for (const t of [
    schema.channelConnections,
    schema.channels,
    schema.messages,
    schema.sessions,
    schema.inboundDeliveries,
  ]) {
    await h.client!.exec(ddlFor(t as unknown as PgTable));
  }
  await h.client!.exec(migration("0502_event_outbox.sql"));
  const index = migration("0500_inbound_deliveries_source.sql").match(
    /CREATE UNIQUE INDEX IF NOT EXISTS "inbound_deliveries_source_delivery_uq"[\s\S]*?;/
  );
  await h.client!.exec(index![0]);
  await q(
    `insert into channel_connections (channel, channel_user_id, user_id, workspace_id, default_channel_id)
     values ('telegram', 'tg-1', $1, $2, $3)`,
    [OWNER, WS, CHANNEL]
  );
  registerChannelGatewayHandler();
}, 120_000);

beforeEach(async () => {
  for (const t of ["messages", "inbound_deliveries", "event_outbox"]) {
    await q(`delete from ${t}`);
  }
  h.asked.length = 0;
  h.aiDown = false;
});

describe("channel gateway: POST /inbound", () => {
  it("records the message and its fact, then answers; the same key again gives the same answer once", async () => {
    const first = await send("Hello", "upd-1");
    expect(await first.json()).toEqual({ ok: true, reply: "answer 1" });
    const again = await send("Hello", "upd-1");
    expect(await again.json()).toEqual({
      ok: true,
      reply: "answer 1",
      deduplicated: true,
    });
    expect(h.asked).toEqual(["Hello"]);
    expect(await count("inbound_deliveries")).toBe(1);
    expect(await count("messages where role = 'user'")).toBe(1);
    expect(await count("messages where role = 'assistant'")).toBe(1);
    expect(await count("event_outbox where type = 'message.received'")).toBe(1);
  });

  it("messages with no key are never taken for one another", async () => {
    await send("Hi");
    await send("Hi");
    expect(await count("messages where role = 'user'")).toBe(2);
  });

  it("a message that could not be stored is a 500, and the AI is not asked", async () => {
    await q(`alter table inbound_deliveries rename to down`);
    const res = await send("Lost?", "upd-2");
    await q(`alter table down rename to inbound_deliveries`);
    expect(res.status).toBe(500);
    expect(h.asked).toEqual([]);
  });

  it("a recording that failed after storing is finished by the retry, once", async () => {
    // The fact cannot be owed: the message rolls back with it.
    await q(`alter table event_outbox rename to down`);
    const res = await send("Later", "upd-3");
    await q(`alter table down rename to event_outbox`);
    expect(res.status).toBe(503);
    expect(h.asked).toEqual([]);
    expect(await count("messages")).toBe(0);

    const [row] = await q<{ id: string }>(
      `update inbound_deliveries set claimed_until = null returning id`
    );
    expect(await dispatchInboundDelivery(row!.id)).toBe(true);
    expect(await count("messages")).toBe(1);
    expect(await count("event_outbox where type = 'message.received'")).toBe(1);

    // The gateway sends the same key again: it gets its answer.
    expect(await (await send("Later", "upd-3")).json()).toEqual({
      ok: true,
      reply: "answer 1",
    });
    expect(await count("messages where role = 'user'")).toBe(1);
  });

  it("an AI that failed is asked again for the same message, recorded once", async () => {
    h.aiDown = true;
    expect((await send("Hello", "upd-4")).status).toBe(502);
    h.aiDown = false;
    expect((await send("Hello", "upd-4")).status).toBe(200);
    expect(await count("messages where role = 'user'")).toBe(1);
    expect(await count("event_outbox where type = 'message.received'")).toBe(1);
  });
});
