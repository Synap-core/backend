/**
 * SCREEN COMMENTS IN A WORK SESSION'S ROOM (founder decision a918b09c, 26 Dec
 * 2026) — driven through the REAL comments door, the REAL session room mint
 * (`ensureSessionChannel`), the REAL session read predicate
 * (`sessionReadableWhere`), the REAL channel read rule and the REAL message
 * door, plus the tRPC and Hub listing doors, on PGlite.
 *
 * Pinned:
 *   - the write floor is READ access to the session: a stranger gets
 *     NOT_FOUND (`session_not_readable`) and no room is minted for them;
 *   - the owner's first comment mints the session's OWN room (no second room)
 *     and lands there as an anchored comment root;
 *   - a bad screen (a route off the pod's origin) is refused, naming it;
 *   - a human roster seat comments and replies; the same person through an
 *     agent's key does not (agent doors read owner-only);
 *   - the listing shows ONLY screen comments: the room's proposal and slot
 *     threads are other doors' threads; a reply in one through this door is
 *     NOT_FOUND;
 *   - resolve: the author or the session's owner, never a roster seat on
 *     someone else's thread, never an agent;
 *   - `comments.list` and Hub `GET /comments` take `{type: 'session'}`.
 *
 * What this CANNOT see: production constraints beyond the channel_members
 * unique index read from its migration (tables come from the Drizzle schema).
 */

import { describe, it, expect, beforeAll, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const schema = await import("@synap/database/schema");
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  return {
    ...actual,
    db: drizzle(client, { schema }),
    getDb: async () => drizzle(client, { schema }),
    // The event log is not what this file pins.
    oweMessageEvent: async () => null,
    dispatchMessageEvent: async () => undefined,
  };
});
vi.mock("../../utils/chat-realtime-broadcast.js", () => ({
  emitChatEvent: () => undefined,
}));

import { OpenAPIHono } from "@hono/zod-openapi";
import { db } from "@synap/database";
import { pgliteAllTablesDdl } from "../../__tests__/pglite-ddl.js";
import { enrollRoomMember } from "../messaging/enroll-room-member.js";
import {
  listObjectComments,
  postComment,
  setCommentResolved,
} from "./comments.js";
import { commentsRouter } from "../../routers/comments.js";
import { registerCommentsRoutes } from "../../routers/hub-protocol/rest/comments.js";
import type {
  HubHono,
  HubVariables,
} from "../../routers/hub-protocol/rest/_shared.js";

const OWNER = "owner-1";
const TEAMMATE = "teammate-1";
const STRANGER = "stranger-1";
const AGENT = "agent-1";
const WS = randomUUID();
const SESSION = randomUUID();

const q = <T = Record<string, unknown>>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

async function failure(
  p: Promise<unknown>
): Promise<{ code: string; reason?: unknown; message?: string }> {
  try {
    await p;
    return { code: "OK" };
  } catch (err) {
    const e = err as {
      code?: string;
      message?: string;
      cause?: { reasonCode?: unknown };
    };
    return {
      code: e.code ?? String(err),
      reason: e.cause?.reasonCode,
      message: e.message,
    };
  }
}

const screen = (route = "/display/board?pack=local") => ({
  shown: { kind: "entity", id: randomUUID() },
  route,
  build: { source: "local-pack" as const, version: "0.4.1" },
  viewport: { w: 1440, h: 900 },
});
const sessionAnchor = (route?: string) =>
  ({ kind: "session", sessionId: SESSION, screen: screen(route) }) as const;

const sessionRoom = async (): Promise<string | null> =>
  (
    await q<{ channel_id: string | null }>(
      `select channel_id from focus_sessions where id=$1`,
      [SESSION]
    )
  ).rows[0]!.channel_id;

beforeAll(async () => {
  await h.client!.exec(pgliteAllTablesDdl());
  // The room door's dedup (`enrollRoomMember` ON CONFLICT), from the
  // migration itself (never a restatement).
  const here = dirname(fileURLToPath(import.meta.url));
  const migration = readFileSync(
    join(here, "../../../../database/migrations/0036_channel_members.sql"),
    "utf8"
  );
  const index = migration.match(
    /CREATE UNIQUE INDEX IF NOT EXISTS "channel_members_channel_member_unique"[\s\S]*?;/
  );
  expect(
    index,
    "0036 declares the channel_members unique index"
  ).not.toBeNull();
  await h.client!.exec(index![0]);

  for (const [id, name, type] of [
    [OWNER, "Olive Owner", "human"],
    [TEAMMATE, "Tess Teammate", "human"],
    [STRANGER, "Sam Stranger", "human"],
    [AGENT, "Claude Code", "agent"],
  ]) {
    await q(
      `insert into users (id, email, name, user_type) values ($1,$2,$3,$4)`,
      [id, `${id}@x.test`, name, type]
    );
  }
  await q(`insert into workspaces (id, name, owner_id) values ($1,'WS',$2)`, [
    WS,
    OWNER,
  ]);
  await q(
    `insert into workspace_members (id, workspace_id, user_id, role) values ($1,$2,$3,'owner'),($4,$2,$5,'editor'),($6,$2,$7,'editor')`,
    [randomUUID(), WS, OWNER, randomUUID(), TEAMMATE, randomUUID(), STRANGER]
  );
  // A work session with NO room yet: the owner's first comment mints it.
  await q(
    `insert into focus_sessions (id, user_id, workspace_id, title, goal, status, expected_outputs, criteria, metadata, agent_ids, started_at, updated_at)
     values ($1,$2,$3,'Board polish','Polish the board','active','[]'::jsonb,'[]'::jsonb,'{}'::jsonb,$4,now(),now())`,
    [SESSION, OWNER, WS, [AGENT]]
  );
}, 60_000);

describe("a screen comment is an anchored message in the session's ONE room", () => {
  it("write floor = READ access to the session: a stranger gets NOT_FOUND and mints nothing", async () => {
    // A workspace editor who is neither the owner nor on the roster.
    const refused = await failure(
      postComment({
        userId: STRANGER,
        anchor: sessionAnchor(),
        content: "let me in",
      })
    );
    expect(refused).toMatchObject({
      code: "NOT_FOUND",
      reason: "session_not_readable",
    });
    expect(await sessionRoom()).toBeNull();
  });

  it("a route off the pod's own origin is refused, naming the field", async () => {
    for (const route of [
      "//evil.test/x",
      "https://evil.test/x",
      '/a"onmouseover="x',
      "/a\\b",
      "/a/../b",
    ]) {
      const refused = await failure(
        postComment({
          userId: OWNER,
          anchor: sessionAnchor(route) as never,
          content: "look",
        })
      );
      expect(refused.code, route).toBe("BAD_REQUEST");
      expect(refused.message, route).toMatch(/route/);
    }
    expect(await sessionRoom()).toBeNull();
  });

  it("the owner's first comment mints the session's OWN room and lands there anchored", async () => {
    const posted = await postComment({
      userId: OWNER,
      anchor: sessionAnchor(),
      content: "The Keep button is missing here",
    });
    const room = await sessionRoom();
    expect(room).not.toBeNull();
    expect(posted).toMatchObject({
      channelId: room,
      rootId: posted.messageId,
      object: { type: "session", id: SESSION },
      ackState: "applied",
    });
    const { rows } = await q<{
      role: string;
      author_type: string;
      message_category: string;
      parent_id: string | null;
      metadata: { anchor?: { kind?: string; screen?: { route?: string } } };
    }>(
      `select role, author_type, message_category, parent_id, metadata from messages where id=$1`,
      [posted.messageId]
    );
    expect(rows[0]).toMatchObject({
      role: "user",
      author_type: "human",
      message_category: "comment",
      parent_id: null,
    });
    expect(rows[0]!.metadata.anchor?.kind).toBe("session");
    expect(rows[0]!.metadata.anchor?.screen?.route).toBe(
      "/display/board?pack=local"
    );
    // The room the session already names: no second room for the session.
    const rooms = await q<{ id: string }>(
      `select id from channels where context_object_type='focus_session' and context_object_id=$1`,
      [SESSION]
    );
    expect(rooms.rows.map((r) => r.id)).toEqual([room]);
  });

  it("a roster seat comments and replies; the same person through an agent's key does not", async () => {
    const room = (await sessionRoom())!;
    await enrollRoomMember(db, {
      channelId: room,
      userId: TEAMMATE,
      memberType: "human",
      addedBy: OWNER,
    } as never);
    const mine = await postComment({
      userId: TEAMMATE,
      anchor: sessionAnchor("/display/board"),
      content: "Also the header wraps",
    });
    expect(mine.channelId).toBe(room);

    const [ownerThread] = (
      await listObjectComments({
        userId: TEAMMATE,
        object: { type: "session", id: SESSION },
        state: "open",
      })
    ).threads;
    const reply = await postComment({
      userId: TEAMMATE,
      parentId: ownerThread!.id,
      content: "Agreed",
    });
    expect(reply.rootId).toBe(ownerThread!.id);

    // An agent door reads sessions owner-only: the teammate's agent key
    // neither lists nor posts.
    expect(
      await failure(
        listObjectComments({
          userId: TEAMMATE,
          agentUserId: AGENT,
          object: { type: "session", id: SESSION },
          state: "open",
        })
      )
    ).toMatchObject({ code: "NOT_FOUND", reason: "session_not_readable" });
    expect(
      await failure(
        postComment({
          userId: TEAMMATE,
          agentUserId: AGENT,
          parentId: ownerThread!.id,
          content: "as an agent",
        })
      )
    ).toMatchObject({ code: "NOT_FOUND", reason: "session_not_readable" });
  });

  it("the listing shows only screen comments; a proposal or slot thread is not one", async () => {
    const room = (await sessionRoom())!;
    const proposalRoot = randomUUID();
    const slotRoot = randomUUID();
    for (const [id, anchor] of [
      [proposalRoot, { proposalId: randomUUID(), contentVersion: 1 }],
      [
        slotRoot,
        {
          kind: "session_slot",
          sessionId: SESSION,
          label: "Stripe account",
          askFingerprint: "abc",
        },
      ],
    ] as const) {
      await q(
        `insert into messages (id, channel_id, role, author_type, user_id, content, hash, timestamp, metadata)
         values ($1,$2,'user','human',$3,'other door','h',now(),$4::jsonb)`,
        [id, room, OWNER, JSON.stringify({ anchor })]
      );
    }
    const listing = await listObjectComments({
      userId: OWNER,
      object: { type: "session", id: SESSION },
      state: "open",
    });
    expect(listing.channelId).toBe(room);
    expect(listing.counts).toEqual({ open: 2, resolved: 0 });
    expect(listing.threads.map((t) => t.content)).toEqual([
      "The Keep button is missing here",
      "Also the header wraps",
    ]);
    expect(listing.threads.every((t) => t.anchor.kind === "session")).toBe(
      true
    );
    expect(listing.threads[0]!.replies.map((r) => r.content)).toEqual([
      "Agreed",
    ]);
    for (const parentId of [proposalRoot, slotRoot]) {
      expect(
        await failure(
          postComment({ userId: OWNER, parentId, content: "reply" })
        )
      ).toMatchObject({ code: "NOT_FOUND" });
    }
  });

  it("resolve: the author or the session's owner; never another seat's thread, never an agent", async () => {
    const { threads } = await listObjectComments({
      userId: TEAMMATE,
      object: { type: "session", id: SESSION },
      state: "open",
    });
    const ownerThread = threads.find((t) => t.userId === OWNER)!;
    const teammateThread = threads.find((t) => t.userId === TEAMMATE)!;
    expect(ownerThread.canResolve).toBe(false);
    expect(teammateThread.canResolve).toBe(true);
    expect(
      await failure(
        setCommentResolved({
          userId: TEAMMATE,
          messageId: ownerThread.id,
          resolved: true,
        })
      )
    ).toMatchObject({ code: "FORBIDDEN" });
    expect(
      await failure(
        setCommentResolved({
          userId: OWNER,
          agentUserId: AGENT,
          messageId: ownerThread.id,
          resolved: true,
        })
      )
    ).toMatchObject({ code: "FORBIDDEN" });

    // The owner resolves the teammate's thread (owner = the session's editor).
    const done = await setCommentResolved({
      userId: OWNER,
      messageId: teammateThread.id,
      resolved: true,
    });
    expect(done.changed).toBe(true);
    const after = await listObjectComments({
      userId: OWNER,
      object: { type: "session", id: SESSION },
      state: "resolved",
    });
    expect(after.counts).toEqual({ open: 1, resolved: 1 });
    expect(after.threads.map((t) => t.id)).toEqual([teammateThread.id]);
  });

  it("comments.list and Hub GET /comments take {type: 'session'}", async () => {
    const trpc = await commentsRouter
      .createCaller({
        authenticated: true,
        userId: OWNER,
        workspaceId: null,
      } as never)
      .list({ object: { type: "session", id: SESSION }, state: "open" });
    expect(trpc.threads.map((t) => t.content)).toEqual([
      "The Keep button is missing here",
    ]);

    const app: HubHono = new OpenAPIHono<{ Variables: HubVariables }>();
    app.use("*", async (c, next) => {
      c.set("userId", OWNER);
      c.set("scopes", ["hub-protocol.read", "hub-protocol.write"]);
      await next();
    });
    registerCommentsRoutes(app);
    const res = await app.request(
      `/comments?objectType=session&objectId=${SESSION}&state=open`
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as { threads: Array<{ content: string }> };
    expect(body.threads.map((t) => t.content)).toEqual([
      "The Keep button is missing here",
    ]);
    const stranger = new OpenAPIHono<{ Variables: HubVariables }>();
    stranger.use("*", async (c, next) => {
      c.set("userId", STRANGER);
      c.set("scopes", ["hub-protocol.read"]);
      await next();
    });
    registerCommentsRoutes(stranger as HubHono);
    expect(
      (
        await stranger.request(
          `/comments?objectType=session&objectId=${SESSION}`
        )
      ).status
    ).toBe(404);
  });
});
