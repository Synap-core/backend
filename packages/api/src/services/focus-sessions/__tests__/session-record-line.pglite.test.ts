/**
 * What a session creates is said in its room, once: through the REAL ledger
 * door (`recordSessionArtifact`), the REAL update door (`updateFocusSession`,
 * a link recorded on an output) and the REAL post door, on PGlite.
 *
 * Stubbed: the `update-session-expected-status` harness (the session's own
 * permission ladder, side effects with their own suites) and who hears about a
 * post.
 */
import { describe, it, expect, vi, beforeAll } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => {
  process.env.DATABASE_URL ??= "postgresql://test:test@localhost:5432/test";
  const state = {
    client: null as null | {
      exec: (sql: string) => Promise<unknown>;
      query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
    },
    db: null as unknown,
    async init(): Promise<unknown> {
      if (!state.db) {
        const { PGlite } = await import("@electric-sql/pglite");
        const { drizzle } = await import("drizzle-orm/pglite");
        const schema = await import("@synap/database/schema");
        const client = new PGlite();
        state.client = client as unknown as typeof state.client;
        const db = drizzle(client, { schema });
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
  await h.init();
  const sql = Object.assign(
    () => {
      throw new Error("tagged sql is not available in this suite");
    },
    {
      unsafe: async (text: string, params: unknown[] = []) =>
        (await h.client!.query(text, params)).rows,
    }
  );
  const EventRepository = actual.EventRepository as new (s: unknown) => {
    append: (e: unknown) => Promise<unknown>;
  };
  return {
    ...actual,
    db: await h.init(),
    getDb: async () => h.init(),
    eventRepository: new EventRepository(sql),
    sql,
    registerIdentitySignals: async () => undefined,
  };
});
// The service lookup only: the judge client and its transport stay real.
vi.mock("@synap/intelligence-client", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  resolveIntelligenceService: async () => ({
    endpoint: "http://is.test",
    serviceApiKey: "k",
    agentUserId: null,
  }),
}));
vi.mock("../../agent-identity-service.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getAgentFocusProjectId: async () => null,
}));
vi.mock("@synap/jobs", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  broadcastNotification: vi.fn(async () => undefined),
}));
vi.mock("@synap/events", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  dispatchLifecycleTransition: vi.fn(async () => undefined),
  getBoss: () => ({ send: async () => null }),
}));
vi.mock("../../../utils/permission-check.js", async (importOriginal) => {
  const actual = await importOriginal<{
    checkPermissionOrPropose: (o: { subjectType?: string }) => unknown;
  }>();
  return {
    ...actual,
    checkPermissionOrPropose: async (o: { subjectType?: string }) =>
      o.subjectType === "focus_session"
        ? { granted: true }
        : actual.checkPermissionOrPropose(o),
  };
});
vi.mock("../../../lib/event-helpers.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  logRequested: async () => undefined,
}));
vi.mock("../../proposals/expire-lapsed-proposals.js", () => ({
  expireSessionEphemerals: async () => 0,
}));
vi.mock("../../../utils/ai-feedback-events.js", () => ({
  emitAiDecision: vi.fn(async () => undefined),
}));
vi.mock("../ensure-session-channel.js", () => ({
  ensureSessionChannel: vi.fn(async () => null),
}));
vi.mock("../../../utils/domain-event-bridge.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  emitHubRealtimeEvent: vi.fn(),
}));
vi.mock("../block-guidelines.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  guidanceForBlockedSlots: vi.fn(async () => undefined),
}));
vi.mock("../../../utils/split-brain-service.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  isPodReadOnly: vi.fn(async () => false),
}));
vi.mock("../../messaging/notify-room-post.js", () => ({
  notifyRoomPost: async () => undefined,
}));

import { pgliteAllTablesDdl } from "../../../__tests__/pglite-ddl.js";
import { recordSessionArtifact } from "../record-session-artifact.js";
import { updateFocusSession } from "../update-session.js";

const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params).then((r) => r.rows);

const USER = randomUUID();
const AGENT = randomUUID();

async function session(
  withRoom = true,
  expectedOutputs: unknown[] = []
): Promise<string> {
  const id = randomUUID();
  const channelId = withRoom ? randomUUID() : null;
  if (channelId) {
    await q(
      `insert into channels (id, user_id, channel_type, scope, status, title)
       values ($1, $2, 'group', 'pod', 'active', 'room')`,
      [channelId, USER]
    );
  }
  await q(
    `insert into focus_sessions
       (id, user_id, title, goal, status, expected_outputs, criteria, metadata, agent_ids, channel_id, started_at, created_at, updated_at)
     values ($1, $2, 's', 'g', 'active', $4::jsonb, '[]'::jsonb, '{}'::jsonb, '{}', $3, now(), now(), now())`,
    [id, USER, channelId, JSON.stringify(expectedOutputs)]
  );
  return id;
}

/** `age` puts the object before the session (something it did not make). */
async function entity(title: string, age = "0 seconds"): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into entities (id, user_id, type, title, created_at)
     values ($1, $2, 'task', $3, now() - $4::interval)`,
    [id, USER, title, age]
  );
  return id;
}

const record = (sessionId: string | null, kind: string, refId: string) =>
  recordSessionArtifact({
    sessionId,
    workspaceId: null,
    userId: USER,
    kind: kind as "entity",
    refId,
    title: "from the caller",
    agentUserId: AGENT,
  });

type Line = {
  role: string;
  content: string;
  metadata: { roomPost?: { kind: string; record?: unknown } };
};
const lines = (sessionId: string) =>
  q<Line>(
    `select m.role, m.content, m.metadata from messages m
       join focus_sessions s on s.channel_id = m.channel_id
      where s.id = $1 order by m.content`,
    [sessionId]
  );
const allLines = async () =>
  (await q<{ n: number }>(`select count(*)::int as n from messages`))[0]!.n;

beforeAll(async () => {
  await h.init();
  await h.client!.exec(pgliteAllTablesDdl());
  await q(
    `insert into users (id, name, email, user_type) values ($1, 'Founder', 'f@x', 'human')`,
    [USER]
  );
  await q(
    `insert into users (id, name, email, user_type, agent_type, agent_metadata, created_by_user_id)
     values ($1, 'Agent', 'a@x', 'agent', 'claude-code', '{}'::jsonb, $2)`,
    [AGENT, USER]
  );
}, 120_000);

describe("what a session creates is one line in its room", () => {
  it("an entity: one line, stamped with the record", async () => {
    const s = await session();
    const id = await entity("Ship it");
    await record(s, "entity", id);
    const [line, ...rest] = await lines(s);
    expect(rest).toEqual([]);
    expect(line).toMatchObject({
      role: "system",
      content: "Created task Ship it",
    });
    expect(line!.metadata.roomPost).toEqual({
      kind: "update",
      record: {
        action: "created",
        object: { kind: "entity", id, title: "Ship it" },
        // The profile, so a surface can draw it as one.
        objectKind: "task",
      },
    });
  });

  // One record per thing (founder, 28 Dec 2026): the decision's own card in
  // the room says it; no "Created decision" line beside it.
  async function decision(
    props: Record<string, unknown>,
    byAgent = true
  ): Promise<string> {
    const id = randomUUID();
    await q(
      `insert into entities (id, user_id, type, title, properties, created_by_kind, agent_user_id, created_at)
       values ($1, $2, 'decision', 'Pricing model', $3::jsonb, $4, $5, now())`,
      [
        id,
        USER,
        JSON.stringify(props),
        byAgent ? "ai_agent" : "human",
        byAgent ? AGENT : null,
      ]
    );
    return id;
  }

  it("an agent's proposed decision asked here: no record line (its card says it)", async () => {
    const s = await session();
    await record(s, "entity", await decision({ decisionStatus: "proposed" }));
    await record(
      s,
      "entity",
      await decision({ decisionStatus: "proposed", sourceSessionId: s })
    );
    expect(await lines(s)).toEqual([]);
  });

  it("CONTROL: a person's decision, a decided one, or one asked in another session keeps its line, with its kind", async () => {
    const s = await session();
    await record(
      s,
      "entity",
      await decision({ decisionStatus: "proposed" }, false)
    );
    await record(s, "entity", await decision({ decisionStatus: "accepted" }));
    await record(
      s,
      "entity",
      await decision({
        decisionStatus: "proposed",
        sourceSessionId: randomUUID(),
      })
    );
    const all = await lines(s);
    expect(all).toHaveLength(3);
    for (const line of all) {
      expect(line.content).toBe("Created decision Pricing model");
      expect(line.metadata.roomPost!.record).toMatchObject({
        objectKind: "decision",
      });
    }
  });

  // Session 1109d06b (31 Dec 2026): each Yes to "Keep the run going" got a
  // "Created decision Continue at Choose the body?" line beside the card that
  // already said "Decided: Keep the run going → Yes".
  it("a decision filed from the person's answer to this session's ask: no record line (the answered card says it)", async () => {
    const answeredAt = "2026-12-31T15:09:32.000Z";
    const slot = {
      label: "Keep the run going",
      kind: "decision",
      status: "done",
      ask: { mode: "confirm", prompt: "Continue at Choose the body?" },
      answer: {
        value: { type: "confirm", confirmed: true },
        answeredAt,
        answeredBy: USER,
      },
    };
    const s = await session(true, [slot]);
    await record(
      s,
      "entity",
      await decision(
        {
          decisionStatus: "accepted",
          sourceSessionId: s,
          decidedAt: answeredAt,
        },
        false
      )
    );
    expect(await lines(s)).toEqual([]);
  });

  it("CONTROL: a decided decision of another session, or of no answer here, keeps its line", async () => {
    const answeredAt = "2026-12-31T15:09:32.000Z";
    const s = await session(true, [
      { label: "Keep the run going", answer: { answeredAt } },
    ]);
    // Filed from an answer in ANOTHER session.
    await record(
      s,
      "entity",
      await decision(
        {
          decisionStatus: "accepted",
          sourceSessionId: randomUUID(),
          decidedAt: answeredAt,
        },
        false
      )
    );
    // Homed here, but no answer of this session filed it.
    await record(
      s,
      "entity",
      await decision(
        {
          decisionStatus: "accepted",
          sourceSessionId: s,
          decidedAt: "2026-12-30T09:00:00.000Z",
        },
        false
      )
    );
    expect(await lines(s)).toHaveLength(2);
  });

  it("the same object recorded again writes none", async () => {
    const s = await session();
    const id = await entity("Once");
    await record(s, "entity", id);
    await record(s, "entity", id);
    expect(await lines(s)).toHaveLength(1);
  });

  it("an object older than the session (an update, an attach) writes none", async () => {
    const s = await session();
    await record(s, "entity", await entity("Old", "1 day"));
    await record(s, "entity", await entity("New"));
    expect((await lines(s)).map((l) => l.content)).toEqual([
      "Created task New",
    ]);
  });

  it("a document is named by its own title", async () => {
    const s = await session();
    const id = randomUUID();
    await q(
      `insert into documents (id, user_id, title, type, created_at) values ($1, $2, 'Plan', 'markdown', now())`,
      [id, USER]
    );
    await record(s, "document", id);
    expect((await lines(s)).map((l) => l.content)).toEqual([
      "Created document Plan",
    ]);
  });

  it("no session, or a session with no room, writes none", async () => {
    const before = await allLines();
    await record(null, "entity", await entity("Loose"));
    await record(await session(false), "entity", await entity("Roomless"));
    expect(await allLines()).toBe(before);
  });
});

describe("a link recorded on an output", () => {
  const link = (sessionId: string) =>
    updateFocusSession({
      sessionId,
      userId: USER,
      agentUserId: AGENT,
      expectedOutputs: [
        {
          key: "pr-app-12",
          kind: "pull_request",
          label: "PR",
          ref: { url: "https://github.com/Acme/app/pull/12" },
        },
      ],
    } as Parameters<typeof updateFocusSession>[0]);

  it("writes one line, and a second write of it none", async () => {
    const s = await session();
    await link(s);
    await link(s);
    const [line, ...rest] = await lines(s);
    expect(rest).toEqual([]);
    expect(line!.content).toBe("Added link github.com/Acme/app/pull/12");
    expect(line!.metadata.roomPost!.record).toEqual({
      action: "created",
      object: {
        kind: "link",
        id: "https://github.com/Acme/app/pull/12",
        title: "github.com/Acme/app/pull/12",
        url: "https://github.com/Acme/app/pull/12",
      },
    });
  });
});
