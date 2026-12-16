/**
 * The room's frame reads (frame contract 37, the channel wave): the
 * composer's `@` and `#` (`chat.listMentionables`) and where a room lives
 * (`chat.getChannel` with `includePlace`), driven through the REAL
 * procedures on PGlite.
 *
 *   WS "Studio": ME (owner), ANA and BOB (members); ME's agent ANA_BOT.
 *   OTHER: STRANGER's space; ME is not in it.
 *   ROOM: a group room in WS, filed in project P1, roster ME + ANA.
 *   BARE: a group room in WS with no roster (agents come from the space).
 *   ELSEWHERE: ME's own thread, filed in OTHER and its project P2.
 *   HIDDEN: STRANGER's thread in OTHER (ME cannot read it).
 *
 * Each row rules out a wrong outcome: a channel the viewer cannot read
 * answers nothing (not an empty list); a record, project or person of a
 * space the viewer is not in never shows; a deleted record never shows; the
 * room's members lead `@`; a roster limits the agents; `kinds` and `limit`
 * bound the answer; the place names only what the viewer may read.
 *
 * Real: the procedures, `channelVisibilityWhere`, the entity floor and the
 * listing rule, `scopedDb` (views, documents, channels, projects),
 * `queryAgentUsers`. Stubbed: the tRPC auth middlewares (ctx is handed in).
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

import { pgliteAllTablesDdl } from "../../__tests__/pglite-ddl.js";
import { router } from "../../trpc.js";
import { crudProcedures } from "./crud.js";
import { mentionablesProcedures, rankMentionable } from "./mentionables.js";

const ME = randomUUID();
const ANA = randomUUID();
const BOB = randomUUID();
const STRANGER = randomUUID();
const ANA_BOT = randomUUID();
const WS = randomUUID();
const OTHER = randomUUID();
const P1 = randomUUID();
const P2 = randomUUID();
const ROOM = randomUUID();
const BARE = randomUUID();
const ELSEWHERE = randomUUID();
const HIDDEN = randomUUID();
const E_PLAN = randomUUID();
const E_SECRET = randomUUID();
const E_GONE = randomUUID();
const V_BOARD = randomUUID();
const D_DOC = randomUUID();

const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

const caller = (userId: string) =>
  router({
    getChannel: crudProcedures.getChannel,
    listMentionables: mentionablesProcedures.listMentionables,
  }).createCaller({ userId, authenticated: true } as never);

const ids = (items: { id: string }[]) => items.map((i) => i.id);

beforeAll(async () => {
  await h.client!.exec(pgliteAllTablesDdl());
  for (const [id, name, type, by] of [
    [ME, "Mina Me", "human", null],
    [ANA, "Ana Lopez", "human", null],
    [BOB, "Bob Anaya", "human", null],
    [STRANGER, "Anatole Stranger", "human", null],
    [ANA_BOT, "Ana Bot", "agent", ME],
  ] as const) {
    await q(
      `insert into users (id, email, name, user_type, created_by_user_id) values ($1,$2,$3,$4,$5)`,
      [id, `${id}@x.test`, name, type, by]
    );
  }
  await q(
    `insert into workspaces (id, name, owner_id) values ($1,'Studio',$2), ($3,'Their space',$4)`,
    [WS, ME, OTHER, STRANGER]
  );
  for (const [ws, user, role] of [
    [WS, ME, "owner"],
    [WS, ANA, "editor"],
    [WS, BOB, "editor"],
    [OTHER, STRANGER, "owner"],
  ]) {
    await q(
      `insert into workspace_members (workspace_id, user_id, role) values ($1,$2,$3)`,
      [ws, user, role]
    );
  }
  await q(
    `insert into projects (id, user_id, workspace_id, name) values ($1,$2,$3,'Anaconda'), ($4,$5,$6,'Anarchy')`,
    [P1, ME, WS, P2, STRANGER, OTHER]
  );
  const channel = (
    id: string,
    owner: string,
    ws: string,
    type: string,
    title: string,
    project: string | null
  ) =>
    q(
      `insert into channels (id, user_id, workspace_id, channel_type, status, title, project_id)
       values ($1,$2,$3,$4,'active',$5,$6)`,
      [id, owner, ws, type, title, project]
    );
  await channel(ROOM, ME, WS, "group", "Launch room", P1);
  await channel(BARE, ME, WS, "group", "Anagram corner", null);
  await channel(ELSEWHERE, ME, OTHER, "thread", "My note to self", P2);
  await channel(HIDDEN, STRANGER, OTHER, "thread", "Their thread", null);
  for (const member of [ME, ANA]) {
    await q(
      `insert into channel_members (channel_id, member_id, member_kind, role) values ($1,$2,'human','member')`,
      [ROOM, member]
    );
  }
  const entity = (
    id: string,
    owner: string,
    ws: string,
    title: string,
    deleted = false
  ) =>
    q(
      `insert into entities (id, user_id, workspace_id, type, title, deleted_at)
       values ($1,$2,$3,'note',$4,$5)`,
      [id, owner, ws, title, deleted ? new Date() : null]
    );
  await entity(E_PLAN, ME, WS, "Analytics plan");
  await entity(E_SECRET, STRANGER, OTHER, "Anagram secret");
  await entity(E_GONE, ME, WS, "Anabel removed", true);
  await q(
    `insert into views (id, workspace_id, user_id, type, category, name) values ($1,$2,$3,'kanban','structured','Ana board')`,
    [V_BOARD, WS, ME]
  );
  await q(
    `insert into documents (id, user_id, workspace_id, title, type) values ($1,$2,$3,'Analysis doc','markdown')`,
    [D_DOC, ME, WS]
  );
});

describe("rankMentionable: the query ranks names", () => {
  it("exact, then prefix, then a word's prefix, then anywhere; else no match", () => {
    expect(rankMentionable("Ana", "ana")).toBe(0);
    expect(rankMentionable("Ana Lopez", "ana")).toBe(1);
    expect(rankMentionable("Bob Anaya", "ana")).toBe(2);
    expect(rankMentionable("Banana", "ana")).toBe(3);
    expect(rankMentionable("Bob", "ana")).toBeNull();
    expect(rankMentionable("anything", "  ")).toBe(0);
  });
});

describe("chat.listMentionables: the composer's @ and #, on the viewer's floor", () => {
  it("a channel the viewer cannot read answers NOT_FOUND, never an empty list", async () => {
    await expect(
      caller(ME).listMentionables({ channelId: HIDDEN })
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("@: the room's members first, then the space's people; a stranger never; a roster limits the agents", async () => {
    const { mentionables } = await caller(ME).listMentionables({
      channelId: ROOM,
      query: "ana",
    });
    // ANA is in the room (tier 0, prefix); BOB is the space's (word prefix).
    // STRANGER is not in the space; ANA_BOT is not on the room's roster.
    expect(ids(mentionables)).toEqual([ANA, BOB]);
    expect(mentionables[0]).toEqual({
      id: ANA,
      name: "Ana Lopez",
      kind: "human",
    });
  });

  it("@ in a room with no roster: the space's agents too", async () => {
    const { mentionables } = await caller(ME).listMentionables({
      channelId: BARE,
      query: "ana",
      kinds: ["human", "ai_agent"],
    });
    expect(mentionables.find((m) => m.id === ANA_BOT)).toEqual({
      id: ANA_BOT,
      name: "Ana Bot",
      kind: "ai_agent",
    });
    expect(ids(mentionables)).not.toContain(STRANGER);
  });

  it("#: the space's records, views, documents, channels and projects, each its marker; never another space's, never deleted", async () => {
    const { hashables } = await caller(ME).listMentionables({
      channelId: ROOM,
      query: "ana",
    });
    const got = ids(hashables);
    // The channel's own project leads.
    expect(got[0]).toBe(`project:${P1}`);
    expect(got.sort()).toEqual(
      [
        `entity:${E_PLAN}`,
        `view:${V_BOARD}`,
        `doc:${D_DOC}`,
        `channel:${BARE}`,
        `project:${P1}`,
      ].sort()
    );
    expect(hashables.find((x) => x.id === `entity:${E_PLAN}`)).toEqual({
      id: `entity:${E_PLAN}`,
      name: "Analytics plan",
      kind: "entity",
      entityType: "note",
      insertText: `[[entity:${E_PLAN}|Analytics plan]] `,
    });
    expect(hashables.find((x) => x.id === `doc:${D_DOC}`)?.insertText).toBe(
      `[[doc:${D_DOC}|Analysis doc]] `
    );
  });

  it("kinds narrows, and limit caps each list", async () => {
    const people = await caller(ME).listMentionables({
      channelId: ROOM,
      kinds: ["human"],
    });
    expect(people.hashables).toEqual([]);
    expect(people.mentionables.every((m) => m.kind === "human")).toBe(true);
    const one = await caller(ME).listMentionables({
      channelId: ROOM,
      query: "ana",
      limit: 1,
    });
    expect(one.mentionables).toHaveLength(1);
    expect(one.hashables).toHaveLength(1);
    await expect(
      caller(ME).listMentionables({ channelId: ROOM, limit: 51 })
    ).rejects.toBeTruthy();
  });

  it("a LIKE wildcard in the query is text, not a pattern", async () => {
    const { mentionables, hashables } = await caller(ME).listMentionables({
      channelId: ROOM,
      query: "%",
    });
    expect(mentionables).toEqual([]);
    expect(hashables).toEqual([]);
  });
});

describe("chat.getChannel includePlace: where the room lives, named on the viewer's floor", () => {
  it("names the room's space and project", async () => {
    const answer = await caller(ME).getChannel({
      channelId: ROOM,
      includeContext: false,
      includePlace: true,
    });
    expect(answer.place).toEqual({
      workspace: { id: WS, name: "Studio" },
      project: { id: P1, name: "Anaconda" },
    });
  });

  it("leaves out a space and a project the viewer may not read", async () => {
    const answer = await caller(ME).getChannel({
      channelId: ELSEWHERE,
      includeContext: false,
      includePlace: true,
    });
    expect(answer.place).toEqual({ workspace: null, project: null });
  });

  it("is not read unless asked (lean by default)", async () => {
    const answer = await caller(ME).getChannel({
      channelId: ROOM,
      includeContext: false,
    });
    expect(answer.place).toBeUndefined();
  });
});
