/**
 * A NUDGE'S FACT IS OWED IN THE TRANSACTION OF THE MESSAGE IT DESCRIBES
 * (durable events E-δ1, the proactive door), on one PGlite with the REAL
 * `routeSignal`, the REAL feed and chat writers, the REAL `oweEvent` /
 * `dispatchOwed`, and the REAL `event_outbox` (migration 0502):
 *
 *  - the feed's message and its `ai.nudge.posted` commit together: a failed
 *    owe rolls the message back (and the fact with it);
 *  - the chat's message, the same;
 *  - feed AND chat deliver: two messages, two facts, one each, never two for
 *    one message;
 *  - a nudge that wrote no message (notification only) owes ONE fact alone,
 *    after the send, and a delivery that wrote a message owes no second one.
 */
import { describe, it, expect, beforeAll, beforeEach, vi } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => {
  process.env.DATABASE_URL ??= "postgresql://test:test@localhost:5432/test";
  const state = {
    client: null as null | {
      exec: (sql: string) => Promise<unknown>;
      query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
    },
    db: null as unknown,
    /** The owe of the nth call onward aborts its transaction (after the owe). */
    abortAfterOwe: false,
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

vi.mock("../../../database/dist/client-pg.js", () => h.clientPgModule());
vi.mock("../../../database/src/client-pg.js", () => h.clientPgModule());
vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const db = await h.init();
  const EventRepository = actual.EventRepository as new (
    sql: unknown
  ) => unknown;
  return {
    ...actual,
    db,
    getDb: async () => db,
    eventRepository: new EventRepository({
      unsafe: async (text: string, params: unknown[]) =>
        (await h.client!.query(text, params)).rows,
    }),
  };
});
vi.mock("@synap/events", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const owe = actual.oweEvent as (tx: unknown, f: unknown) => Promise<unknown>;
  return {
    ...actual,
    // The REAL owe; the test may abort its transaction right after it.
    oweEvent: async (tx: unknown, f: unknown) => {
      const owed = await owe(tx, f);
      if (h.abortAfterOwe) throw new Error("the transaction aborts (test)");
      return owed;
    },
  };
});
vi.mock("./personal-channel.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  ensureProactiveFeedChannel: async (userId: string) => ({
    id: chan("feed", userId),
  }),
  ensureAgentThread: async (userId: string) => ({ id: chan("chat", userId) }),
  getAgentIdBySlug: async () => "orchestrator-agent",
}));
vi.mock("./chat-realtime-broadcast.js", () => ({ emitChatEvent: vi.fn() }));
vi.mock("../notifications/NotificationService.js", () => ({
  NotificationService: {
    create: vi.fn(async () => "5d0a0a0a-0000-4000-8000-000000000001"),
  },
}));

import { runInsideAutomationRun } from "@synap/database";
import { dispatchDueOwedEvents } from "@synap/events";
import { pgliteAllTablesDdl } from "../__tests__/pglite-ddl.js";
import { routeSignal } from "./delivery-router.js";
import { emitChatEvent } from "./chat-realtime-broadcast.js";
import { oweUnwrittenNudge } from "./nudge-fact.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const M0502 = readFileSync(
  resolve(HERE, "../../../database/migrations/0502_event_outbox.sql"),
  "utf8"
);
const TYPE = "ai.nudge.posted";

/** A uuid per (kind, user): the channels the mocked resolvers hand out. */
const chans = new Map<string, string>();
function chan(kind: string, userId: string): string {
  const k = `${kind}:${userId}`;
  if (!chans.has(k)) chans.set(k, randomUUID());
  return chans.get(k)!;
}

const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params).then((r) => r.rows);

/** A user and a workspace whose ai_insight signals go to `surfaces`. */
async function setup(surfaces: string[]) {
  const userId = `user-${randomUUID()}`;
  const workspaceId = randomUUID();
  await q(`insert into workspaces (id, settings) values ($1, $2::jsonb)`, [
    workspaceId,
    JSON.stringify({
      deliveryPreferences: { ai_insight: { surfaces } },
    }),
  ]);
  return { userId, workspaceId };
}

const input = (u: { userId: string; workspaceId: string }) => ({
  domain: "ai_insight" as const,
  content: `nudge ${randomUUID()}`,
  userId: u.userId,
  workspaceId: u.workspaceId,
  proactiveType: "nudge" as const,
  oweNudge: true,
});

/** The messages a user was written (feed and chat channels). */
const messagesOf = (userId: string) =>
  q<{ id: string; channel_id: string }>(
    `select id, channel_id from messages where user_id = $1`,
    [userId]
  );
/** The owed nudge facts of a user. */
const owedOf = (userId: string) =>
  q<{ id: string; subject_id: string }>(
    `select id, substr(subject_key, position(':' in subject_key) + 1) as subject_id
       from event_outbox where type = $1 and user_id = $2`,
    [TYPE, userId]
  );
/** The `proactive.post` facts a user's posts owed. */
const postsOf = (userId: string) =>
  q<{
    subject_id: string;
    workspace_id: string;
    payload: { delivery: string; sessionId: string | null };
  }>(
    `select substr(subject_key, position(':' in subject_key) + 1) as subject_id, workspace_id, payload
       from event_outbox where type = 'proactive.post.completed' and user_id = $1`,
    [userId]
  );
/** The nudge facts logged on `events` for a user. */
const loggedOf = (userId: string) =>
  q<{ id: string; subject_id: string; subject_type: string }>(
    `select id, subject_id, subject_type from events
      where type = $1 and user_id = $2`,
    [TYPE, userId]
  );

beforeAll(async () => {
  await h.init();
  await h.client!.exec(pgliteAllTablesDdl());
  await h.client!.exec(`DROP TABLE IF EXISTS "event_outbox"`);
  await h.client!.exec(M0502);
}, 180_000);

beforeEach(() => {
  h.abortAfterOwe = false;
});

describe("the feed's message and its nudge fact share one transaction", () => {
  it("delivers: one message, one fact about THAT message, logged once", async () => {
    const u = await setup(["feed"]);
    const route = await routeSignal(input(u));
    expect(route.delivered).toBe(true);
    const feed = route.results.find((r) => r.surface === "feed")!;
    expect(feed.factOwed).toBe(true);

    const msgs = await messagesOf(u.userId);
    expect(msgs).toHaveLength(1);
    const owed = await owedOf(u.userId);
    expect(owed).toHaveLength(1);
    expect(owed[0]!.subject_id).toBe(msgs[0]!.id);
    // Delivered inline, once, on a sweep too.
    await dispatchDueOwedEvents();
    const logged = await loggedOf(u.userId);
    expect(logged).toHaveLength(1);
    expect(logged[0]!.subject_type).toBe("message");
    expect(logged[0]!.subject_id).toBe(msgs[0]!.id);
    // A message that owed its own fact owes no second one after the route.
    expect(await oweUnwrittenNudge(route, { ...u, content: "x" })).toBe(false);
    expect(await owedOf(u.userId)).toHaveLength(1);
  });

  it("a failed owe rolls the message back: no message, no fact", async () => {
    const u = await setup(["feed"]);
    h.abortAfterOwe = true;
    const route = await routeSignal(input(u));
    expect(route.delivered).toBe(false);
    expect(await messagesOf(u.userId), "the message rolled back").toHaveLength(
      0
    );
    expect(await owedOf(u.userId), "the fact rolled back").toHaveLength(0);
  });
});

describe("a feed post owes proactive.post, so a rule on it runs", () => {
  // Negative control: append the row by hand after the commit, and the abort
  // case finds a post nobody kept, the first case no owed fact.
  it("in full, with the message, in its space, naming the session it came from", async () => {
    const u = await setup(["feed"]);
    const sessionId = randomUUID();
    await routeSignal({ ...input(u), sessionId });
    const [msg] = await messagesOf(u.userId);
    const posts = await postsOf(u.userId);
    expect(posts).toHaveLength(1);
    expect(posts[0]).toMatchObject({
      subject_id: msg!.id,
      workspace_id: u.workspaceId,
      // The matcher reads the run's chain off this session, so a rule on
      // `proactive.post` never answers its own run's post.
      payload: { delivery: "full", sessionId },
    });
  });

  it("a message that rolls back owes none", async () => {
    const u = await setup(["feed"]);
    h.abortAfterOwe = true;
    await routeSignal(input(u));
    expect(await postsOf(u.userId)).toEqual([]);
  });

  it("a post an automation's own run makes owes none: it would start the rule again", async () => {
    const u = await setup(["feed"]);
    await runInsideAutomationRun(() => routeSignal(input(u)));
    expect(await messagesOf(u.userId)).toHaveLength(1);
    expect(await postsOf(u.userId)).toEqual([]);
  });
});

describe("the chat's message and its nudge fact share one transaction", () => {
  it("delivers: one message in the chat thread, one fact about it", async () => {
    const u = await setup(["chat"]);
    const route = await routeSignal(input(u));
    expect(route.delivered).toBe(true);
    const msgs = await messagesOf(u.userId);
    expect(msgs).toHaveLength(1);
    expect(msgs[0]!.channel_id).toBe(chan("chat", u.userId));
    const owed = await owedOf(u.userId);
    expect(owed).toHaveLength(1);
    expect(owed[0]!.subject_id).toBe(msgs[0]!.id);
  });

  it("a failed owe rolls the message back: no message, no fact", async () => {
    const u = await setup(["chat"]);
    h.abortAfterOwe = true;
    const route = await routeSignal(input(u));
    expect(route.delivered).toBe(false);
    expect(await messagesOf(u.userId)).toHaveLength(0);
    expect(await owedOf(u.userId)).toHaveLength(0);
  });
});

describe("feed and chat both deliver: a fact per message, never two for one", () => {
  it("two messages, two facts, each about its own message", async () => {
    const u = await setup(["feed", "chat"]);
    const route = await routeSignal(input(u));
    expect(route.results.filter((r) => r.factOwed)).toHaveLength(2);
    const msgs = await messagesOf(u.userId);
    expect(msgs).toHaveLength(2);
    const owed = await owedOf(u.userId);
    expect(owed.map((o) => o.subject_id).sort()).toEqual(
      msgs.map((m) => m.id).sort()
    );
    expect(await oweUnwrittenNudge(route, { ...u, content: "x" })).toBe(false);
    expect(await owedOf(u.userId)).toHaveLength(2);
  });
});

describe("a nudge that wrote no message owes ONE fact alone, after the send", () => {
  it("notification only: no message, one standalone fact", async () => {
    const u = await setup(["notification"]);
    const i = input(u);
    const route = await routeSignal(i);
    expect(route.delivered).toBe(true);
    expect(await messagesOf(u.userId)).toHaveLength(0);
    expect(await owedOf(u.userId), "nothing owed by the surface").toHaveLength(
      0
    );

    expect(await oweUnwrittenNudge(route, i)).toBe(true);
    const owed = await owedOf(u.userId);
    expect(owed).toHaveLength(1);
    expect(owed[0]!.subject_id).toBe("5d0a0a0a-0000-4000-8000-000000000001");
    await dispatchDueOwedEvents();
    const logged = await loggedOf(u.userId);
    expect(logged).toHaveLength(1);
    // About the notification itself, with no channel: no message exists.
    expect(logged[0]!.subject_type).toBe("notification");
    const [row] = await q<{ data: Record<string, unknown> }>(
      `select data from events where type = $1 and user_id = $2`,
      [TYPE, u.userId]
    );
    expect(row!.data.channelId).toBeUndefined();
  });

  it("nothing delivered: nothing owed", async () => {
    const u = await setup(["suppress"]);
    const i = input(u);
    const route = await routeSignal(i);
    expect(route.delivered).toBe(false);
    expect(await oweUnwrittenNudge(route, i)).toBe(false);
    expect(await owedOf(u.userId)).toHaveLength(0);
  });
});

describe("a step that throws AFTER the commit never un-posts the nudge", () => {
  for (const surface of ["feed", "chat"] as const) {
    it(`${surface}: the realtime push throws: still posted, one fact, no second`, async () => {
      const u = await setup([surface]);
      const i = input(u);
      vi.mocked(emitChatEvent).mockImplementationOnce(() => {
        throw new Error("socket down (test)");
      });
      const route = await routeSignal(i);
      expect(route.delivered, "the committed message is posted").toBe(true);
      expect(route.results[0]!.factOwed).toBe(true);
      expect(await messagesOf(u.userId)).toHaveLength(1);
      expect(await owedOf(u.userId)).toHaveLength(1);
      // The caller owes no second one.
      expect(await oweUnwrittenNudge(route, i)).toBe(false);
      expect(await owedOf(u.userId)).toHaveLength(1);
    });
  }
});
