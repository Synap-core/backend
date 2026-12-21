/**
 * `POST /realtime/presence-ticket {channelId}` (0552; founder, 20 Dec 2026,
 * the room package, plan 958051ce): a pod app's ticket to hear ONE
 * conversation live. Driven through the REAL Hub route, the REAL service
 * (`issueAppPresenceTicket`), the REAL access door (`canRead` of the
 * channel's room: `channelVisibilityWhere`, the key's binding, the request's
 * grant) and the REAL ticket store, on PGlite.
 *
 * Rows, each ruling out a wrong outcome:
 *  - a person's app key reading the channel gets a `synap_pt_` ticket for
 *    that channel's room, stored as a presence row held by the KEY and
 *    naming the channel (no Kratos session), which claims once as that key,
 *    its user and its binding (rules out "a session's ticket for an app" and
 *    "a ticket for the person's whole live stream");
 *  - another person's private thread: 404, no ticket (rules out "any channel
 *    by id");
 *  - a key bound to another space: 404, no ticket (rules out "the person's
 *    floor alone decides");
 *  - a key whose grant does not read the channel's space: 404, no ticket;
 *    the same person and channel under a grant that reads it: a ticket
 *    (rules out "the grant is not asked"; the exemption of this route in
 *    `agent-only-gates-check-the-grant.test.ts` rests on this row);
 *  - an agent, a signed-in session (no key) and a key without the read
 *    scope: 403, no ticket; a malformed body: 400.
 */
import { describe, it, expect, beforeAll, vi } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => {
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
        const db = drizzle(client, { schema });
        (db as unknown as { transaction: unknown }).transaction = async (
          fn: (tx: unknown) => Promise<unknown>
        ) => fn(db);
        state.db = db;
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
  getBoss: () => ({ send: async () => randomUUID() }),
}));
vi.mock("@synap/jobs", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getBoss: () => ({ send: async () => undefined }),
}));
vi.mock("../../../utils/audit-log.js", () => ({
  auditLog: vi.fn(async () => null),
}));
vi.mock("../../../utils/split-brain-service.js", () => ({
  isPodReadOnly: vi.fn().mockResolvedValue(false),
}));

import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
import { OpenAPIHono } from "@hono/zod-openapi";
import * as schema from "@synap/database/schema";
import { db, runWithGrant, type KeyGrant } from "@synap/database";
import { claimPresenceTicket } from "@synap/database/realtime-room-tickets";
import { pgliteTableDdl } from "../../../__tests__/pglite-ddl.js";
import { registerRealtimeRoutes } from "./realtime.js";
import type { HubHono, HubVariables } from "./_shared.js";

const ME = randomUUID();
const OTHER = randomUUID();
const WA = randomUUID();
const WB = randomUUID();
const KEY = randomUUID();
const GROUP_A = randomUUID(); // a group channel of WA: ME reads it
const THREAD_OTHER = randomUUID(); // OTHER's private thread in WA

const q = <T = Record<string, unknown>>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

interface Caller {
  userId?: string;
  apiKeyId?: string;
  agentUserId?: string;
  keyWorkspaceId?: string;
  scopes?: string[];
}

const APP: Caller = { userId: ME, apiKeyId: KEY };

function ask(body: unknown, caller: Caller = APP) {
  const app: HubHono = new OpenAPIHono<{ Variables: HubVariables }>();
  app.use("*", async (c, next) => {
    if (caller.userId) c.set("userId", caller.userId);
    c.set("scopes", caller.scopes ?? ["hub-protocol.read"]);
    if (caller.apiKeyId) c.set("apiKeyId", caller.apiKeyId);
    if (caller.agentUserId) c.set("agentUserId", caller.agentUserId);
    if (caller.keyWorkspaceId) c.set("keyWorkspaceId", caller.keyWorkspaceId);
    await next();
  });
  registerRealtimeRoutes(app);
  return app.request("/realtime/presence-ticket", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

const ticketCount = async () =>
  Number(
    (
      await q<{ n: string }>(
        `select count(*)::text as n from realtime_room_tickets where kind = 'presence'`
      )
    ).rows[0]!.n
  );

/** A grant of the app's key: `channel.read` in these spaces. */
const grantIn = (workspaceIds: string[]): KeyGrant =>
  ({
    scopes: [{ permissions: ["channel.read"], workspaceIds }],
    clientId: null,
  }) as unknown as KeyGrant;

beforeAll(async () => {
  await h.init();
  const tables = (Object.values(schema) as unknown[]).filter(
    (v): v is PgTable =>
      !!v && typeof v === "object" && Symbol.for("drizzle:IsDrizzleTable") in v
  );
  const byName = new Map(tables.map((t) => [getTableConfig(t).name, t]));
  for (const t of byName.values()) await h.client!.exec(pgliteTableDdl(t));

  for (const u of [ME, OTHER]) {
    await q(
      `insert into users (id, email, user_type) values ($1, $1 || '@x.test', 'human')`,
      [u]
    );
  }
  for (const [ws, name] of [
    [WA, "A"],
    [WB, "B"],
  ] as const) {
    await q(`insert into workspaces (id, owner_id, name) values ($1, $2, $3)`, [
      ws,
      ME,
      name,
    ]);
    for (const u of [ME, OTHER]) {
      await q(
        `insert into workspace_members (id, workspace_id, user_id, role)
         values (gen_random_uuid(), $1, $2, 'editor')`,
        [ws, u]
      );
    }
  }
  await q(
    `insert into channels (id, user_id, workspace_id, channel_type, scope, status, title)
     values ($1, $2, $3, 'group', 'workspace', 'active', 'Room A'),
            ($4, $5, $3, 'thread', 'workspace', 'active', 'Private')`,
    [GROUP_A, ME, WA, THREAD_OTHER, OTHER]
  );
  // The app's connection key: the person's own, not bound to a space.
  await q(
    `insert into api_keys (id, user_id, key_type, workspace_id, is_active)
     values ($1, $2, 'app_person', null, true)`,
    [KEY, ME]
  );
}, 120_000);

describe("POST /realtime/presence-ticket: one conversation, live, for an app", () => {
  it("a person's app key reading the channel: a ticket for that channel's room, held by the key, claimed once as that key", async () => {
    const res = await ask({ channelId: GROUP_A });
    expect(res.status, JSON.stringify(await res.clone().json())).toBe(200);
    const body = (await res.json()) as {
      ticket: string;
      expiresAt: string;
      userId: string;
      channelId: string;
      room: string;
    };
    expect(body).toMatchObject({
      userId: ME,
      channelId: GROUP_A,
      room: `channel:${GROUP_A}`,
    });
    expect(body.ticket.startsWith("synap_pt_")).toBe(true);
    expect(Number.isNaN(Date.parse(body.expiresAt))).toBe(false);

    const { rows } = await q(
      `select kind, access, api_key_id, channel_id, kratos_session_id, document_id, for_cell
         from realtime_room_tickets where kind = 'presence'`
    );
    expect(rows).toEqual([
      {
        kind: "presence",
        access: "read",
        api_key_id: KEY,
        channel_id: GROUP_A,
        kratos_session_id: null,
        document_id: null,
        for_cell: null,
      },
    ]);

    await expect(claimPresenceTicket(db, body.ticket)).resolves.toEqual({
      userId: ME,
      apiKeyId: KEY,
      channelId: GROUP_A,
      keyUserId: ME,
      keyWorkspaceId: null,
    });
    await expect(claimPresenceTicket(db, body.ticket)).resolves.toBeNull();
  });

  it("another person's private thread: 404, no ticket", async () => {
    const before = await ticketCount();
    const res = await ask({ channelId: THREAD_OTHER });
    expect(res.status).toBe(404);
    expect(await ticketCount()).toBe(before);
  });

  it("a channel that does not exist: 404, no ticket", async () => {
    const before = await ticketCount();
    const res = await ask({ channelId: randomUUID() });
    expect(res.status).toBe(404);
    expect(await ticketCount()).toBe(before);
  });

  it("a key bound to another space: 404, no ticket", async () => {
    const before = await ticketCount();
    const res = await ask(
      { channelId: GROUP_A },
      { ...APP, keyWorkspaceId: WB }
    );
    expect(res.status).toBe(404);
    expect(await ticketCount()).toBe(before);
  });

  it("a key whose grant does not read the channel's space: 404, no ticket", async () => {
    const before = await ticketCount();
    const res = await runWithGrant(grantIn([WB]), () =>
      ask({ channelId: GROUP_A })
    );
    expect(res.status).toBe(404);
    expect(await ticketCount()).toBe(before);
    // Control: the same person and channel under a grant that reads it.
    const ok = await runWithGrant(grantIn([WA]), () =>
      ask({ channelId: GROUP_A })
    );
    expect(ok.status).toBe(200);
    expect(await ticketCount()).toBe(before + 1);
  });

  it("an agent, a signed-in session (no key) and a key without the read scope: 403, no ticket", async () => {
    const before = await ticketCount();
    const agent = await ask(
      { channelId: GROUP_A },
      { ...APP, agentUserId: randomUUID() }
    );
    expect(agent.status).toBe(403);
    expect(await agent.json()).toMatchObject({ code: "PRESENCE_TICKET_AGENT" });
    const session = await ask({ channelId: GROUP_A }, { userId: ME });
    expect(session.status).toBe(403);
    expect(await session.json()).toMatchObject({
      code: "PRESENCE_TICKET_NOT_A_KEY",
    });
    const noScope = await ask({ channelId: GROUP_A }, { ...APP, scopes: [] });
    expect(noScope.status).toBe(403);
    expect(await ticketCount()).toBe(before);
  });

  it("a body with no channel id: 400", async () => {
    expect((await ask({})).status).toBe(400);
    expect((await ask({ channelId: "not-a-uuid" })).status).toBe(400);
  });
});
