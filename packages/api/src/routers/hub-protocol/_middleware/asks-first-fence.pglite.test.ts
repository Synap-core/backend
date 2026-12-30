/**
 * The Hub fails closed in a session that asks first: an AI caller whose
 * request belongs to a session whose writes are proposals
 * (`metadata.governance.forceProposeWrites`) is refused 409
 * `SESSION_ASKS_FIRST`, BEFORE the handler runs, on a write route classed
 * `refused-when-asked-first` or not classed at all (`./write-classes.ts`,
 * `asksFirstFence` in `./session.ts`). A sample of each class goes through
 * the real fence, the REAL session middleware, the REAL Hub routes and the
 * REAL gate and engine, on PGlite with every table:
 *  - gated (`PATCH /entities/:entityId`): proposed, nothing changed;
 *  - bookkeeping (`POST /focus-sessions/:id/used`): applies;
 *  - read (`POST /routing/resolve`): answers;
 *  - refused (`POST /threads/:threadId/messages`): 409, nothing posted;
 *  - unclassified (a route registered with no class): 409, its handler never
 *    ran.
 * Controls: the same refused and unclassified writes from a person in that
 * session, and from the AI in an open session, pass.
 *
 * Stubbed: the key auth (sets the person, the agent, the scopes), the
 * document store, the event log, realtime and the job queue.
 *
 * Negative control (PR body): make the fence skip its check: the two 409
 * cases go red.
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
import { runWithActingAgent, runWithDelegatedTurnAgent } from "@synap/database";
import {
  allSchemaTables,
  pgliteSchemaDdl,
} from "../../../__tests__/pglite-ddl.js";
import { fenceHubWrites, sessionMiddleware } from "./session.js";
import { hubWriteClass } from "./write-classes.js";
import { registerEntitiesRoutes } from "../rest/entities.js";
import { registerThreadsRoutes } from "../rest/threads.js";
import { registerFocusSessionsRoutes } from "../rest/focus-sessions.js";
import { registerRoutingRoutes } from "../rest/routing.js";
import type { HubVariables } from "../rest/_shared.js";

const HUMAN = randomUUID();
const AGENT = randomUUID();
const FORCED = randomUUID();
const OPEN = randomUUID();
const NOTE = randomUUID();
const BRANCH = randomUUID();
const TOOL = randomUUID();
const PROBE = "/fence-probe/unclassified";

const q = <T = Record<string, unknown>>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

/** How often the unclassified probe's handler ran. */
let probeRuns = 0;

/**
 * The Hub with the fence installed before its route slices, as
 * `hub-protocol-rest.ts` installs it: an AI (an agent key, a pod-signed turn)
 * or a person.
 */
function hubApp(ai: boolean) {
  const app = new OpenAPIHono<{ Variables: HubVariables }>();
  app.use("*", async (c, next) => {
    c.set("userId", HUMAN);
    c.set("scopes", ["hub-protocol.read", "hub-protocol.write"]);
    if (!ai) return next();
    c.set("agentUserId", AGENT);
    return runWithDelegatedTurnAgent(
      { operatorUserId: HUMAN, agentUserId: AGENT },
      () => runWithActingAgent(AGENT, () => next())
    );
  });
  app.use("*", sessionMiddleware);
  fenceHubWrites(app);
  registerEntitiesRoutes(app);
  registerThreadsRoutes(app);
  registerFocusSessionsRoutes(app);
  registerRoutingRoutes(app);
  app.post(PROBE, (c) => {
    probeRuns++;
    return c.json({ ran: true });
  });
  return app;
}

const apps = { ai: hubApp(true), person: hubApp(false) };

async function send(
  who: "ai" | "person",
  method: string,
  path: string,
  body: unknown,
  sessionId: string
): Promise<{ status: number; body: Record<string, unknown> }> {
  const res = await apps[who].request(path, {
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

const title = async () =>
  (
    await q<{ title: string }>(`select title from entities where id = $1`, [
      NOTE,
    ])
  ).rows[0]!.title;

const posted = async (content: string) =>
  (
    await q(`select id from messages where channel_id = $1 and content = $2`, [
      BRANCH,
      content,
    ])
  ).rows.length;

const post = (who: "ai" | "person", sessionId: string, content: string) =>
  send(
    who,
    "POST",
    `/threads/${BRANCH}/messages`,
    { role: "user", content, userId: HUMAN },
    sessionId
  );

beforeAll(async () => {
  await h.client!.exec(pgliteSchemaDdl(allSchemaTables()));
  await q(
    `insert into users (id, email, name, user_type, agent_metadata, created_by_user_id)
     values ($1, 'h@x.test', 'Human', 'human', null, null),
            ($2, 'a@x.test', 'Run agent', 'agent', '{}'::jsonb, $1)`,
    [HUMAN, AGENT]
  );
  const NOTE_KIND = randomUUID();
  await q(
    `insert into profiles (id, slug, display_name, profile_kind, scope, entity_scope, workspace_id, is_active, ui_hints, default_values, origin, user_id)
     values ($1, 'note', 'Note', 'kind', 'system', 'pod', null, true, '{}', '{}', 'authored', $2)`,
    [NOTE_KIND, HUMAN]
  );
  await q(
    `insert into entities (id, user_id, type, profile_id, title, workspace_id, properties, created_at)
     values ($1, $2, 'note', $3, 'Note start', null, '{}', now() - interval '1 day')`,
    [NOTE, HUMAN, NOTE_KIND]
  );
  // The person trusts the agent with a record update: only the session can
  // make it wait.
  await q(
    `insert into governance_rules (principal_kind, scope_kind, target_kind, target_pattern, verdict, created_by)
     values ('any', 'pod', 'action', 'entity.update', 'auto', $1)`,
    [`user:${HUMAN}`]
  );
  await q(
    `insert into focus_sessions (id, user_id, title, status, metadata)
     values ($1, $3, 'Asks-first run', 'active', '{"governance":{"forceProposeWrites":true}}'::jsonb),
            ($2, $3, 'Open run', 'active', '{}'::jsonb)`,
    [FORCED, OPEN, HUMAN]
  );
  await q(
    `insert into channels (id, user_id, workspace_id, title, channel_type) values ($1, $2, null, '[researcher] Visit facts', 'thread')`,
    [BRANCH, HUMAN]
  );
}, 180_000);

describe("the samples are the classes they stand for", () => {
  it("each route has the class this suite tests it as", () => {
    expect(hubWriteClass("PATCH", "/entities/:entityId")).toBe("gated");
    expect(hubWriteClass("POST", "/focus-sessions/:id/used")).toBe(
      "bookkeeping"
    );
    expect(hubWriteClass("POST", "/routing/resolve")).toBe("read");
    expect(hubWriteClass("POST", "/threads/:threadId/messages")).toBe(
      "refused-when-asked-first"
    );
    expect(hubWriteClass("POST", PROBE)).toBeNull();
  });
});

describe("an AI in a session that asks first", () => {
  it("gated: the write is a proposal, and nothing changed", async () => {
    const answer = await send(
      "ai",
      "PATCH",
      `/entities/${NOTE}`,
      { title: "Note held" },
      FORCED
    );
    expect(answer.body.status, JSON.stringify(answer.body)).toBe("proposed");
    expect(await title()).toBe("Note start");
  }, 120_000);

  it("bookkeeping: the run's own mark applies", async () => {
    const answer = await send(
      "ai",
      "POST",
      `/focus-sessions/${FORCED}/used`,
      { capabilityKind: "tool", capabilityId: TOOL },
      FORCED
    );
    expect(answer.status, JSON.stringify(answer.body)).toBe(200);
    const { rows } = await q(
      `select id from links where from_type = 'session' and from_id = $1 and to_id = $2 and link_type = 'used'`,
      [FORCED, TOOL]
    );
    expect(rows).toHaveLength(1);
  }, 120_000);

  it("read: a POST that reads answers", async () => {
    const answer = await send(
      "ai",
      "POST",
      "/routing/resolve",
      { lane: "work", userId: HUMAN },
      FORCED
    );
    expect(answer.status, JSON.stringify(answer.body)).toBe(200);
    expect(answer.body.destination).toBeTruthy();
  }, 60_000);

  it("refused-when-asked-first: 409 SESSION_ASKS_FIRST, nothing posted", async () => {
    triggers.length = 0;
    const answer = await post("ai", FORCED, "held post");
    expect(answer.status, JSON.stringify(answer.body)).toBe(409);
    expect(answer.body).toMatchObject({
      code: "SESSION_ASKS_FIRST",
      route: "POST /threads/:threadId/messages",
      class: "refused-when-asked-first",
    });
    expect(await posted("held post")).toBe(0);
    expect(triggers).toHaveLength(0);
  }, 60_000);

  it("unclassified: 409 SESSION_ASKS_FIRST, its handler never ran", async () => {
    const before = probeRuns;
    const answer = await send("ai", "POST", PROBE, {}, FORCED);
    expect(answer.status, JSON.stringify(answer.body)).toBe(409);
    expect(answer.body).toMatchObject({
      code: "SESSION_ASKS_FIRST",
      class: "unclassified",
    });
    expect(probeRuns).toBe(before);
  }, 60_000);
});

describe("controls: who else passes the fence", () => {
  it("a person in the session that asks first: unchanged", async () => {
    const before = probeRuns;
    expect((await send("person", "POST", PROBE, {}, FORCED)).status).toBe(200);
    expect(probeRuns).toBe(before + 1);
    const answer = await post("person", FORCED, "person post");
    expect(answer.status, JSON.stringify(answer.body)).toBeLessThan(300);
    expect(await posted("person post")).toBe(1);
  }, 60_000);

  it("the AI in an open session: unchanged", async () => {
    const before = probeRuns;
    expect((await send("ai", "POST", PROBE, {}, OPEN)).status).toBe(200);
    expect(probeRuns).toBe(before + 1);
    const answer = await post("ai", OPEN, "open post");
    expect(answer.status, JSON.stringify(answer.body)).toBeLessThan(300);
    expect(await posted("open post")).toBe(1);
  }, 60_000);
});
