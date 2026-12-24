/**
 * A pod app's ROOM through the frame read door (`{kind: "room", channelId}`,
 * rule 15 of `services/surfaces/frame-read.ts`; founder, 20 Dec 2026, the
 * room package, plan 958051ce). Driven through the REAL Hub route
 * `POST /frame/read` and the REAL `frameRead` (the room loaded as the caller
 * through the access door, its declaration, the Synap-only fence, the log),
 * on PGlite.
 *
 * Rows, each ruling out a wrong outcome:
 *  - every read of the room's set (`ROOM_SURFACE_READ_OPS`, DERIVED, never
 *    hand-listed) is answered for the room's own channel, logged `room`
 *    under the channel in its space (rules out "the Synap-only fence refuses
 *    an app's room its own conversation");
 *  - a channel read naming ANOTHER channel the person does read: 403
 *    `FRAME_READ_UNDECLARED`, nothing read, logged refused (rules out "a
 *    room reads any conversation by id");
 *  - a read outside the set (reactions, pins, search, threads, a list of
 *    records) and a channel-less `@` menu: 403, nothing read (rules out "a
 *    room reads whatever its app asks");
 *  - the room of another person's private thread, or of no channel: 404,
 *    nothing logged (rules out "the door trusts the channel id");
 *  - a key bound to another space naming the room: 404, nothing logged
 *    (rules out "the person's floor alone decides").
 *
 * Stood in: the op itself (`runFrameReadOp`, the chat procedures have their
 * own floor tests): what is proven here is whether the door lets the read
 * reach it.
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
    ran: [] as string[],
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
  const eventRepository = new Proxy(
    {},
    { get: () => async () => ({ id: globalThis.crypto.randomUUID() }) }
  );
  const db = await h.init();
  return { ...actual, db, getDb: async () => db, eventRepository };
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
vi.mock(
  "../../../services/surfaces/frame-read-ops.js",
  async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    runFrameReadOp: vi.fn(async (_ctx: unknown, op: string) => {
      h.ran.push(op);
      return { ran: op };
    }),
  })
);
vi.mock("../../../utils/audit-log.js", () => ({
  auditLog: vi.fn(async () => null),
}));
vi.mock("../../../utils/split-brain-service.js", () => ({
  isPodReadOnly: vi.fn().mockResolvedValue(false),
}));

import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
import {
  ROOM_SURFACE_CHANNEL_READS,
  ROOM_SURFACE_READ_OPS,
} from "@synap-core/types/cell-bridge";
import { OpenAPIHono } from "@hono/zod-openapi";
import * as schema from "@synap/database/schema";
import { pgliteTableDdl } from "../../../__tests__/pglite-ddl.js";
import { registerFrameReadRoutes } from "./frame-read.js";
import type { HubHono, HubVariables } from "./_shared.js";

const ME = randomUUID();
const OTHER = randomUUID();
const WA = randomUUID();
const WB = randomUUID();
const ROOM = randomUUID(); // a group channel of WA: the app's room
const ROOM_2 = randomUUID(); // another group channel of WA ME reads too
const THREAD_OTHER = randomUUID(); // OTHER's private thread in WA

const q = <T = Record<string, unknown>>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

function read(
  channelId: string,
  op: string,
  params: Record<string, unknown>,
  keyWorkspaceId?: string
) {
  const app: HubHono = new OpenAPIHono<{ Variables: HubVariables }>();
  app.use("*", async (c, next) => {
    c.set("userId", ME);
    c.set("scopes", ["hub-protocol.read"]);
    if (keyWorkspaceId) c.set("keyWorkspaceId", keyWorkspaceId);
    await next();
  });
  registerFrameReadRoutes(app);
  return app.request("/frame/read", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ surface: { kind: "room", channelId }, op, params }),
  });
}

/** Each op of the room's set with the params it is read with in ROOM. */
// A room reads its one conversation: the question and the request it names
// are the room's own (a session of this channel, a request filed from it),
// never any id (`frame-room-grant.ts` ties them).
const ROOM_SESSION = randomUUID();
const ROOM_PROPOSAL = randomUUID();
const PARAMS: Record<string, Record<string, unknown>> = {
  "sessions.ask": { id: ROOM_SESSION, slot: "pick-a-name" },
  "proposals.get": { id: ROOM_PROPOSAL },
  "users.me": {},
};
const paramsOf = (op: string, channelId = ROOM) =>
  (ROOM_SURFACE_CHANNEL_READS as readonly string[]).includes(op)
    ? { channelId }
    : PARAMS[op]!;

const logRows = (channelId: string) =>
  q<{
    op: string;
    allowed: boolean;
    surface_kind: string;
    workspace_id: string | null;
  }>(
    `select op, allowed, surface_kind, workspace_id from frame_read_log
      where surface_key = $1 order by at, ctid`,
    [channelId]
  );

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
     values ($1, $2, $3, 'group', 'workspace', 'active', 'Room'),
            ($4, $2, $3, 'group', 'workspace', 'active', 'Room 2'),
            ($5, $6, $3, 'thread', 'workspace', 'active', 'Private')`,
    [ROOM, ME, WA, ROOM_2, THREAD_OTHER, OTHER]
  );
  await q(
    `insert into focus_sessions (id, user_id, workspace_id, channel_id) values ($1, $2, $3, $4)`,
    [ROOM_SESSION, ME, WA, ROOM]
  );
  await q(
    `insert into proposals (id, created_by, workspace_id, thread_id) values ($1, $2, $3, $4)`,
    [ROOM_PROPOSAL, ME, WA, ROOM]
  );
}, 120_000);

describe("a pod app's room reads its one conversation", () => {
  it("the room's set: the channel, its messages, members, @ and #, requests, session cards, one question, one request, who the viewer is", () => {
    expect([...ROOM_SURFACE_READ_OPS].sort()).toEqual([
      "chat.channel",
      "chat.members",
      "chat.mentionables",
      "chat.messages",
      "chat.proposals",
      "proposals.get",
      "sessions.ask",
      "sessions.room",
      "users.me",
    ]);
  });

  it("every read of the set, for the room's own channel: answered, logged room in the channel's space", async () => {
    for (const op of ROOM_SURFACE_READ_OPS) {
      h.ran.length = 0;
      const res = await read(ROOM, op, paramsOf(op));
      expect(
        res.status,
        `${op}: ${JSON.stringify(await res.clone().json())}`
      ).toBe(200);
      expect(h.ran).toEqual([op]);
    }
    const { rows } = await logRows(ROOM);
    expect(rows).toEqual(
      ROOM_SURFACE_READ_OPS.map((op) => ({
        op,
        allowed: true,
        surface_kind: "room",
        workspace_id: WA,
      }))
    );
  });

  it("a channel read naming ANOTHER conversation the person reads: 403 FRAME_READ_UNDECLARED, nothing read, logged refused", async () => {
    for (const op of ROOM_SURFACE_CHANNEL_READS) {
      h.ran.length = 0;
      const res = await read(ROOM, op, { channelId: ROOM_2 });
      expect(res.status).toBe(403);
      expect(((await res.json()) as { code?: string }).code).toBe(
        "FRAME_READ_UNDECLARED"
      );
      expect(h.ran).toEqual([]);
    }
    const refused = (await logRows(ROOM)).rows.filter((r) => !r.allowed);
    expect(refused.map((r) => r.op)).toEqual([...ROOM_SURFACE_CHANNEL_READS]);
  });

  it("a read outside the set, and the @ menu with no channel: 403, nothing read", async () => {
    for (const [op, params] of [
      ["chat.reactions", { messageIds: [randomUUID()] }],
      ["chat.pins", { channelId: ROOM }],
      ["chat.search", { channelId: ROOM, query: "hello" }],
      ["chat.branches", { channelId: ROOM }],
      ["entities.list", { profileSlug: "deal" }],
      ["chat.mentionables", { query: "a" }],
    ] as const) {
      h.ran.length = 0;
      const res = await read(ROOM, op, params);
      expect(res.status, op).toBe(403);
      expect(h.ran).toEqual([]);
    }
  });

  it("the room of another person's private thread, or of no channel: 404, nothing logged", async () => {
    for (const channelId of [THREAD_OTHER, randomUUID()]) {
      h.ran.length = 0;
      const res = await read(channelId, "chat.messages", { channelId });
      expect(res.status).toBe(404);
      expect(h.ran).toEqual([]);
      expect((await logRows(channelId)).rows).toEqual([]);
    }
  });

  it("a key bound to another space naming the room: 404, nothing logged", async () => {
    const before = (await logRows(ROOM)).rows.length;
    h.ran.length = 0;
    const res = await read(ROOM, "chat.messages", { channelId: ROOM }, WB);
    expect(res.status).toBe(404);
    expect(h.ran).toEqual([]);
    expect((await logRows(ROOM)).rows.length).toBe(before);
    // Control: the same key bound to the room's own space reads it.
    const ok = await read(ROOM, "chat.messages", { channelId: ROOM }, WA);
    expect(ok.status).toBe(200);
  });
});
