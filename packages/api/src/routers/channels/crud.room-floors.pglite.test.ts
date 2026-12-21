/**
 * The room's channel doors keep their floors (lane S of the room wave),
 * driven through the REAL procedures on PGlite:
 *
 *  - `getChannel` with `includeBranches` lists only the threads the viewer
 *    may read: another member's private sub-thread of a shared room is not
 *    in the tree (rules out "the branch tree reads every child row by
 *    parent id"); its own author still sees it.
 *  - `updateChannel`'s context (what the room is about, which decides who
 *    reads it): a session's room and an object's room keep theirs; a member
 *    who is neither the owner nor an admin of the space cannot change it;
 *    the new item must be one the caller may read; the owner binds to one
 *    they read, and an admin of the space clears it; a record that already
 *    has its own room is a refusal (the 0279 index), never a 500.
 *  - `createChannel` as a branch keeps its `title` and refuses a message of
 *    another room as the message it starts from.
 *
 *   WS: Alice (owner), Bob (editor), Carol (admin). OTHER_WS: Dave's.
 *
 * Real: the procedures, `channelVisibilityWhere`, the entity visibility rule
 * (`scopedDb`). Stubbed: the tRPC auth middlewares (ctx is handed in) and
 * the realtime emit.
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
  const schema = await import("@synap/database/schema");
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  const db = drizzle(client, { schema });
  return { ...actual, db, getDb: async () => db };
});

vi.mock("../../trpc.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../trpc.js")>();
  return {
    ...actual,
    protectedProcedure: actual.t.procedure,
    workspaceProcedure: actual.t.procedure,
  };
});

vi.mock("../../utils/chat-realtime-broadcast.js", () => ({
  emitChatEvent: () => undefined,
}));

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { pgliteAllTablesDdl } from "../../__tests__/pglite-ddl.js";
import { router } from "../../trpc.js";
import { crudProcedures } from "./crud.js";
import {
  OBJECT_ALREADY_HAS_ROOM,
  OBJECT_ROOM_REBIND_REFUSED,
  REBIND_NOT_OWNER,
  REBIND_TARGET_NOT_FOUND,
  SESSION_ROOM_REBIND_REFUSED,
} from "./context-rebind.js";

const ALICE = randomUUID();
const BOB = randomUUID();
const CAROL = randomUUID();
const DAVE = randomUUID();
const WS = randomUUID();
const OTHER_WS = randomUUID();
const TEAM = randomUUID();
const BOB_BRANCH = randomUUID();
const ALICE_BRANCH = randomUUID();
const THREAD = randomUUID();
const SESSION_ROOM = randomUUID();
const OBJECT_ROOM = randomUUID();
const SESSION = randomUUID();
const DOC = randomUUID();
const ENTITY_WS = randomUUID();
const ENTITY_OTHER = randomUUID();
const TEAM_MESSAGE = randomUUID();
const THREAD_MESSAGE = randomUUID();

const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

const caller = (userId: string) =>
  router({
    getChannel: crudProcedures.getChannel,
    updateChannel: crudProcedures.updateChannel,
    createChannel: crudProcedures.createChannel,
  }).createCaller({
    userId,
    authenticated: true,
    workspaceId: WS,
  } as never);

async function contextOf(channelId: string) {
  const { rows } = await q<{ t: string | null; id: string | null }>(
    `select context_object_type as t, context_object_id as id from channels where id = $1`,
    [channelId]
  );
  return rows[0];
}

function branchIds(tree: unknown): string[] {
  const node = tree as {
    channel: { id: string };
    children: unknown[];
  } | null;
  if (!node) return [];
  return [node.channel.id, ...node.children.flatMap(branchIds)];
}

beforeAll(async () => {
  await h.client!.exec(pgliteAllTablesDdl());
  // The 0279 arbiter (one active room per page or record), from the migration
  // itself, never a restatement: the shared DDL leaves partial indexes out.
  const migration = readFileSync(
    join(
      dirname(fileURLToPath(import.meta.url)),
      "../../../../database/migrations/0279_object_rooms_and_comment_resolve.sql"
    ),
    "utf8"
  );
  const roomIndex = migration.match(
    /CREATE UNIQUE INDEX IF NOT EXISTS "channels_object_room_lens_uniq"[\s\S]*?;/
  );
  expect(roomIndex, "0279 declares the object-room index").not.toBeNull();
  await h.client!.exec(roomIndex![0]);
  for (const [id, owner] of [
    [WS, ALICE],
    [OTHER_WS, DAVE],
  ]) {
    await q(`insert into workspaces (id, name, owner_id) values ($1,$2,$3)`, [
      id,
      `space ${id.slice(0, 4)}`,
      owner,
    ]);
  }
  for (const [ws, user, role] of [
    [WS, ALICE, "owner"],
    [WS, BOB, "editor"],
    [WS, CAROL, "admin"],
    [OTHER_WS, DAVE, "owner"],
  ]) {
    await q(
      `insert into workspace_members (workspace_id, user_id, role) values ($1,$2,$3)`,
      [ws, user, role]
    );
  }
  const channel = (
    id: string,
    owner: string,
    type: string,
    title: string,
    extra: { ctxType?: string; ctxId?: string; parent?: string } = {}
  ) =>
    q(
      `insert into channels (id, user_id, workspace_id, channel_type, status, title,
         context_object_type, context_object_id, parent_channel_id)
       values ($1,$2,$3,$4,'active',$5,$6,$7,$8)`,
      [
        id,
        owner,
        WS,
        type,
        title,
        extra.ctxType ?? null,
        extra.ctxId ?? null,
        extra.parent ?? null,
      ]
    );
  // A shared room of the space, with a private thread of Bob's and one of
  // Alice's under it.
  await channel(TEAM, ALICE, "group", "Team room");
  await channel(BOB_BRANCH, BOB, "sub_thread", "Bob's private aside", {
    parent: TEAM,
  });
  await channel(ALICE_BRANCH, ALICE, "sub_thread", "Alice's aside", {
    parent: TEAM,
  });
  // Alice's thread that Bob and Carol were added to.
  await channel(THREAD, ALICE, "thread", "Client thread");
  // A session's room and a page's room, both Alice's, Bob and Carol in them.
  await channel(SESSION_ROOM, ALICE, "group", "Session room", {
    ctxType: "focus_session",
    ctxId: SESSION,
  });
  await channel(OBJECT_ROOM, ALICE, "group", "Page room", {
    ctxType: "document",
    ctxId: DOC,
  });
  for (const room of [THREAD, SESSION_ROOM, OBJECT_ROOM]) {
    for (const member of [BOB, CAROL]) {
      await q(
        `insert into channel_members (id, channel_id, member_id, member_kind, role) values ($1,$2,$3,'human','member')`,
        [randomUUID(), room, member]
      );
    }
  }
  await q(
    `insert into entities (id, user_id, workspace_id, type, title, properties) values ($1,$2,$3,'note','Acme','{}'::jsonb), ($4,$5,$6,'note','Dave''s secret','{}'::jsonb)`,
    [ENTITY_WS, ALICE, WS, ENTITY_OTHER, DAVE, OTHER_WS]
  );
  await q(
    `insert into messages (id, channel_id, role, user_id, content) values ($1,$2,'user',$3,'in the team room'), ($4,$5,'user',$3,'in the thread')`,
    [TEAM_MESSAGE, TEAM, ALICE, THREAD_MESSAGE, THREAD]
  );
});

describe("getChannel includeBranches: only the threads the viewer may read", () => {
  it("another member's private sub-thread is not in the tree", async () => {
    const { branchTree } = await caller(ALICE).getChannel({
      channelId: TEAM,
      includeContext: false,
      includeBranches: true,
    });
    const ids = branchIds(branchTree);
    expect(ids).toContain(ALICE_BRANCH);
    expect(ids).not.toContain(BOB_BRANCH);
    expect(JSON.stringify(branchTree)).not.toContain("Bob's private aside");
  });

  it("its author still sees it", async () => {
    const { branchTree } = await caller(BOB).getChannel({
      channelId: TEAM,
      includeContext: false,
      includeBranches: true,
    });
    const ids = branchIds(branchTree);
    expect(ids).toContain(BOB_BRANCH);
    expect(ids).not.toContain(ALICE_BRANCH);
  });
});

describe("updateChannel: what a room is about", () => {
  it("a member who is neither its owner nor an admin of its space cannot change it", async () => {
    await expect(
      caller(BOB).updateChannel({
        channelId: THREAD,
        contextObjectType: "entity",
        contextObjectId: ENTITY_WS,
      })
    ).rejects.toMatchObject({ code: "FORBIDDEN", message: REBIND_NOT_OWNER });
    expect(await contextOf(THREAD)).toEqual({ t: null, id: null });
  });

  it("the owner cannot bind it to an item they cannot read", async () => {
    await expect(
      caller(ALICE).updateChannel({
        channelId: THREAD,
        contextObjectType: "entity",
        contextObjectId: ENTITY_OTHER,
      })
    ).rejects.toMatchObject({
      code: "NOT_FOUND",
      message: REBIND_TARGET_NOT_FOUND,
    });
    expect(await contextOf(THREAD)).toEqual({ t: null, id: null });
  });

  it("the owner binds it to an item they read; the same binding again is no change", async () => {
    const bind = {
      channelId: THREAD,
      contextObjectType: "entity" as const,
      contextObjectId: ENTITY_WS,
    };
    await caller(ALICE).updateChannel(bind);
    expect(await contextOf(THREAD)).toEqual({ t: "entity", id: ENTITY_WS });
    // A member re-sending the binding it already has changes nothing.
    await caller(BOB).updateChannel(bind);
    expect(await contextOf(THREAD)).toEqual({ t: "entity", id: ENTITY_WS });
  });

  it("an admin of its space clears it", async () => {
    await caller(CAROL).updateChannel({
      channelId: THREAD,
      contextObjectType: null,
      contextObjectId: null,
    });
    expect(await contextOf(THREAD)).toEqual({ t: null, id: null });
  });

  it("a session's room keeps its session, even for its owner", async () => {
    for (const change of [
      { contextObjectType: "entity" as const, contextObjectId: ENTITY_WS },
      { contextObjectType: null, contextObjectId: null },
    ]) {
      await expect(
        caller(ALICE).updateChannel({ channelId: SESSION_ROOM, ...change })
      ).rejects.toMatchObject({
        code: "FORBIDDEN",
        message: SESSION_ROOM_REBIND_REFUSED,
      });
    }
    expect(await contextOf(SESSION_ROOM)).toEqual({
      t: "focus_session",
      id: SESSION,
    });
  });

  it("a page's room keeps its page", async () => {
    await expect(
      caller(ALICE).updateChannel({
        channelId: OBJECT_ROOM,
        contextObjectType: "entity",
        contextObjectId: ENTITY_WS,
      })
    ).rejects.toMatchObject({
      code: "FORBIDDEN",
      message: OBJECT_ROOM_REBIND_REFUSED,
    });
    expect(await contextOf(OBJECT_ROOM)).toEqual({ t: "document", id: DOC });
  });

  it("a room bound to a record that already has its own room is refused, not a 500 (finding f2aedbed)", async () => {
    const ENTITY_ROOM = randomUUID();
    await q(
      `insert into channels (id, user_id, workspace_id, channel_type, status, title, context_object_type, context_object_id)
       values ($1,$2,$3,'group','active','Acme room','entity',$4)`,
      [ENTITY_ROOM, ALICE, WS, ENTITY_WS]
    );
    await expect(
      caller(ALICE).updateChannel({
        channelId: TEAM,
        contextObjectType: "entity",
        contextObjectId: ENTITY_WS,
      })
    ).rejects.toMatchObject({
      code: "CONFLICT",
      message: OBJECT_ALREADY_HAS_ROOM,
    });
    expect(await contextOf(TEAM)).toEqual({ t: null, id: null });
    expect(await contextOf(ENTITY_ROOM)).toEqual({
      t: "entity",
      id: ENTITY_WS,
    });
  });

  it("a rename alone touches no context and needs no more than membership", async () => {
    await caller(BOB).updateChannel({
      channelId: SESSION_ROOM,
      title: "Renamed",
    });
    expect(await contextOf(SESSION_ROOM)).toEqual({
      t: "focus_session",
      id: SESSION,
    });
  });
});

describe("createChannel as a branch", () => {
  it("keeps the thread's title", async () => {
    const { channelId } = await caller(ALICE).createChannel({
      parentChannelId: TEAM,
      branchedFromMessageId: TEAM_MESSAGE,
      title: "About the launch",
    });
    const { rows } = await q<{ title: string | null }>(
      `select title from channels where id = $1`,
      [channelId]
    );
    expect(rows[0]!.title).toBe("About the launch");
  });

  it("refuses a message of another room as the one it starts from", async () => {
    const before = await q<{ n: number }>(
      `select count(*)::int as n from channels where parent_channel_id = $1`,
      [TEAM]
    );
    await expect(
      caller(ALICE).createChannel({
        parentChannelId: TEAM,
        branchedFromMessageId: THREAD_MESSAGE,
      })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    const after = await q<{ n: number }>(
      `select count(*)::int as n from channels where parent_channel_id = $1`,
      [TEAM]
    );
    expect(after.rows[0]!.n).toBe(before.rows[0]!.n);
  });
});
