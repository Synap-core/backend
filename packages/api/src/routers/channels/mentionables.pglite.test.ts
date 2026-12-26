/**
 * The room's frame reads (frame contract 37, the channel wave): the
 * composer's `@` and `#` (`chat.listMentionables`) and where a room lives
 * (`chat.getChannel` with `includePlace`), driven through the REAL
 * procedures on PGlite.
 *
 *   WS "Studio": ME (owner), ANA and BOB (members); ME's agents ANA_BOT and
 *     ANA_HELPER. OTHER: STRANGER's space; ME is not in it.
 *   ROOM: a group room in WS, filed in project P1, roster ME + ANA (people
 *     only: the space's agents are offered).
 *   TEAM: a group room in WS, roster ME + ANA_HELPER (an agent on the
 *     roster: only the roster's agents are offered).
 *   BARE, OLD_ROOM: group rooms in WS (OLD_ROOM archived).
 *   AWAY: ME's own thread in OTHER, filed in P2 (visible to ME, not in WS).
 *   HIDDEN: STRANGER's thread in OTHER (ME cannot read it).
 *   LONE: ME's thread in no space (`#` reads ME's whole floor).
 *   WS2 "Annex": ME (owner) and CARL; P1 uses it (the frame door hands its
 *     spaces in). E_FILED (WS2) is filed in P1; E_PLAN (WS) is not.
 *
 * WITHOUT A CHANNEL (the command bar, `listMentionables` with a place the
 * frame door hands in): a space reads as a room of that space with no
 * roster (rules out "no room, no people"); no space reads as a space-less
 * room (`#` on the floor, no people: rules out "no space widens `@` to the
 * pod"); a project reads the people of its spaces and only the records
 * filed in it (rules out "a project page offers the home space's unfiled
 * records" and "a second space of the project is not read").
 *
 * Every `#` fixture matches the query "ana" (or "a_b"), so each one that must
 * not show is a real candidate a missing rule would let through: another
 * space's record, view, document and channel; another person's pod-personal
 * record; a deleted record; another row's body (a record's document); an
 * archived project; an archived channel; and, for the LIKE escape, a newer
 * record that only an unescaped `_` would match, which would fill the limit.
 *
 * Real: the procedures, the channels / entities / documents / views /
 * projects visibility rules (`scopedDb`), the entity lens and the listing
 * rule, `filedDocumentWhere`, `queryAgentUsers`. Stubbed: the tRPC auth
 * middlewares (ctx is handed in).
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
import {
  listMentionables,
  mentionablesProcedures,
  rankMentionable,
} from "./mentionables.js";

const ME = randomUUID();
const ANA = randomUUID();
const BOB = randomUUID();
const STRANGER = randomUUID();
const ANA_BOT = randomUUID();
const ANA_HELPER = randomUUID();
const WS = randomUUID();
const OTHER = randomUUID();
const P1 = randomUUID();
const P2 = randomUUID();
const P_OLD = randomUUID();
const ROOM = randomUUID();
const TEAM = randomUUID();
const BARE = randomUUID();
const OLD_ROOM = randomUUID();
const AWAY = randomUUID();
const HIDDEN = randomUUID();
const LONE = randomUUID();
const E_PLAN = randomUUID();
const E_SECRET = randomUUID();
const E_GONE = randomUUID();
const E_MINE = randomUUID();
const E_THEIRS = randomUUID();
const E_A_B = randomUUID();
const E_AXB = randomUUID();
const V_BOARD = randomUUID();
const V_OTHER = randomUUID();
const D_DOC = randomUUID();
const D_OTHER = randomUUID();
const D_BODY = randomUUID();
const CARL = randomUUID();
const WS2 = randomUUID();
const E_FILED = randomUUID();
const V_ANNEX = randomUUID();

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
    [ANA_HELPER, "Ana Helper", "agent", ME],
    [CARL, "Anakin Carl", "human", null],
  ] as const) {
    await q(
      `insert into users (id, email, name, user_type, created_by_user_id) values ($1,$2,$3,$4,$5)`,
      [id, `${id}@x.test`, name, type, by]
    );
  }
  await q(
    `insert into workspaces (id, name, owner_id) values ($1,'Studio',$2), ($3,'Their space',$4), ($5,'Annex',$2)`,
    [WS, ME, OTHER, STRANGER, WS2]
  );
  for (const [ws, user, role] of [
    [WS, ME, "owner"],
    [WS, ANA, "editor"],
    [WS, BOB, "editor"],
    [OTHER, STRANGER, "owner"],
    [WS2, ME, "owner"],
    [WS2, CARL, "editor"],
  ]) {
    await q(
      `insert into workspace_members (workspace_id, user_id, role) values ($1,$2,$3)`,
      [ws, user, role]
    );
  }
  await q(
    `insert into projects (id, user_id, workspace_id, name, status) values
       ($1,$2,$3,'Anaconda','active'), ($4,$5,$6,'Anarchy','active'), ($7,$2,$3,'Anachronism','archived')`,
    [P1, ME, WS, P2, STRANGER, OTHER, P_OLD]
  );
  const channel = (
    id: string,
    owner: string,
    ws: string | null,
    type: string,
    title: string,
    project: string | null,
    status = "active"
  ) =>
    q(
      `insert into channels (id, user_id, workspace_id, channel_type, status, title, project_id)
       values ($1,$2,$3,$4,$5,$6,$7)`,
      [id, owner, ws, type, status, title, project]
    );
  await channel(ROOM, ME, WS, "group", "Launch room", P1);
  await channel(TEAM, ME, WS, "group", "Team room", null);
  await channel(BARE, ME, WS, "group", "Anagram corner", null);
  await channel(OLD_ROOM, ME, WS, "group", "Anapest archive", null, "archived");
  await channel(AWAY, ME, OTHER, "thread", "Anagram away", P2);
  await channel(HIDDEN, STRANGER, OTHER, "thread", "Anagram hidden", null);
  await channel(LONE, ME, null, "thread", "Lone note", null);
  for (const [room, member, kind, role] of [
    [ROOM, ME, "human", "owner"],
    [ROOM, ANA, "human", "member"],
    [TEAM, ME, "human", "owner"],
    [TEAM, ANA_HELPER, "ai_agent", "member"],
    [BARE, ME, "human", "owner"],
  ]) {
    await q(
      `insert into channel_members (channel_id, member_id, member_kind, role) values ($1,$2,$3,$4)`,
      [room, member, kind, role]
    );
  }
  const doc = (id: string, owner: string, ws: string, title: string) =>
    q(
      `insert into documents (id, user_id, workspace_id, title, type) values ($1,$2,$3,$4,'markdown')`,
      [id, owner, ws, title]
    );
  await doc(D_DOC, ME, WS, "Analysis doc");
  await doc(D_OTHER, STRANGER, OTHER, "Anagram doc");
  // A record's body: a document row, never a document someone filed.
  await doc(D_BODY, ME, WS, "Analytics plan body");
  const entity = (
    id: string,
    owner: string,
    ws: string | null,
    title: string,
    opts: { deleted?: boolean; body?: string; updated?: string } = {}
  ) =>
    q(
      `insert into entities (id, user_id, workspace_id, type, title, deleted_at, document_id, updated_at)
       values ($1,$2,$3,'note',$4,$5,$6,$7)`,
      [
        id,
        owner,
        ws,
        title,
        opts.deleted ? new Date() : null,
        opts.body ?? null,
        opts.updated ?? new Date().toISOString(),
      ]
    );
  await entity(E_PLAN, ME, WS, "Analytics plan", { body: D_BODY });
  await entity(E_SECRET, STRANGER, OTHER, "Anagram secret");
  await entity(E_GONE, ME, WS, "Anabel removed", { deleted: true });
  await entity(E_MINE, ME, null, "Anabranch mine");
  await entity(E_THEIRS, STRANGER, null, "Anarchic theirs");
  // "a_b": the real match is older; a newer "axb" matches only an unescaped `_`.
  await entity(E_A_B, ME, WS, "a_b real", { updated: "2026-01-01T00:00:00Z" });
  await entity(E_AXB, ME, WS, "axb newest", {
    updated: "2026-12-01T00:00:00Z",
  });
  await entity(E_FILED, ME, WS2, "Anatomy filed");
  await q(
    `insert into relations (id, user_id, workspace_id, source_entity_id, target_entity_id, type)
     values ($1,$2,$3,$4,$5,'belongs_to_project')`,
    [randomUUID(), ME, WS2, E_FILED, P1]
  );
  await q(
    `insert into views (id, workspace_id, user_id, type, category, name)
     values ($1,$2,$3,'kanban','structured','Ana board'), ($4,$5,$6,'table','structured','Anagram view'),
            ($7,$8,$3,'table','structured','Ana annex roadmap')`,
    [V_BOARD, WS, ME, V_OTHER, OTHER, STRANGER, V_ANNEX, WS2]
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

  it("@ in a room of people: its members first, then the space's people and agents; a stranger never", async () => {
    const { mentionables } = await caller(ME).listMentionables({
      channelId: ROOM,
      query: "ana",
    });
    // Rank (prefix before word prefix), then tier (room, space people,
    // space agents), then name. STRANGER is not in the space.
    expect(ids(mentionables)).toEqual([ANA, ANA_BOT, ANA_HELPER, BOB]);
    expect(mentionables[0]).toEqual({
      id: ANA,
      name: "Ana Lopez",
      kind: "human",
    });
    expect(mentionables[1]).toEqual({
      id: ANA_BOT,
      name: "Ana Bot",
      kind: "ai_agent",
    });
  });

  it("@ never shows an address as a name: a person without one is found by it and reads Member", async () => {
    const ZED = randomUUID();
    await q(
      `insert into users (id, email, name, user_type) values ($1, 'zed@x.test', null, 'human')`,
      [ZED]
    );
    await q(
      `insert into workspace_members (workspace_id, user_id, role) values ($1, $2, 'editor')`,
      [WS, ZED]
    );
    const read = async () =>
      (await caller(ME).listMentionables({ channelId: ROOM, query: "zed@" }))
        .mentionables;
    try {
      // From the space, then from the room's own roster.
      expect(await read()).toEqual([
        { id: ZED, name: "Member", kind: "human" },
      ]);
      await q(
        `insert into channel_members (channel_id, member_id, member_kind, role) values ($1, $2, 'human', 'member')`,
        [ROOM, ZED]
      );
      expect(await read()).toEqual([
        { id: ZED, name: "Member", kind: "human" },
      ]);
    } finally {
      await q(`delete from channel_members where member_id = $1`, [ZED]);
      await q(`delete from workspace_members where user_id = $1`, [ZED]);
      await q(`delete from users where id = $1`, [ZED]);
    }
  });

  it("@ in a room with an agent on its roster: only the roster's agents", async () => {
    const { mentionables } = await caller(ME).listMentionables({
      channelId: TEAM,
      query: "ana",
    });
    expect(ids(mentionables)).toEqual([ANA_HELPER, ANA, BOB]);
    expect(mentionables[0]!.kind).toBe("ai_agent");
  });

  it("# in a space: its records, views, filed documents, live channels and projects, each its marker; nothing else", async () => {
    const { hashables } = await caller(ME).listMentionables({
      channelId: ROOM,
      query: "ana",
    });
    const got = ids(hashables);
    // The channel's own project leads.
    expect(got[0]).toBe(`project:${P1}`);
    expect([...got].sort()).toEqual(
      [
        `entity:${E_PLAN}`,
        // ME's own pod-personal record (a pod-wide global of the lens).
        `entity:${E_MINE}`,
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

  it("# in a channel with no space: the viewer's whole floor, never another's private rows", async () => {
    const { hashables } = await caller(ME).listMentionables({
      channelId: LONE,
      query: "ana",
    });
    expect([...ids(hashables)].sort()).toEqual(
      [
        `entity:${E_PLAN}`,
        `entity:${E_MINE}`,
        `view:${V_BOARD}`,
        `doc:${D_DOC}`,
        `channel:${BARE}`,
        // ME's own thread in OTHER: readable, and no space narrows here.
        `channel:${AWAY}`,
        `project:${P1}`,
        // ME's second space's record and view: no space narrows here.
        `entity:${E_FILED}`,
        `view:${V_ANNEX}`,
      ].sort()
    );
  });

  it("kinds narrows, and limit caps each list", async () => {
    const people = await caller(ME).listMentionables({
      channelId: ROOM,
      kinds: ["human"],
    });
    expect(people.hashables).toEqual([]);
    expect(people.mentionables.length).toBeGreaterThan(0);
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

  it("a LIKE wildcard in the query is text: a newer near-match never fills the limit", async () => {
    const { hashables } = await caller(ME).listMentionables({
      channelId: ROOM,
      query: "a_b",
      kinds: ["entity"],
      limit: 1,
    });
    expect(ids(hashables)).toEqual([`entity:${E_A_B}`]);
  });
});

describe("listMentionables without a channel: the place the frame door hands in", () => {
  const viewer = { userId: ME };

  it("a space: its people and agents (no roster), and the space's things, as a room of that space", async () => {
    const answer = await listMentionables(viewer, {
      query: "ana",
      limit: 20,
      place: { kind: "space", workspaceId: WS },
    });
    // Rank, then tier (the space's people, then its agents), then name; the
    // other space's CARL and the stranger never.
    expect(ids(answer.mentionables)).toEqual([ANA, ANA_BOT, ANA_HELPER, BOB]);
    expect([...ids(answer.hashables)].sort()).toEqual(
      [
        `entity:${E_PLAN}`,
        `entity:${E_MINE}`,
        `view:${V_BOARD}`,
        `doc:${D_DOC}`,
        `channel:${BARE}`,
        `project:${P1}`,
      ].sort()
    );
  });

  it("no space: # on the viewer's floor, and no people (a room with no space has none)", async () => {
    const answer = await listMentionables(viewer, {
      query: "ana",
      limit: 20,
      place: { kind: "space", workspaceId: null },
    });
    expect(answer.mentionables).toEqual([]);
    expect(ids(answer.hashables)).toContain(`entity:${E_MINE}`);
    expect(ids(answer.hashables)).not.toContain(`entity:${E_SECRET}`);
  });

  it("a project: the people of each of its spaces, records filed in it only, its spaces' views, the project first", async () => {
    const answer = await listMentionables(viewer, {
      query: "ana",
      limit: 20,
      place: { kind: "project", projectId: P1, workspaceIds: [WS, WS2] },
    });
    expect(ids(answer.mentionables)).toEqual([
      ANA,
      CARL,
      ANA_BOT,
      ANA_HELPER,
      BOB,
    ]);
    const got = ids(answer.hashables);
    expect(got[0]).toBe(`project:${P1}`);
    expect([...got].sort()).toEqual(
      [
        `project:${P1}`,
        // Filed in P1 (in WS2); WS's unfiled E_PLAN and the personal E_MINE are not.
        `entity:${E_FILED}`,
        `view:${V_BOARD}`,
        `view:${V_ANNEX}`,
        `doc:${D_DOC}`,
        `channel:${BARE}`,
      ].sort()
    );
  });

  it("a project whose spaces the caller reads none of: no people and no space rows", async () => {
    const answer = await listMentionables(viewer, {
      query: "ana",
      limit: 20,
      place: { kind: "project", projectId: P1, workspaceIds: [] },
    });
    expect(answer.mentionables).toEqual([]);
    expect([...ids(answer.hashables)].sort()).toEqual(
      [`project:${P1}`, `entity:${E_FILED}`].sort()
    );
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
      channelId: AWAY,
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
