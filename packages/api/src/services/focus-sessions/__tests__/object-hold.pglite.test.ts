/**
 * Taking charge of a goal (`object-hold.ts`), on a real Postgres (PGlite) with
 * the real goal room, floors and channel predicate. Tables are every Drizzle
 * table. Stubbed: the governance ladder, the message fact outbox and who hears
 * about a post (their own suites).
 *
 * NOT covered: an agent's proposal and its replay, record and document rooms,
 * the change feed, and the MCP handlers.
 */
import { beforeAll, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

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
  const pg = drizzle(client, { schema: schema as never });
  return {
    ...actual,
    db: pg,
    getDb: async () => pg,
    oweMessageEvent: async () => null,
    dispatchMessageEvent: async () => undefined,
  };
});
vi.mock("../../../utils/permission-check.js", () => ({
  checkPermissionOrPropose: async () => ({ granted: true }),
}));
vi.mock("../../messaging/notify-room-post.js", () => ({
  notifyRoomPost: async () => undefined,
}));

import { db } from "@synap/database";
import { pgliteAllTablesDdl } from "../../../__tests__/pglite-ddl.js";
import { OBJECT_ROOM_CONTEXT_TYPES } from "../../../utils/channel-visibility.js";
import { postChannelMessage } from "../../messaging/post-message.js";
import {
  conversationHolder,
  holderSessionOf,
  readGoalConversation,
  setSessionHold,
} from "../object-hold.js";
import { heldRooms } from "../conversation-holder.js";
import { postComment } from "../../comments/comments.js";

/** "One room per object", as the migration declares it: the arbiter two takers meet on. */
const ONE_ROOM = readFileSync(
  resolve(
    dirname(fileURLToPath(import.meta.url)),
    "../../../../../database/migrations/0624_view_rooms.sql"
  ),
  "utf8"
).match(/CREATE UNIQUE INDEX[\s\S]*?;/)![0];

const OWNER = "user-1";
const STRANGER = "user-2";

const q = async <T>(sql: string, params?: unknown[]) =>
  (await h.client!.query<T>(sql, params)).rows;

type Goal = { type: "track"; id: string };

async function goal(): Promise<Goal> {
  const projectId = randomUUID();
  const id = randomUUID();
  await q(
    `insert into projects (id, user_id, name, status) values ($1, $2, 'P', 'active')`,
    [projectId, OWNER]
  );
  await q(
    `insert into project_tracks (id, project_id, user_id, name, status) values ($1, $2, $3, 'G', 'active')`,
    [id, projectId, OWNER]
  );
  return { type: "track", id };
}

/** An active session with its own room. */
async function session(): Promise<{ id: string; channelId: string }> {
  const id = randomUUID();
  const channelId = randomUUID();
  await q(
    `insert into channels (id, user_id, channel_type, scope, status, title, context_object_type, context_object_id)
     values ($1, $2, 'group', 'pod', 'active', 'own', 'focus_session', $3)`,
    [channelId, OWNER, id]
  );
  await q(
    `insert into focus_sessions (id, user_id, goal, status, channel_id) values ($1, $2, 'Do it', 'active', $3)`,
    [id, OWNER, channelId]
  );
  return { id, channelId };
}

const take = (
  sessionId: string,
  holds: { type: "track" | "view"; id: string }
) => setSessionHold({ sessionId, userId: OWNER, holds });

const read = (trackId: string) =>
  readGoalConversation(trackId, { userId: OWNER, roster: true });

const messagesOf = (channelId: string) =>
  q(`select id from messages where channel_id = $1`, [channelId]);

beforeAll(async () => {
  await h.client!.exec(pgliteAllTablesDdl());
  await h.client!.exec(ONE_ROOM);
  await q(
    `insert into users (id, email) values ('${OWNER}', 'a@example.test'), ('${STRANGER}', 'b@example.test')`
  );
});

describe("taking charge of a goal", () => {
  it("the tool offers exactly the objects that have a room", () => {
    const tools = readFileSync(
      resolve(
        dirname(fileURLToPath(import.meta.url)),
        "../../../routers/mcp/tools/index.ts"
      ),
      "utf8"
    );
    const offered = tools.match(
      /pinned by object-hold[^\n]*\n\s*kind: z\.enum\((\[[^\]]*\])\)/
    )![1]!;
    expect(JSON.parse(offered)).toEqual([...OBJECT_ROOM_CONTEXT_TYPES]);
  });

  it("names one holder, keeps the session's own room, refuses a second by name", async () => {
    const g = await goal();
    const a = await session();
    const b = await session();
    expect((await take(a.id, g)).status).toBe("held");
    const second = await take(b.id, g);
    expect(second.status).toBe("refused");
    expect(JSON.stringify(second)).toContain(a.id);
    const [row] = await q<{ channel_id: string }>(
      `select channel_id from focus_sessions where id = $1`,
      [a.id]
    );
    expect(row!.channel_id).toBe(a.channelId);
    expect((await read(g.id)).lead).toMatchObject({ sessionId: a.id });
  });

  it("two takers at once leave one holder", async () => {
    const g = await goal();
    const [a, b] = [await session(), await session()];
    const results = await Promise.all([take(a.id, g), take(b.id, g)]);
    expect(results.map((r) => r.status).sort()).toEqual(["held", "refused"]);
  });

  it("what the session's own room holds never appears in the goal's room", async () => {
    const g = await goal();
    const a = await session();
    await take(a.id, g);
    await postChannelMessage({
      channelId: a.channelId,
      content: "private to the session",
      userId: OWNER,
    });
    const { conversationId } = await read(g.id);
    expect(conversationId).not.toBe(a.channelId);
    expect(await messagesOf(conversationId!)).toEqual([]);
  });

  it("a closed holder frees the goal; the room keeps its messages", async () => {
    const g = await goal();
    const a = await session();
    await take(a.id, g);
    const roomId = (await read(g.id)).conversationId!;
    await postChannelMessage({
      channelId: roomId,
      content: "said in the goal's room",
      userId: OWNER,
    });
    await q(`update focus_sessions set status = 'closed' where id = $1`, [
      a.id,
    ]);
    expect(await conversationHolder(db, roomId)).toBeNull();
    expect((await read(g.id)).lead).toBeNull();
    const b = await session();
    expect((await take(b.id, g)).status).toBe("held");
    expect((await read(g.id)).conversationId).toBe(roomId);
    expect(await messagesOf(roomId)).toHaveLength(1);
  });

  it("release frees it; a person without the goal can neither take it nor post in its room", async () => {
    const g = await goal();
    const a = await session();
    await take(a.id, g);
    await setSessionHold({ sessionId: a.id, userId: OWNER, holds: null });
    const after = await read(g.id);
    expect(after.lead).toBeNull();
    await expect(
      postChannelMessage({
        channelId: after.conversationId!,
        content: "x",
        userId: STRANGER,
      })
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    const theirs = randomUUID();
    await q(
      `insert into focus_sessions (id, user_id, goal, status) values ($1, $2, 'x', 'active')`,
      [theirs, STRANGER]
    );
    expect(
      await setSessionHold({ sessionId: theirs, userId: STRANGER, holds: g })
    ).toMatchObject({ status: "refused" });
  });

  it("the person's words in a held room are news for the session in charge only", async () => {
    const g = await goal();
    const a = await session();
    const b = await session();
    await take(a.id, g);
    const roomId = (await read(g.id)).conversationId!;
    await postChannelMessage({
      channelId: roomId,
      content: "where are we?",
      userId: OWNER,
      role: "user",
    });
    const { readSessionSignalAt } = await import("../session-signal-at.js");
    const signal = await readSessionSignalAt({
      ownerId: OWNER,
      agentUserId: randomUUID(),
      sessions: [a, b].map((s) => ({
        id: s.id,
        channelId: s.channelId,
        expectedOutputs: [],
      })),
    });
    expect([...signal.keys()]).toEqual([a.id]);
    expect(await holderSessionOf(roomId)).toEqual({ id: a.id, userId: OWNER });
  });

  it("a saved view has a holder too: the person's comment on it is news for that session", async () => {
    const id = randomUUID();
    await q(
      `insert into views (id, user_id, name, type) values ($1, $2, 'Board', 'whiteboard')`,
      [id, OWNER]
    );
    const mine = await session();
    const other = await session();
    expect((await take(mine.id, { type: "view", id })).status).toBe("held");
    const second = await take(other.id, { type: "view", id });
    expect(second.status).toBe("refused");

    const posted = await postComment({
      userId: OWNER,
      anchor: { kind: "view", viewId: id },
      content: "The title is cut",
    });
    const { readSessionSignalAt } = await import("../session-signal-at.js");
    const signal = await readSessionSignalAt({
      ownerId: OWNER,
      agentUserId: randomUUID(),
      sessions: [mine, other].map((s) => ({
        id: s.id,
        channelId: s.channelId,
        expectedOutputs: [],
      })),
    });
    expect([...signal.keys()]).toEqual([mine.id]);
    expect(await holderSessionOf(posted.channelId)).toEqual({
      id: mine.id,
      userId: OWNER,
    });
  });

  it("a holder named on a channel that is no object's room is nobody", async () => {
    const a = await session();
    await q(
      `update channels set metadata = jsonb_build_object('holder', jsonb_build_object('sessionId', $2::text)) where id = $1`,
      [a.channelId, a.id]
    );
    expect(await conversationHolder(db, a.channelId)).toBeNull();
    expect(await holderSessionOf(a.channelId)).toBeNull();
  });
});

describe("the rooms a session holds", () => {
  it("returns the held room to a reader, and nothing to a person who may not read it", async () => {
    const g = await goal();
    const a = await session();
    await take(a.id, g);
    const roomId = (await read(g.id)).conversationId!;
    expect(await heldRooms(a.id, OWNER)).toEqual([
      { channelId: roomId, type: g.type, id: g.id },
    ]);
    expect(await heldRooms(a.id, STRANGER)).toEqual([]);
  });

  it("with no room held, sends one read that carries no reader check", async () => {
    const a = await session();
    const sent = vi.spyOn(h.client!, "query");
    try {
      expect(await heldRooms(a.id, OWNER)).toEqual([]);
      expect(sent.mock.calls).toHaveLength(1);
      expect(sent.mock.calls[0]![0]).not.toMatch(/\(\s*select\b/i);
    } finally {
      sent.mockRestore();
    }
  });
});
