/**
 * A text written for several people names a thing when every one of them may
 * open it. Two people, Olive and Ben, one shared space; the real channel,
 * record, document, view and session read rules on PGlite.
 *
 * Real: the recap, the telling of other rooms, the outputs reader, the room
 * audience. Faked: the model, the room's insert, the review gate, the close.
 */
import { randomUUID } from "node:crypto";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => {
  process.env.DATABASE_URL ??= "postgresql://test:test@localhost:5432/test";
  const state = {
    client: null as null | {
      exec: (sql: string) => Promise<unknown>;
      query: (sql: string, params?: unknown[]) => Promise<unknown>;
    },
    db: null as unknown,
    posted: [] as Array<{
      channelId: string;
      content: string;
      metadata?: { eventId?: string | null };
    }>,
    asked: [] as string[],
    /** Who each read of "may they open it" was for. */
    checks: [] as string[][],
    filed: [] as Array<{ data: Record<string, unknown> }>,
    closed: [] as string[],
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
vi.mock("@synap/database", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  db: await h.init(),
  getDb: async () => h.init(),
  insertChannelMessage: async (m: (typeof h.posted)[number]) => {
    h.posted.push(m);
    return { inserted: true };
  },
}));
vi.mock("@synap/intelligence-client", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  resolveIntelligenceService: async () => ({
    endpoint: "http://model.test",
    serviceApiKey: "k",
    agentUserId: "agent",
  }),
  // No text back: the recap falls back on its own words.
  requestHeadlessChatText: async (
    _url: string,
    _key: string,
    p: { query: string }
  ) => {
    h.asked.push(p.query);
    return { text: "" };
  },
}));
vi.mock("../../../utils/read-by-all.js", async (importOriginal) => {
  const real =
    await importOriginal<typeof import("../../../utils/read-by-all.js")>();
  return {
    ...real,
    readByAll: (...args: Parameters<typeof real.readByAll>) => {
      h.checks.push([...args[2]]);
      return real.readByAll(...args);
    },
  };
});
vi.mock("../../../utils/permission-check.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  checkPermissionOrPropose: async (p: (typeof h.filed)[number]) => {
    h.filed.push(p);
    return { proposalId: "p" };
  },
}));
vi.mock("../../focus-sessions/complete-session.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  completeFocusSession: async (p: { summary: string }) => {
    h.closed.push(p.summary);
    return null;
  },
}));

import { db } from "@synap/database";
import { pgliteAllTablesDdl } from "../../../__tests__/pglite-ddl.js";
import { SESSION_ROOM_CONTEXT_TYPE } from "../../../utils/channel-visibility.js";
import { loadReadableDocumentTitles } from "../../../utils/document-edit-access.js";
import { peopleReadingChannel, readByAll } from "../../../utils/read-by-all.js";
import {
  listOutputsForSessions,
  listSessionOutputs,
} from "../../focus-sessions/session-outputs.js";
import { SESSION_DOCUMENT_LABEL } from "../../session-document/label.js";
import { runSessionRecap } from "../../session-recap/run-session-recap.js";
import { tellOtherRooms } from "../tell-other-rooms.js";

const q = (sql: string, params?: unknown[]) => h.client!.query(sql, params);
const id = () => randomUUID();
const [OLIVE, BEN, HELPER, LIMITED] = [id(), id(), id(), id()];
const TEAM = id();
/** Read by both; by Olive and her helper; by both, as the session's own room. */
const [TEAM_ROOM, OWN_ROOM, SESSION_ROOM] = [id(), id(), id()];
const [OWN_NOTE, TEAM_NOTE] = [id(), id()];
const [OWN_DOC, TEAM_DOC, GONE_DOC] = [id(), id(), id()];
const [BODY_DOC, CANVAS_DOC, REPORT_DOC] = [id(), id(), id()];
const [OWN_VIEW, TEAM_VIEW] = [id(), id()];
/** Its own room seats Ben: he reads the session. */
const SHARED_SESSION = id();

const session = (sessionId: string, room: string, subject: string | null) =>
  q(
    `insert into focus_sessions (id, user_id, workspace_id, channel_id, subject_entity_id, goal, title, status, agent_ids, expected_outputs, started_at, created_at, updated_at)
     values ($1, $2, null, $3, $4, 'g', 'The fair', 'active', '{}', '[]'::jsonb, now(), now(), now())`,
    [sessionId, OLIVE, room, subject]
  );
const produced = (sessionId: string, entityId: string) =>
  q(
    `insert into links (id, created_by, from_type, from_id, to_type, to_id, link_type, state) values ($1, $2, 'session', $3, 'entity', $4, 'produced', 'active')`,
    [id(), OLIVE, sessionId, entityId]
  );
const artifact = (
  sessionId: string,
  kind: string,
  refId: string,
  title: string,
  props: object = {}
) =>
  q(
    `insert into artifacts (id, session_id, user_id, kind, ref_id, title, props, origin_kind, state, created_at) values ($1, $2, $3, $4, $5, $6, $7::jsonb, 'agent', 'working', now())`,
    [id(), sessionId, OLIVE, kind, refId, title, JSON.stringify(props)]
  );

beforeAll(async () => {
  await h.init();
  await h.client!.exec(pgliteAllTablesDdl());
  for (const person of [OLIVE, BEN, LIMITED])
    await q(
      `insert into users (id, email, name, user_type) values ($1, $1, 'P', 'human')`,
      [person]
    );
  await q(
    `insert into users (id, email, name, user_type, created_by_user_id) values ($1, $1, 'Helper', 'agent', $2)`,
    [HELPER, OLIVE]
  );
  await q(
    `insert into workspaces (id, name, owner_id) values ($1, 'Team', $2)`,
    [TEAM, OLIVE]
  );
  for (const person of [OLIVE, BEN])
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role) values ($1, $2, $3, 'editor')`,
      [id(), TEAM, person]
    );
  // A person a role limits, seated in a space of their own: what they hold
  // is read with the roles, not the short way.
  const limitedRole = (
    (await q(
      `insert into grant_roles (name, permissions, for_people, base, came_from)
       values ('Notes only', '{entity.note.read}'::text[], true, 'editor', 'person') returning id`
    )) as { rows: Array<{ id: string }> }
  ).rows[0]!;
  const OTHER = id();
  await q(
    `insert into workspaces (id, name, owner_id) values ($1, 'Other', $2)`,
    [OTHER, LIMITED]
  );
  await q(
    `insert into workspace_members (id, workspace_id, user_id, role, team_role_id) values ($1, $2, $3, 'editor', $4)`,
    [id(), OTHER, LIMITED, limitedRole.id]
  );
  for (const [room, type, space, about, aboutId] of [
    [TEAM_ROOM, "group", TEAM, null, null],
    [OWN_ROOM, "thread", null, null, null],
    [SESSION_ROOM, "group", null, SESSION_ROOM_CONTEXT_TYPE, SHARED_SESSION],
  ])
    await q(
      `insert into channels (id, user_id, workspace_id, channel_type, scope, status, title, context_object_type, context_object_id)
       values ($1, $2, $3, $4, 'pod', 'active', 'room', $5, $6)`,
      [room, OLIVE, space, type, about, aboutId]
    );
  for (const [room, member, kind] of [
    [OWN_ROOM, HELPER, "agent"],
    [SESSION_ROOM, BEN, "human"],
  ])
    await q(
      `insert into channel_members (id, channel_id, member_id, member_kind, role) values ($1, $2, $3, $4, 'member')`,
      [id(), room, member, kind]
    );
  const NOTE = id();
  await q(
    `insert into profiles (id, slug, display_name, profile_kind, scope, entity_scope, is_active, ui_hints, workspace_id)
     values ($1, 'note', 'Note', 'kind', 'system', 'pod', true, '{}'::jsonb, null)`,
    [NOTE]
  );
  for (const [doc, title, space, deleted] of [
    [OWN_DOC, "OWN-DOC", null, null],
    [TEAM_DOC, "TEAM-DOC", TEAM, null],
    [GONE_DOC, "GONE-DOC", null, new Date()],
    [BODY_DOC, "BODY-DOC", null, null],
    [CANVAS_DOC, "CANVAS-DOC", null, null],
    [REPORT_DOC, "REPORT-DOC", null, null],
  ])
    await q(
      `insert into documents (id, title, type, storage_key, user_id, workspace_id, deleted_at) values ($1, $2, 'markdown', 'k', $3, $4, $5)`,
      [doc, title, OLIVE, space, deleted]
    );
  for (const [entity, title, space, body] of [
    [OWN_NOTE, "OWN-NOTE", null, null],
    [TEAM_NOTE, "TEAM-NOTE", TEAM, BODY_DOC],
  ])
    await q(
      `insert into entities (id, user_id, workspace_id, profile_id, type, title, properties, system_data, document_id)
       values ($1, $2, $3, $4, 'note', $5, '{"mimeType":"text/plain"}'::jsonb, '{}'::jsonb, $6)`,
      [entity, OLIVE, space, NOTE, title, body]
    );
  for (const [view, name, space, canvas] of [
    [OWN_VIEW, "OWN-VIEW", null, null],
    [TEAM_VIEW, "TEAM-VIEW", TEAM, CANVAS_DOC],
  ])
    await q(
      `insert into views (id, name, type, user_id, workspace_id, document_id) values ($1, $2, 'table', $3, $4, $5)`,
      [view, name, OLIVE, space, canvas]
    );
  for (const room of [TEAM_ROOM, OWN_ROOM])
    for (const [type, thing] of [
      ["entity", OWN_NOTE],
      ["entity", TEAM_NOTE],
      ["document", OWN_DOC],
      ["document", TEAM_DOC],
    ])
      await q(
        `insert into channel_context_items (id, channel_id, object_type, object_id, relationship_type, user_id) values ($1, $2, $3, $4, 'referenced', $5)`,
        [id(), room, type, thing, OLIVE]
      );
  await session(SHARED_SESSION, SESSION_ROOM, null);
  await artifact(SHARED_SESSION, "document", REPORT_DOC, "REPORT-DOC", {
    expectedLabel: SESSION_DOCUMENT_LABEL,
  });
  await artifact(SHARED_SESSION, "document", OWN_DOC, "OWN-DOC");
  await artifact(SHARED_SESSION, "document", TEAM_DOC, "TEAM-DOC");
  await artifact(SHARED_SESSION, "document", GONE_DOC, "GONE-DOC");
  await artifact(SHARED_SESSION, "view", OWN_VIEW, "OWN-VIEW");
  await artifact(SHARED_SESSION, "view", TEAM_VIEW, "TEAM-VIEW");
  await artifact(SHARED_SESSION, "url", "https://x.test", "A LINK");
  await produced(SHARED_SESSION, OWN_NOTE);
  await produced(SHARED_SESSION, TEAM_NOTE);
});
beforeEach(() => {
  h.posted.length = 0;
  h.asked.length = 0;
  h.checks.length = 0;
  h.filed.length = 0;
  h.closed.length = 0;
});

describe("who reads a room", () => {
  it("its people, never an agent seated in it", async () => {
    expect((await peopleReadingChannel(TEAM_ROOM)).sort()).toEqual(
      [OLIVE, BEN].sort()
    );
    expect(await peopleReadingChannel(OWN_ROOM)).toEqual([OLIVE]);
  });
});

describe("the recap of a session", () => {
  const recap = async (
    room: string,
    subject: string | null,
    made: string[]
  ) => {
    const sessionId = id();
    await session(sessionId, room, subject);
    for (const entity of made) await produced(sessionId, entity);
    await runSessionRecap({ sessionId, userId: OLIVE });
    expect(h.posted).toHaveLength(1);
    return {
      everywhere: JSON.stringify([h.posted, h.asked, h.filed, h.closed]),
      post: h.posted[0]!,
    };
  };

  it("names what everybody in the room may open, and nothing else", async () => {
    const { everywhere, post } = await recap(TEAM_ROOM, OWN_NOTE, [
      OWN_NOTE,
      TEAM_NOTE,
    ]);
    expect(h.asked).toHaveLength(1);
    expect(h.asked[0]).toContain("TEAM-NOTE");
    expect(post.content).toContain("TEAM-NOTE");
    expect(everywhere).not.toContain("OWN-NOTE");
    expect(everywhere).not.toContain(OWN_NOTE);
    expect(post.metadata!.eventId).toBeNull();
  });

  it("names the event when everybody in the room may open it", async () => {
    const { post } = await recap(TEAM_ROOM, TEAM_NOTE, [TEAM_NOTE]);
    expect(post.content).toContain("**Event recap — TEAM-NOTE**");
    expect(post.metadata!.eventId).toBe(TEAM_NOTE);
  });

  it("with nothing to name: how many", async () => {
    const { everywhere, post } = await recap(TEAM_ROOM, null, [OWN_NOTE]);
    expect(post.content).toContain("- 1 more, not named here");
    expect(everywhere).not.toContain("OWN-NOTE");
  });

  it("in a room its owner reads alone, helper or not: everything", async () => {
    const { post } = await recap(OWN_ROOM, OWN_NOTE, [OWN_NOTE, TEAM_NOTE]);
    expect(post.content).toContain("**Event recap — OWN-NOTE**");
    expect(post.content).toContain("- OWN-NOTE [note]");
    expect(post.content).toContain("- TEAM-NOTE [note]");
  });
});

describe("a change told in the other rooms", () => {
  const told = async (
    subjectType: "entity" | "document",
    subjectId: string
  ) => {
    await tellOtherRooms({
      subjectType,
      subjectId,
      factId: id(),
      sessionId: null,
    });
    expect(h.posted).toHaveLength(2);
    return Object.fromEntries(h.posted.map((m) => [m.channelId, m.content]));
  };

  it.each<["entity" | "document", string, string, string]>([
    ["entity", OWN_NOTE, 'note "OWN-NOTE"', "A record changed"],
    ["document", OWN_DOC, 'document "OWN-DOC"', "A document changed"],
  ])(
    "%s of one person: named in their own room only",
    async (type, thing, name, neutral) => {
      const lines = await told(type, thing);
      expect(lines[OWN_ROOM]).toContain(name);
      expect(lines[TEAM_ROOM]).toBe(
        `[Cross-channel update] ${neutral} in another conversation.`
      );
    }
  );

  it.each<["entity" | "document", string, string]>([
    ["entity", TEAM_NOTE, 'note "TEAM-NOTE"'],
    ["document", TEAM_DOC, 'document "TEAM-DOC"'],
  ])("%s of the space: named in both", async (type, thing, name) => {
    const lines = await told(type, thing);
    expect(lines[OWN_ROOM]).toContain(name);
    expect(lines[TEAM_ROOM]).toContain(name);
  });

  it("asks each person once per change, however many rooms they read", async () => {
    const rooms = Array.from({ length: 8 }, id);
    for (const room of rooms)
      await q(
        `insert into channels (id, user_id, workspace_id, channel_type, scope, status, title) values ($1, $2, $3, 'group', 'workspace', 'active', 'room')`,
        [room, OLIVE, TEAM]
      );
    const tell = async (thing: string) => {
      for (const room of rooms)
        await q(
          `insert into channel_context_items (id, channel_id, object_type, object_id, relationship_type, user_id) values ($1, $2, 'document', $3, 'referenced', $4)`,
          [id(), room, thing, OLIVE]
        );
      await tellOtherRooms({
        subjectType: "document",
        subjectId: thing,
        factId: id(),
        sessionId: null,
      });
      const lines = h.posted.splice(0).map((m) => m.content);
      expect(lines).toHaveLength(rooms.length);
      return { lines: [...new Set(lines)], asked: h.checks.splice(0).flat() };
    };
    // Both may open it: each is asked once for the eight rooms.
    const open = await tell(CANVAS_DOC);
    expect(open.lines).toEqual([
      '[Cross-channel update] The document "CANVAS-DOC" was updated in another conversation.',
    ]);
    expect(open.asked.sort()).toEqual([OLIVE, BEN].sort());
    // Nobody may open one that is gone: the first answer holds for every room.
    const gone = await tell(GONE_DOC);
    expect(gone.lines).toEqual([
      "[Cross-channel update] A document changed in another conversation.",
    ]);
    expect(gone.asked).toHaveLength(1);
  });
});

describe("what a session produced", () => {
  const outputs = async (userId: string, readers?: string[]) => {
    const read = await listSessionOutputs({
      db,
      userId,
      sessionId: SHARED_SESSION,
      roster: true,
      ...(readers ? { readers } : {}),
    });
    return new Map(read!.outputs.map((o) => [o.refId, o]));
  };

  it("its owner reads every title, kind and preview", async () => {
    const seen = await outputs(OLIVE);
    expect([...seen.values()].map((o) => o.title).sort()).toEqual(
      [
        "A LINK",
        "GONE-DOC",
        "OWN-DOC",
        "OWN-NOTE",
        "OWN-VIEW",
        "REPORT-DOC",
        "TEAM-DOC",
        "TEAM-NOTE",
        "TEAM-VIEW",
      ].sort()
    );
    expect(seen.get(OWN_NOTE)).toMatchObject({
      entityProfile: { slug: "note" },
      media: { mimeType: "text/plain" },
    });
    expect(seen.get(OWN_DOC)!.media).toBeDefined();
  });

  for (const [who, read] of [
    ["somebody on its roster", () => outputs(BEN)],
    ["a text for both of them", () => outputs(OLIVE, [OLIVE, BEN])],
  ] as const)
    it(`${who}: what they may open by name, the rest by its kind`, async () => {
      const seen = await read();
      expect(seen.size).toBe(9);
      const title = (ref: string) => seen.get(ref)!.title;
      expect(
        [TEAM_DOC, TEAM_NOTE, TEAM_VIEW, REPORT_DOC, "https://x.test"].map(
          title
        )
      ).toEqual(["TEAM-DOC", "TEAM-NOTE", "TEAM-VIEW", "REPORT-DOC", "A LINK"]);
      expect([OWN_DOC, GONE_DOC, OWN_VIEW].map(title)).toEqual([
        "Document",
        "Document",
        "View",
      ]);
      expect(JSON.stringify([...seen.values()])).not.toMatch(/OWN-|GONE-/);
      expect(seen.get(OWN_NOTE)!.entityProfile).toBeUndefined();
      expect(seen.get(OWN_NOTE)!.media).toBeUndefined();
      expect(seen.get(OWN_DOC)!.media).toBeUndefined();
    });

  it("a list of sessions follows the person it is listed for", async () => {
    const sessions = [
      { id: SHARED_SESSION, userId: OLIVE, expectedOutputs: [] },
    ];
    const titles = async (reader: string) =>
      (await listOutputsForSessions(db, sessions, [reader]))
        .get(SHARED_SESSION)!
        .outputs.map((o) => o.title);
    expect(await titles(OLIVE)).toContain("OWN-DOC");
    expect(await titles(BEN)).not.toContain("OWN-DOC");
    expect(await titles(BEN)).toContain("TEAM-DOC");
  });
});

describe("what everybody may open", () => {
  const DOCS = [OWN_DOC, TEAM_DOC, GONE_DOC, BODY_DOC, CANVAS_DOC, REPORT_DOC];

  it("documents: exactly what each one's own title door opens", async () => {
    const doors = await Promise.all(
      [OLIVE, BEN].map((p) => loadReadableDocumentTitles(p, DOCS))
    );
    const both = DOCS.filter((d) => doors.every((door) => door.has(d)));
    expect(both).toEqual([TEAM_DOC, BODY_DOC, CANVAS_DOC, REPORT_DOC]);
    expect(
      [...(await readByAll("document", DOCS, [OLIVE, BEN]))].sort()
    ).toEqual([...both].sort());
    for (const [i, person] of [OLIVE, BEN].entries())
      expect([...(await readByAll("document", DOCS, [person]))].sort()).toEqual(
        [...doors[i]!.keys()].sort()
      );
  });

  it("the same few statements a kind, for thirty people as for one", async () => {
    const people = [OLIVE, BEN, ...Array.from({ length: 28 }, id)];
    const spy = vi.spyOn(h.client!, "query");
    const asked = async (kind: "entity" | "document", readers: string[]) => {
      spy.mockClear();
      await readByAll(kind, [OWN_NOTE, TEAM_NOTE, OWN_DOC, TEAM_DOC], readers);
      return spy.mock.calls.length;
    };
    // The statements themselves, named when the counts differ.
    const said = () =>
      JSON.stringify(spy.mock.calls.map((c) => String(c[0]).slice(0, 90)));
    for (const kind of ["entity", "document"] as const) {
      // The cost does not follow the number of readers: what they hold is one
      // read for them all (`personRoleProbes`), one more for those a role
      // limits, then the one statement. One reader no role limits: the probe
      // and the statement; everyone else adds the same few for thirty as for two.
      expect(await asked(kind, [OLIVE])).toBeLessThanOrEqual(2);
      // Two readers, one of them limited by a role: the same statements as
      // thirty (the short way answers only when no role limits anybody).
      const two = await asked(kind, [OLIVE, LIMITED]);
      expect(await asked(kind, [...people, LIMITED]), said()).toBe(two);
    }
    spy.mockRestore();
  });
});
