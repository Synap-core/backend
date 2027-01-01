/**
 * A session whose writes are proposals holds EVERY write that names it at the
 * Hub door, by header alone (Synap report 56394b0d, the Menteo visit run).
 *
 * A run's session asks first (`metadata.governance.forceProposeWrites`). The
 * agent service names the run's session on every Hub write (`X-Session-Id`);
 * the session middleware verifies it is the caller's own and makes it the
 * request's named session; each write door's gate reads the session's rule
 * from it, so an update, a role's fields, a document edit and a relation are
 * each held by it with no `sessionId` in the body.
 *
 * Driven through the REAL session middleware, the REAL Hub routes
 * (`PATCH /entities/:id`, `PATCH /facets/:facetId`,
 * `POST /documents/:id/patch`, `POST /relations`), the REAL doors behind
 * them and the REAL gate and engine, on PGlite with every table. The session
 * travels ONLY in the header: no body names it. Stubbed: the key auth (a stub
 * that sets what it sets: the person, the agent, the scopes), the document
 * store (in memory), the event log, realtime and the job queue.
 *
 * A person's `auto` rule covers every one of these writes, so the ONLY thing
 * that can make them wait is the session: the open session's control applies
 * each one (rules out "it proposes anyway").
 */
import { describe, it, expect, beforeAll, vi } from "vitest";
import { randomUUID, createHash } from "node:crypto";

const h = vi.hoisted(() => {
  const state = {
    client: null as null | {
      exec: (sql: string) => Promise<unknown>;
      query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
    },
    blobs: new Map<string, string>(),
    db: null as unknown,
    async init(): Promise<unknown> {
      if (!state.db) {
        const { PGlite } = await import("@electric-sql/pglite");
        const { drizzle } = await import("drizzle-orm/pglite");
        const schema = await import("@synap/database/schema");
        const client = new PGlite();
        state.client = client as unknown as typeof state.client;
        const db = drizzle(client, { schema });
        // PGlite is ONE connection: a transaction body runs on the same
        // handle (as permission-check.can-apply.real-gate.pglite.test.ts),
        // or a door that reads `db` inside its transaction waits forever.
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
  const eventRepository = new Proxy(
    {},
    { get: () => async () => ({ id: "event" }) }
  );
  return {
    ...actual,
    db,
    getDb: async () => db,
    eventRepository,
    registerIdentitySignals: async () => undefined,
    emitDocumentContentReplaced: async () => ({ ok: true }),
  };
});
// What a post's turn trigger is handed (the turn itself runs later, on the
// queue): the session the later turn runs in is the seam under test.
const triggers = vi.hoisted(
  () => [] as Array<{ channelId: string; focusSessionId?: string | null }>
);
vi.mock("../../../utils/trigger-auto-respond.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  triggerAutoRespond: async (params: {
    channelId: string;
    focusSessionId?: string | null;
  }) => {
    triggers.push(params);
    return true;
  },
}));
vi.mock("@synap/storage", () => ({
  storage: {
    buildPath: (u: string, k: string, id: string, ext: string) =>
      `${u}/${k}/${id}.${ext}`,
    upload: async (key: string, body: string | Buffer) => {
      const text = Buffer.isBuffer(body) ? body.toString("utf-8") : body;
      h.blobs.set(key, text);
      const checksum = `sha256:${createHash("sha256").update(text).digest("hex")}`;
      return { url: key, path: key, size: text.length, checksum };
    },
    downloadBuffer: async (key: string) =>
      Buffer.from(h.blobs.get(key) ?? "", "utf-8"),
    delete: async (key: string) => {
      h.blobs.delete(key);
    },
  },
}));
vi.mock("@synap/events", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  ...(await import("../../../__tests__/owed-facts.js")).stubOwedFacts(),
  getBoss: () => ({ send: async () => null }),
}));
vi.mock("../../../utils/chat-realtime-broadcast.js", () => ({
  emitChatEvent: () => undefined,
}));
vi.mock("../../../utils/domain-event-bridge.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  emitHubRealtimeEvent: vi.fn(),
}));
vi.mock("../../../utils/split-brain-service.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  isPodReadOnly: vi.fn(async () => false),
  getSyncGenerationState: vi.fn(async () => ({
    role: "primary",
    splitBrainDetected: false,
    generation: 1,
    lastPeerGeneration: 0,
    lastPeerContact: null,
  })),
}));

import { OpenAPIHono } from "@hono/zod-openapi";
import {
  runWithActingAgent,
  runWithDelegatedTurnAgent,
  runWithDerivedSession,
  runWithTurnChannel,
} from "@synap/database";
import {
  allSchemaTables,
  externalLinksUniqueIndexDdl,
  linksUniqueEdgeDdl,
  pgliteSchemaDdl,
} from "../../../__tests__/pglite-ddl.js";
import { sessionMiddleware } from "./session.js";
import { registerEntitiesRoutes } from "../rest/entities.js";
import { registerRelationsRoutes } from "../rest/relations.js";
import { registerDocumentsRoutes } from "../rest/documents.js";
import { registerMemoryRoutes } from "../rest/memory.js";
import { registerThreadsRoutes } from "../rest/threads.js";
import { registerFocusSessionsRoutes } from "../rest/focus-sessions.js";
import { registerLinksRoutes } from "../rest/links.js";
import { registerCaptureRoutes } from "../rest/capture.js";
import type { HubVariables } from "../rest/_shared.js";

const HUMAN = randomUUID();
const AGENT = randomUUID();
const FORCED = randomUUID();
const OPEN = randomUUID();
const NOTE = randomUUID();
const ACME = randomUUID();
const DOC = randomUUID();
const LEAD_FACET = randomUUID();
const DOC_KEY = `${HUMAN}/document/${DOC}.md`;
// A shared room: the forced session's channel, its owner and a second member
// whose own agent answers there; and a stranger to it.
const ROOM = randomUUID();
const MEMBER = randomUUID();
const MEMBER_AGENT = randomUUID();
const MEMBER_NOTE = randomUUID();
const MEMBER_NOTE2 = randomUUID();
const STRANGER = randomUUID();
const STRANGER_AGENT = randomUUID();
const ME = { userId: HUMAN, agentUserId: AGENT };
// A parallel sub-agent's branch: a child channel with no session of its own.
const BRANCH = randomUUID();

const q = <T = Record<string, unknown>>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

/** The Hub as an agent key reaches it: the person, the agent, the scopes. */
function hubApp(
  who: { userId: string; agentUserId: string } = ME,
  /** The channel the turn's pod-signed delegation was minted for. */
  turnChannelId?: string,
  /** The session of the run the call comes from, known to the pod before the header. */
  runSessionId?: string
) {
  const app = new OpenAPIHono<{ Variables: HubVariables }>();
  app.use("*", async (c, next) => {
    c.set("userId", who.userId);
    c.set("agentUserId", who.agentUserId);
    c.set("scopes", ["hub-protocol.read", "hub-protocol.write"]);
    // The agent service reaches the Hub as a pod-signed turn for its person.
    const turn = () =>
      runWithDelegatedTurnAgent(
        { operatorUserId: who.userId, agentUserId: who.agentUserId },
        () =>
          runWithActingAgent(who.agentUserId, () =>
            runSessionId
              ? runWithDerivedSession(
                  runSessionId,
                  () => next(),
                  undefined,
                  true
                )
              : next()
          )
      );
    return turnChannelId ? runWithTurnChannel(turnChannelId, turn) : turn();
  });
  app.use("*", sessionMiddleware);
  registerEntitiesRoutes(app);
  registerRelationsRoutes(app);
  registerDocumentsRoutes(app);
  registerMemoryRoutes(app);
  registerThreadsRoutes(app);
  registerFocusSessionsRoutes(app);
  registerLinksRoutes(app);
  registerCaptureRoutes(app);
  return app;
}

async function send(
  method: string,
  path: string,
  body: unknown,
  sessionId: string,
  who: { userId: string; agentUserId: string } = ME
): Promise<{ status: number; body: Record<string, unknown> }> {
  const res = await hubApp(who).request(path, {
    method,
    headers: { "content-type": "application/json", "x-session-id": sessionId },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  return {
    status: res.status,
    body: text ? (JSON.parse(text) as Record<string, unknown>) : {},
  };
}

/** A write that names its session ONLY in the body (no header). */
async function sendBody(
  method: string,
  path: string,
  body: Record<string, unknown>,
  sessionId: string,
  who: { userId: string; agentUserId: string } = ME
): Promise<{ status: number; body: Record<string, unknown> }> {
  const res = await hubApp(who).request(path, {
    method,
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ ...body, sessionId }),
  });
  const text = await res.text();
  return {
    status: res.status,
    body: text ? (JSON.parse(text) as Record<string, unknown>) : {},
  };
}

/** The four writes of a run, each with what shows it applied. */
const WRITES = {
  "a record update": {
    send: (s: string, mark: string) =>
      send("PATCH", `/entities/${NOTE}`, { title: `Note ${mark}` }, s),
    applied: async (mark: string) =>
      (
        await q<{ title: string }>(`select title from entities where id = $1`, [
          NOTE,
        ])
      ).rows[0]!.title === `Note ${mark}`,
  },
  "a role's fields": {
    send: (s: string, mark: string) =>
      send(
        "PATCH",
        `/facets/${LEAD_FACET}`,
        { properties: { nextAction: mark } },
        s
      ),
    applied: async (mark: string) =>
      (
        await q<{ properties: Record<string, unknown> }>(
          `select properties from entity_facets where id = $1`,
          [LEAD_FACET]
        )
      ).rows[0]!.properties.nextAction === mark,
  },
  "a document edit": {
    send: (s: string, mark: string) =>
      send(
        "POST",
        `/documents/${DOC}/patch`,
        { ops: [{ op: "append", body: `Visit note ${mark}` }] },
        s
      ),
    applied: async (mark: string) =>
      (h.blobs.get(DOC_KEY) ?? "").includes(`Visit note ${mark}`),
  },
  "a relation": {
    send: (s: string, mark: string) =>
      send(
        "POST",
        "/relations",
        {
          sourceEntityId: NOTE,
          targetEntityId: ACME,
          type: "relates_to",
          metadata: { mark },
        },
        s
      ),
    applied: async () =>
      (
        await q(
          `select id from relations where source_entity_id = $1 and target_entity_id = $2`,
          [NOTE, ACME]
        )
      ).rows.length > 0,
  },
} as const;

beforeAll(async () => {
  await h.client!.exec(pgliteSchemaDdl(allSchemaTables()));
  // The conflict targets a capture's idempotency link and a link's edge write.
  await h.client!.exec(externalLinksUniqueIndexDdl());
  await h.client!.exec(linksUniqueEdgeDdl());
  await q(
    `insert into users (id, email, name, user_type, agent_metadata, created_by_user_id)
     values ($1, 'h@x.test', 'Human', 'human', null, null),
            ($2, 'a@x.test', 'Run agent', 'agent', '{}'::jsonb, $1)`,
    [HUMAN, AGENT]
  );
  const NOTE_KIND = randomUUID();
  const COMPANY_KIND = randomUUID();
  const LEAD = randomUUID();
  await q(
    `insert into profiles (id, slug, display_name, profile_kind, scope, entity_scope, workspace_id, is_active, ui_hints, default_values, origin, user_id)
     values ($1, 'note', 'Note', 'kind', 'system', 'pod', null, true, '{}', '{}', 'authored', $4),
            ($2, 'company', 'Company', 'kind', 'system', 'pod', null, true, '{}', '{}', 'authored', $4),
            ($3, 'lead', 'Lead', 'role', 'system', 'pod', null, true, '{}', '{}', 'authored', $4)`,
    [NOTE_KIND, COMPANY_KIND, LEAD, HUMAN]
  );
  await q(`update profiles set applicable_kinds = '{company}' where id = $1`, [
    LEAD,
  ]);
  await q(
    `insert into entities (id, user_id, type, profile_id, title, workspace_id, properties, created_at)
     values ($1, $3, 'note', $4, 'Note start', null, '{}', now() - interval '1 day'),
            ($2, $3, 'company', $5, 'Menteo Client SA', null, '{}', now() - interval '1 day')`,
    [NOTE, ACME, HUMAN, NOTE_KIND, COMPANY_KIND]
  );
  await q(
    `insert into entity_facets (id, entity_id, profile_id, user_id, workspace_id, status, properties)
     values ($1, $2, $3, $4, null, null, '{}'::jsonb)`,
    [LEAD_FACET, ACME, LEAD, HUMAN]
  );
  await q(
    `insert into relation_defs (id, slug, display_name, user_id) values (gen_random_uuid(), 'relates_to', 'Relates to', $1)`,
    [HUMAN]
  );
  h.blobs.set(DOC_KEY, "# Visit\n\nStart.\n");
  await q(
    `insert into documents (id, title, type, mime_type, workspace_id, user_id, storage_key, current_version, content_revision, size, metadata, created_at, updated_at)
     values ($1, 'Visit', 'markdown', 'text/markdown', null, $2, $3, 1, 1, 0, '{}'::jsonb, now(), now())`,
    [DOC, HUMAN, DOC_KEY]
  );
  // The person trusts the agent with each of these writes.
  for (const pattern of [
    "entity.update",
    "facet.update",
    "document.update",
    "relation.create",
    "link.create",
  ]) {
    await q(
      `insert into governance_rules (principal_kind, scope_kind, target_kind, target_pattern, verdict, created_by)
       values ('any', 'pod', 'action', $1, 'auto', $2)`,
      [pattern, `user:${HUMAN}`]
    );
  }
  await q(
    `insert into focus_sessions (id, user_id, title, status, metadata)
     values ($1, $3, 'Visit report run', 'active', '{"governance":{"forceProposeWrites":true}}'::jsonb),
            ($2, $3, 'Open run', 'active', '{}'::jsonb)`,
    [FORCED, OPEN, HUMAN]
  );
  // The shared room: the forced session lives in it.
  await q(
    `insert into users (id, email, name, user_type, agent_metadata, created_by_user_id)
     values ($1, 'm@x.test', 'Member', 'human', null, null),
            ($2, 'ma@x.test', 'Member agent', 'agent', '{}'::jsonb, $1),
            ($3, 's@x.test', 'Stranger', 'human', null, null),
            ($4, 'sa@x.test', 'Stranger agent', 'agent', '{}'::jsonb, $3)`,
    [MEMBER, MEMBER_AGENT, STRANGER, STRANGER_AGENT]
  );
  await q(
    `insert into channels (id, user_id, workspace_id, title, channel_type) values ($1, $2, null, 'Visit room', 'group')`,
    [ROOM, HUMAN]
  );
  await q(
    `insert into channel_members (id, channel_id, member_id, member_kind, role) values (gen_random_uuid(), $1, $2, 'human', 'member')`,
    [ROOM, MEMBER]
  );
  await q(
    `insert into channels (id, user_id, workspace_id, title, channel_type, parent_channel_id) values ($1, $2, null, '[researcher] Visit facts', 'thread', $3)`,
    [BRANCH, HUMAN, ROOM]
  );
  await q(`update focus_sessions set channel_id = $1 where id = $2`, [
    ROOM,
    FORCED,
  ]);
  await q(
    `insert into entities (id, user_id, type, profile_id, title, workspace_id, properties, created_at)
     values ($1, $2, 'note', (select id from profiles where slug = 'note'), 'Member note', null, '{}', now() - interval '1 day')`,
    [MEMBER_NOTE, MEMBER]
  );
  await q(
    `insert into entities (id, user_id, type, profile_id, title, workspace_id, properties, created_at)
     values ($1, $2, 'note', (select id from profiles where slug = 'note'), 'Member note two', null, '{}', now() - interval '1 day')`,
    [MEMBER_NOTE2, MEMBER]
  );
}, 180_000);

const proposalsOf = async (sessionId: string) =>
  (
    await q<{ id: string; status: string; governance_reason: string | null }>(
      `select id, status, governance_reason from proposals where session_id = $1 and status = 'pending' order by created_at`,
      [sessionId]
    )
  ).rows;

describe("a session whose writes are proposals holds every write that names it by header", () => {
  for (const [what, write] of Object.entries(WRITES)) {
    it(`${what} in the forced session is a proposal, and nothing changed`, async () => {
      const before = (await proposalsOf(FORCED)).length;
      const answer = await write.send(FORCED, `forced-${what}`);

      expect(answer.body.status, JSON.stringify(answer.body)).toBe("proposed");
      const filed = await proposalsOf(FORCED);
      expect(filed.length).toBe(before + 1);
      // The card says why: the session asks, never "Changes its kind".
      expect(new Set(filed.map((r) => r.governance_reason))).toEqual(
        new Set(["SESSION_ASKS_FIRST"])
      );
      expect(await write.applied(`forced-${what}`)).toBe(false);
    }, 120_000);
  }

  // Last: the relation it creates would make the forced relation a twin.
  for (const [what, write] of Object.entries(WRITES)) {
    it(`control: ${what} in an open session applies at once`, async () => {
      const answer = await write.send(OPEN, `open-${what}`);

      expect(answer.status, JSON.stringify(answer.body)).toBeLessThan(300);
      expect(answer.body.status).not.toBe("proposed");
      expect(await write.applied(`open-${what}`)).toBe(true);
    }, 120_000);
  }
});

describe("a header the pod cannot honour is refused before any door runs", () => {
  it("someone else's session: 403, nothing written", async () => {
    const STRANGER = randomUUID();
    const THEIRS = randomUUID();
    await q(
      `insert into focus_sessions (id, user_id, title, status, metadata) values ($1, $2, 'Theirs', 'active', '{}'::jsonb)`,
      [THEIRS, STRANGER]
    );
    const answer = await WRITES["a record update"].send(THEIRS, "stranger");

    expect(answer.status).toBe(403);
    expect(answer.body.code).toBe("SESSION_NOT_YOURS");
    expect(await WRITES["a record update"].applied("stranger")).toBe(false);
  }, 60_000);
});

// An id that names no session on this pod binds no rule: the request goes on
// as if the header were absent (an id from another pod, or from a session
// deleted since). The session's rule is not skipped: there is none to skip.
describe("a header naming no session on this pod", () => {
  it("an id no session has: the write goes through, as with no header", async () => {
    const answer = await WRITES["a record update"].send(
      randomUUID(),
      "unknown-id"
    );
    expect(answer.body.status).not.toBe("proposed");
    expect(await WRITES["a record update"].applied("unknown-id")).toBe(true);
  }, 60_000);

  it("the caller's own session, deleted since: the write goes through", async () => {
    const GONE = randomUUID();
    await q(
      `insert into focus_sessions (id, user_id, title, status, metadata) values ($1, $2, 'Gone', 'active', '{}'::jsonb)`,
      [GONE, HUMAN]
    );
    await q(`delete from focus_sessions where id = $1`, [GONE]);
    const answer = await WRITES["a record update"].send(GONE, "deleted-own");
    expect(answer.body.status).not.toBe("proposed");
    expect(await WRITES["a record update"].applied("deleted-own")).toBe(true);
  }, 60_000);

  // An unknown id means "no session NAMED", never "no rule": what the pod
  // already knows of the run (its own session) still holds the write.
  it("an unknown id beside a run session that asks first: still a proposal, nothing changed", async () => {
    const res = await hubApp(ME, undefined, FORCED).request(
      `/entities/${NOTE}`,
      {
        method: "PATCH",
        headers: {
          "content-type": "application/json",
          "x-session-id": randomUUID(),
        },
        body: JSON.stringify({ title: "Note unknown-beside-run" }),
      }
    );
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.status, JSON.stringify(body)).toBe("proposed");
    expect(await WRITES["a record update"].applied("unknown-beside-run")).toBe(
      false
    );
  }, 60_000);

  it("control: the same beside an open run session applies", async () => {
    const res = await hubApp(ME, undefined, OPEN).request(`/entities/${NOTE}`, {
      method: "PATCH",
      headers: {
        "content-type": "application/json",
        "x-session-id": randomUUID(),
      },
      body: JSON.stringify({ title: "Note unknown-beside-open" }),
    });
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.status).not.toBe("proposed");
    expect(await WRITES["a record update"].applied("unknown-beside-open")).toBe(
      true
    );
  }, 60_000);

  it("control: a session that exists and asks first, someone else's, is refused and nothing changes", async () => {
    const STRANGER = randomUUID();
    const THEIRS = randomUUID();
    await q(
      `insert into focus_sessions (id, user_id, title, status, metadata) values ($1, $2, 'Theirs', 'active', $3::jsonb)`,
      [
        THEIRS,
        STRANGER,
        JSON.stringify({ governance: { forceProposeWrites: true } }),
      ]
    );
    const answer = await WRITES["a record update"].send(
      THEIRS,
      "foreign-forced"
    );
    expect(answer.status).toBe(403);
    expect(answer.body.code).toBe("SESSION_NOT_YOURS");
    expect(await WRITES["a record update"].applied("foreign-forced")).toBe(
      false
    );
  }, 60_000);
});

// A shared room (item 4): a second member's turn there names the room's
// session, owned by someone else. It is accepted (their writes work), and its
// rule holds them.
describe("a second member of the session's room", () => {
  it("names the room's session: the write works and is held by its rule", async () => {
    const answer = await send(
      "PATCH",
      `/entities/${MEMBER_NOTE}`,
      { title: "Member note, edited" },
      FORCED,
      { userId: MEMBER, agentUserId: MEMBER_AGENT }
    );
    expect(answer.status, JSON.stringify(answer.body)).toBeLessThan(300);
    expect(answer.body.status).toBe("proposed");
    const { rows } = await q<{ title: string }>(
      `select title from entities where id = $1`,
      [MEMBER_NOTE]
    );
    expect(rows[0]!.title).toBe("Member note");
  }, 120_000);

  it("control: someone outside the room is refused (403)", async () => {
    const answer = await send(
      "PATCH",
      `/entities/${MEMBER_NOTE}`,
      { title: "Stranger edit" },
      FORCED,
      { userId: STRANGER, agentUserId: STRANGER_AGENT }
    );
    expect(answer.status).toBe(403);
    expect(answer.body.code).toBe("SESSION_NOT_YOURS");
  }, 60_000);
});

// The strictest rule wins (item 5): a body naming another of the caller's
// sessions never takes the write out of the session the request names.
describe("a body session beside the header", () => {
  it("an open session in the body does not lift the header's rule", async () => {
    const answer = await send(
      "PATCH",
      `/entities/${NOTE}`,
      { title: "Note body-escape", sessionId: OPEN },
      FORCED
    );
    expect(answer.body.status, JSON.stringify(answer.body)).toBe("proposed");
    expect(await WRITES["a record update"].applied("body-escape")).toBe(false);
  }, 120_000);
});

// POST /memory follows the rule (item 7): a remembered fact has no review
// step, so in a session that asks first it is refused and nothing is saved.
describe("a remembered fact in a session that asks first", () => {
  const facts = async () =>
    Number(
      (
        await q<{ n: string }>(
          `select count(*)::text as n from knowledge_facts where user_id = $1`,
          [HUMAN]
        )
      ).rows[0]!.n
    );

  it("is refused (409 SESSION_ASKS_FIRST), nothing saved", async () => {
    const before = await facts();
    const answer = await send(
      "POST",
      "/memory",
      { fact: "Menteo prefers visits on Tuesdays" },
      FORCED
    );
    expect(answer.status).toBe(409);
    expect(answer.body.code).toBe("SESSION_ASKS_FIRST");
    expect(await facts()).toBe(before);
  }, 60_000);

  // The same check holds every memory write door.
  const OTHER_DOORS: Array<[string, Record<string, unknown>]> = [
    [
      "/memory/turns",
      { sessionId: "grouping", turns: [{ role: "user", content: "Tuesdays" }] },
    ],
    ["/memory/sessions", { sessionId: "grouping", summary: "Visits" }],
    [
      "/memory/writes",
      {
        entries: [
          { action: "remember", target: "Menteo", content: "Tuesdays" },
        ],
      },
    ],
  ];
  for (const [path, body] of OTHER_DOORS) {
    it(`${path}: refused (409 SESSION_ASKS_FIRST) in the forced session, nothing saved`, async () => {
      const before = await facts();
      const answer = await send("POST", path, body, FORCED);
      expect(answer.status, JSON.stringify(answer.body)).toBe(409);
      expect(answer.body.code).toBe("SESSION_ASKS_FIRST");
      expect(await facts()).toBe(before);
    }, 60_000);

    it(`control: ${path} in an open session is not refused`, async () => {
      const answer = await send("POST", path, body, OPEN);
      expect(answer.status, JSON.stringify(answer.body)).toBeLessThan(300);
    }, 60_000);
  }

  // Deleting a remembered fact is a write too.
  const FACT = randomUUID();
  it("DELETE /memory/{id}: refused (409 SESSION_ASKS_FIRST) in the forced session", async () => {
    const answer = await send(
      "DELETE",
      `/memory/${FACT}?userId=${ME.userId}`,
      undefined,
      FORCED
    );
    expect(answer.status, JSON.stringify(answer.body)).toBe(409);
    expect(answer.body.code).toBe("SESSION_ASKS_FIRST");
  }, 60_000);

  it("control: DELETE /memory/{id} in an open session goes through", async () => {
    const answer = await send(
      "DELETE",
      `/memory/${FACT}?userId=${ME.userId}`,
      undefined,
      OPEN
    );
    expect(answer.status, JSON.stringify(answer.body)).toBe(200);
  }, 60_000);

  it("control: in an open session the rule does not refuse it", async () => {
    const answer = await send(
      "POST",
      "/memory",
      { fact: "Menteo prefers visits on Wednesdays" },
      OPEN
    );
    expect(answer.status).not.toBe(409);
    expect(answer.body.code).not.toBe("SESSION_ASKS_FIRST");
  }, 60_000);
});

// A session named ONLY in the body (no header) is held through the REAL gate by
// every write door that reads it, whichever gate call the door reaches.
describe("a session named only in the body holds the write", () => {
  // A dependency edge between two records: the generic door's gate.
  const blockedBy = (blockedId: string, blockerId: string) => ({
    fromType: "entity",
    fromId: blockedId,
    toType: "entity",
    toId: blockerId,
    linkType: "blocked_by",
  });
  const edges = async () =>
    Number(
      (
        await q<{ n: string }>(
          `select count(*)::text as n from links where link_type = 'blocked_by'`
        )
      ).rows[0]!.n
    );

  it("a link in the forced session is a proposal, and no edge is written", async () => {
    const before = await edges();
    const answer = await sendBody(
      "POST",
      "/links",
      blockedBy(NOTE, ACME),
      FORCED
    );
    expect(answer.body.status, JSON.stringify(answer.body)).toBe("proposed");
    expect(await edges()).toBe(before);
  }, 120_000);

  it("control: the same link naming an open session is written at once", async () => {
    const before = await edges();
    const answer = await sendBody(
      "POST",
      "/links",
      blockedBy(NOTE, ACME),
      OPEN
    );
    expect(answer.status, JSON.stringify(answer.body)).toBeLessThan(300);
    expect(answer.body.status).not.toBe("proposed");
    expect(await edges()).toBe(before + 1);
  }, 120_000);

  it("a link naming somebody else's session is refused (403), nothing written", async () => {
    const before = await edges();
    const answer = await sendBody(
      "POST",
      "/links",
      blockedBy(MEMBER_NOTE, MEMBER_NOTE2),
      OPEN,
      { userId: MEMBER, agentUserId: MEMBER_AGENT }
    );
    expect(answer.status).toBe(403);
    expect(await edges()).toBe(before);
  }, 60_000);

  const capture = (sessionId: string, who = ME, title = "Visit note") =>
    sendBody(
      "POST",
      "/capture/execute",
      {
        entities: [{ tempId: "n", profileSlug: "note", title }],
      },
      sessionId,
      who
    );
  const notes = async (title: string) =>
    (
      await q(
        `select id from entities where title = $1 and deleted_at is null`,
        [title]
      )
    ).rows.length;

  it("a room member's capture naming the room's session is held, not applied", async () => {
    const answer = await capture(
      FORCED,
      { userId: MEMBER, agentUserId: MEMBER_AGENT },
      "Member visit note"
    );
    expect(answer.status, JSON.stringify(answer.body)).toBeLessThan(300);
    // Filed for the person to review: a proposal, and nothing landed.
    expect(JSON.stringify(answer.body)).toMatch(/proposed|proposalId/);
    expect(await notes("Member visit note")).toBe(0);
  }, 120_000);

  it("control: the same capture naming an open session of the caller applies", async () => {
    const answer = await capture(OPEN, ME, "Open visit note");
    expect(answer.status, JSON.stringify(answer.body)).toBeLessThan(300);
    expect(await notes("Open visit note")).toBe(1);
  }, 120_000);
});

// A parallel sub-agent (the agent service's `dispatch_agent`, parallel mode)
// posts its task into a CHILD channel; its turn runs later, on the queue, and
// the pod looked its session up only by that channel (none). The post's
// verified session now rides to the turn it starts, so the sub-agent's writes
// stay under the parent run's rule.
describe("a task posted into a branch, to be answered later", () => {
  const dispatch = (sessionId?: string) =>
    hubApp().request(`/threads/${BRANCH}/messages`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(sessionId ? { "x-session-id": sessionId } : {}),
      },
      body: JSON.stringify({
        role: "user",
        content: "Find the visit facts",
        // As the agent service sends it: the person the turn acts for.
        userId: HUMAN,
        autoRespond: true,
        metadata: { type: "dispatch_task", agentType: "researcher" },
      }),
    });

  it("starts its turn in the posting request's session (the run's rule)", async () => {
    triggers.length = 0;
    const res = await dispatch(FORCED);
    expect(res.status, await res.clone().text()).toBeLessThan(300);
    expect(triggers).toHaveLength(1);
    expect(triggers[0]).toMatchObject({
      channelId: BRANCH,
      focusSessionId: FORCED,
    });
  }, 60_000);

  it("control: a post naming no session leaves the turn to the channel's own", async () => {
    triggers.length = 0;
    const res = await dispatch();
    expect(res.status, await res.clone().text()).toBeLessThan(300);
    expect(triggers).toHaveLength(1);
    expect(triggers[0]!.focusSessionId).toBeUndefined();
  }, 60_000);
});

// The MCP door names a session in `sessionId`. One the caller cannot name is
// refused, as the Hub header is, so no write runs outside that session's rule.
describe("an MCP call that names a session", () => {
  const resolveAs = async (
    who: { userId: string; agentUserId: string },
    sessionId: string
  ) => {
    const { resolveSessionHandle } =
      await import("../../mcp/handlers/shared.js");
    return resolveSessionHandle(
      "synap_update_entity",
      { sessionId, entityId: NOTE, title: "x" },
      who.userId,
      who.agentUserId
    );
  };

  it("its own, or one whose room it takes part in: that session holds the call", async () => {
    expect((await resolveAs(ME, FORCED))?.session?.sessionId).toBe(FORCED);
    expect(
      (await resolveAs({ userId: MEMBER, agentUserId: MEMBER_AGENT }, FORCED))
        ?.session?.sessionId
    ).toBe(FORCED);
  }, 60_000);

  it("someone else's, outside its room: refused (FORBIDDEN), never no session", async () => {
    await expect(
      resolveAs({ userId: STRANGER, agentUserId: STRANGER_AGENT }, FORCED)
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
  }, 60_000);

  it("not a session id: refused (BAD_REQUEST)", async () => {
    await expect(resolveAs(ME, "not-a-session")).rejects.toMatchObject({
      code: "BAD_REQUEST",
    });
  }, 60_000);
});

// Review item A (second pass on add1d29c): a run that asks first must not
// freeze. Its own row (progress, stage, outputs) is its bookkeeping, not an
// output: it applies, exactly as a trial run's does (`isRunOwnBookkeeping`,
// the one exemption both rules read). Another session's row is a write like
// any other and is held.
describe("a run that asks first keeps its own bookkeeping", () => {
  const progressOf = async (id: string) =>
    (
      await q<{ progress: number | null }>(
        `select progress from focus_sessions where id = $1`,
        [id]
      )
    ).rows[0]!.progress;

  it("its own progress applies", async () => {
    const answer = await send(
      "PATCH",
      `/focus-sessions/${FORCED}`,
      { progress: 40 },
      FORCED
    );
    expect(answer.status, JSON.stringify(answer.body)).toBeLessThan(300);
    expect(answer.body.status).not.toBe("proposed");
    expect(await progressOf(FORCED)).toBe(40);
  }, 120_000);

  it("control: another session's progress, from inside the run, is held", async () => {
    const answer = await send(
      "PATCH",
      `/focus-sessions/${OPEN}`,
      { progress: 60 },
      FORCED
    );
    expect(answer.status, JSON.stringify(answer.body)).toBeLessThan(300);
    expect(answer.body.status).toBe("proposed");
    expect(await progressOf(OPEN)).not.toBe(60);
  }, 120_000);
});

// Review item C (second pass on add1d29c): a post's turn ran in the poster's
// session whenever the post named one, so an open poster started an unheld
// turn in a room whose session asks first. The turn now runs in the stricter
// of the two (`stricterTurnSession`, read where the turn is queued).
describe("the session a room's turn runs in", () => {
  const pick = async (posted?: string, room?: string) => {
    const { stricterTurnSession } =
      await import("../../../utils/trigger-auto-respond.js");
    return stricterTurnSession(posted, room);
  };

  it("an open poster in a room whose session asks first: the room's", async () => {
    expect(await pick(OPEN, FORCED)).toBe(FORCED);
  }, 60_000);

  it("a forced run posting into an open room keeps its own", async () => {
    expect(await pick(FORCED, OPEN)).toBe(FORCED);
  }, 60_000);

  it("control: two open sessions, the poster's; one side missing, the other", async () => {
    const otherOpen = randomUUID();
    await q(
      `insert into focus_sessions (id, user_id, title, status, metadata) values ($1, $2, 'Other', 'active', '{}'::jsonb)`,
      [otherOpen, HUMAN]
    );
    expect(await pick(OPEN, otherOpen)).toBe(OPEN);
    expect(await pick(undefined, FORCED)).toBe(FORCED);
    expect(await pick(OPEN, undefined)).toBe(OPEN);
  }, 60_000);
});

// From the agent-service lane: a parallel branch's turn carries the parent's
// session (so its writes keep the run's rule), so it could end the parent
// run mid-work. Only the run's own turn ends it: a turn whose channel is a
// child channel other than the session's own room is refused.
describe("ending a run from a turn", () => {
  const endRun = (turnChannelId: string) =>
    hubApp(ME, turnChannelId).request(
      `/focus-sessions/${FORCED}/complete-run`,
      {
        method: "POST",
        headers: { "content-type": "application/json", "x-session-id": FORCED },
        body: JSON.stringify({ outcome: "completed" }),
      }
    );

  it("a branch's turn is refused (409), nothing settled", async () => {
    const res = await endRun(BRANCH);
    const body = (await res.json()) as Record<string, unknown>;
    expect(res.status, JSON.stringify(body)).toBe(409);
    expect(body.code).toBe("BRANCH_TURN_CANNOT_END_RUN");
  }, 60_000);

  it("control: the run's own turn (its room) passes the check", async () => {
    const res = await endRun(ROOM);
    const body = (await res.json()) as Record<string, unknown>;
    expect(res.status, JSON.stringify(body)).toBe(200);
    // No live run is seeded: the endpoint went on to look for one.
    expect(body.status).toBe("no-running-run");
  }, 60_000);
});
