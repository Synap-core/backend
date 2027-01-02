/**
 * A session's room is its own (`services/focus-sessions/session-room.ts`): the
 * conversation of a record, a document or a goal is never one. Through the real
 * doors on PGlite with every @synap/database table:
 *   - Hub `POST /focus-sessions` asked from such a conversation (an @mention
 *     there) creates the session with a room of its own and says so;
 *   - both update doors refuse it as a new room, and keep working on a session
 *     already there.
 * Stubbed: governance (granted), the room mint (a plain room of its own),
 * realtime, project placement, bind on facts.
 */
import { describe, it, expect, beforeAll, vi } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const schema = await import("@synap/database/schema");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  return {
    ...actual,
    db: drizzle(client, { schema }),
    getParentSessionId: async () => null,
    getParentSessionIds: async () => new Map(),
    recordSessionSpawn: async () => ({
      linked: false,
      suspendedIntentRecorded: false,
    }),
    resolveSessionProjectPlacement: async () => ({ projectId: null }),
  };
});
vi.mock("../utils/permission-check.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  checkPermissionOrPropose: async () => ({ granted: true }),
}));
vi.mock(
  "../services/focus-sessions/ensure-session-channel.js",
  async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    ensureSessionChannel: async (a: { sessionId: string; userId: string }) => {
      const id = randomUUID();
      await h.client!.query(
        `insert into channels (id, user_id, channel_type, context_object_type, context_object_id) values ($1, $2, 'group', 'focus_session', $3)`,
        [id, a.userId, a.sessionId]
      );
      await h.client!.query(
        `update focus_sessions set channel_id = $1 where id = $2`,
        [id, a.sessionId]
      );
      return id;
    },
  })
);
vi.mock("../utils/domain-event-bridge.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  emitHubRealtimeEvent: () => undefined,
}));
vi.mock(
  "../services/focus-sessions/bind-on-facts.js",
  async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    bindOnFacts: async () => ({ decision: "none" }),
  })
);

import { OpenAPIHono } from "@hono/zod-openapi";
import { db, and } from "@synap/database";
import { focusSessions } from "@synap/database/schema";
import { focusSessionsRouter } from "./focus-sessions.js";
import { registerFocusSessionsRoutes } from "./hub-protocol/rest/focus-sessions.js";
import type { HubHono, HubVariables } from "./hub-protocol/rest/_shared.js";
import { conversationSessionWhere } from "../services/focus-sessions/session-room.js";
import { pgliteAllTablesDdl } from "../__tests__/pglite-ddl.js";

const USER = "11111111-1111-4111-8111-111111111111";
const OTHER = "77777777-7777-4777-8777-777777777777";

const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params).then((r) => r.rows);

async function room(contextObjectType: string | null) {
  const id = randomUUID();
  await q(
    `insert into channels (id, user_id, channel_type, context_object_type, context_object_id) values ($1, $2, 'group', $3, $4)`,
    [id, USER, contextObjectType, contextObjectType ? randomUUID() : null]
  );
  return id;
}

async function session(channelId: string | null = null) {
  const id = randomUUID();
  await q(
    `insert into focus_sessions
       (id, user_id, title, goal, status, origin, expected_outputs, criteria, metadata, agent_ids, progress, channel_id, started_at, updated_at)
     values ($1, $2, 'Room', 'Keep its room', 'active', 'human',
             '[]'::jsonb, '[]'::jsonb, '{}'::jsonb, '{}', 0, $3, now(), now())`,
    [id, USER, channelId]
  );
  return id;
}

const row = async (id: string) =>
  (
    await q<{ channel_id: string | null; metadata: Record<string, unknown> }>(
      `select channel_id, metadata from focus_sessions where id = $1`,
      [id]
    )
  )[0]!;

function hub(): HubHono {
  const a: HubHono = new OpenAPIHono<{ Variables: HubVariables }>();
  a.use("/*", async (c, next) => {
    c.set("userId", USER);
    c.set("scopes", ["hub-protocol.read", "hub-protocol.write"]);
    await next();
  });
  registerFocusSessionsRoutes(a);
  return a;
}

const send = (method: "POST" | "PATCH", path: string, body: unknown) =>
  hub().request(path, {
    method,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });

const person = () =>
  focusSessionsRouter.createCaller({
    db,
    authenticated: true,
    userId: USER,
    session: { id: "s" },
  } as never);

const OBJECTS = ["entity", "document", "track", "view"] as const;

beforeAll(async () => {
  await h.client!.exec(pgliteAllTablesDdl());
  await q(
    `insert into users (id, email, name, user_type) values
      ($1, 'a@x.test', 'Antoine', 'human'),
      ($2, 'o@x.test', 'Other', 'human')`,
    [USER, OTHER]
  );
}, 120_000);

describe.each(OBJECTS)("the conversation of a %s", (type) => {
  it("a start asked there gets a room of its own, and the next turn there finds it", async () => {
    const asked = await room(type);
    const res = await send("POST", "/focus-sessions", {
      userId: USER,
      projectId: randomUUID(),
      goal: `Asked from a ${type} ${randomUUID()}`,
      channelId: asked,
      forceCreate: true,
    });
    expect(res.status).toBe(200);
    const json = (await res.json()) as { id: string; roomNote?: string };
    expect(json.roomNote).toMatch(/has its own room/);

    const stored = await row(json.id);
    expect(stored.channel_id).not.toBeNull();
    expect(stored.channel_id).not.toBe(asked);
    expect(stored.metadata.originChannelId).toBe(asked);
    expect(
      await q(`select id from messages where channel_id = $1`, [asked])
    ).toEqual([]);

    const found = (userId: string) =>
      db
        .select({ id: focusSessions.id })
        .from(focusSessions)
        .where(and(conversationSessionWhere(asked, userId)));
    expect(await found(USER)).toEqual([{ id: json.id }]);
    expect(await found(OTHER)).toEqual([]);
  });

  it("the Hub PATCH refuses it as a new room", async () => {
    const id = await session();
    const res = await send("PATCH", `/focus-sessions/${id}`, {
      channelId: await room(type),
    });
    expect(res.status).toBe(400);
    expect((await row(id)).channel_id).toBeNull();
  });

  it("the app update refuses it as a new room", async () => {
    const id = await session();
    await expect(
      person().update({ id, channelId: await room(type) })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect((await row(id)).channel_id).toBeNull();
  });

  it("a session already there still updates when its channel is unchanged", async () => {
    const there = await room(type);
    const id = await session(there);
    const res = await send("PATCH", `/focus-sessions/${id}`, {
      channelId: there,
      progress: 10,
    });
    expect(res.status).toBe(200);
    await expect(
      person().update({ id, channelId: there, progress: 20 })
    ).resolves.toBeDefined();
    expect((await row(id)).channel_id).toBe(there);
  });
});

describe("an ordinary group room", () => {
  it("is still a session's room, at the start and by both updates", async () => {
    const team = await room(null);
    const res = await send("POST", "/focus-sessions", {
      userId: USER,
      projectId: randomUUID(),
      goal: `In the team room ${randomUUID()}`,
      channelId: team,
      forceCreate: true,
    });
    const json = (await res.json()) as { id: string; roomNote?: string };
    expect(json.roomNote).toBeUndefined();
    expect((await row(json.id)).channel_id).toBe(team);

    const patched = await session();
    await send("PATCH", `/focus-sessions/${patched}`, { channelId: team });
    expect((await row(patched)).channel_id).toBe(team);

    const updated = await session();
    await person().update({ id: updated, channelId: team });
    expect((await row(updated)).channel_id).toBe(team);
  });
});
