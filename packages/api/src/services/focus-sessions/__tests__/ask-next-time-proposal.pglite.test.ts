/**
 * `ask.nextTime.proposalId` opens a proposal from the card ("Automate this next
 * time"); the pod keeps it only for a PENDING proposal the SAME author filed on
 * the SAME session, and says so when it drops one. The REAL `updateFocusSession`
 * on PGlite (the harness of `update-session-silent-drop.pglite`).
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => {
  process.env.DATABASE_URL ??= "postgresql://test:test@localhost:5432/test";
  const state = {
    client: null as null | {
      exec: (sql: string) => Promise<unknown>;
      query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
    },
    db: null as unknown,
    /** The agent turns the answer doors started (`triggerAutoRespond`). */
    wakes: [] as Array<Record<string, unknown>>,
    /** Run once between a door's read of the open asks and its write. */
    beforeWrite: null as null | (() => Promise<void>),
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
  emitSideEffects: vi.fn(async () => undefined),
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
  logEvent: async () => undefined,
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
vi.mock("../../messaging/post-message.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  postChannelMessage: async () => ({ messageId: "m-1", ackState: "acked" }),
}));

vi.mock("../../../utils/trigger-auto-respond.js", () => ({
  triggerAutoRespond: async (p: Record<string, unknown>) => {
    h.wakes.push(p);
    return true;
  },
}));
vi.mock("../file-ask-context.js", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../file-ask-context.js")>();
  return {
    ...actual,
    readFileAskContext: async (
      ...a: Parameters<typeof actual.readFileAskContext>
    ) => {
      const context = await actual.readFileAskContext(...a);
      const run = h.beforeWrite;
      h.beforeWrite = null;
      await run?.();
      return context;
    },
  };
});
// Whose connection it is has its own suite (`provide-answer.pglite`).
vi.mock("../provide-ref.js", () => ({
  checkProvideRef: async () => ({ ok: true, refName: null }),
}));

import { pgliteAllTablesDdl } from "../../../__tests__/pglite-ddl.js";
import { updateFocusSession } from "../update-session.js";
import { fileAsk } from "../file-ask.js";
import { createFocusSession } from "../create-session.js";

const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

const USER = randomUUID();
const AGENT = randomUUID();
const OTHER_AGENT = randomUUID();

async function session(): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into focus_sessions
       (id, user_id, title, goal, status, origin, channel_id, expected_outputs, criteria, metadata, agent_ids, started_at, created_at, updated_at)
     values ($1, $2, 'Q', 'Ask', 'active', 'agent', $3, '[]'::jsonb, '[]'::jsonb, '{}'::jsonb, '{}', now(), now(), now())`,
    [id, USER, randomUUID()]
  );
  return id;
}

async function proposal(over: {
  sessionId: string | null;
  agent?: string;
  status?: string;
}): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into proposals (id, target_type, target_id, proposal_type, data, status, created_by, agent_user_id, session_id)
     values ($1, 'automation', $2, 'create', '{}'::jsonb, $3, $4, $4, $5)`,
    [
      id,
      randomUUID(),
      over.status ?? "pending",
      over.agent ?? AGENT,
      over.sessionId,
    ]
  );
  return id;
}

async function ask(sessionId: string, proposalId: string) {
  const res = (await updateFocusSession({
    sessionId,
    userId: USER,
    agentUserId: AGENT,
    expectedOutputs: [
      {
        key: "rotate",
        kind: "access",
        label: "Rotate the token",
        owner: "human",
        blockedReason: "physical",
        why: "Only the person holds the token",
        unblocks: "The import",
        ask: {
          mode: "act",
          steps: ["Rotate it"],
          nextTime: { line: "A rule that rotates it nightly", proposalId },
        },
      },
    ],
  } as never)) as { status: string; warnings?: string[] };
  const { rows } = await q<{ expected_outputs: Array<Record<string, any>> }>(
    `select expected_outputs from focus_sessions where id = $1`,
    [sessionId]
  );
  const nextTime = rows[0]!.expected_outputs.find((o) => o.key === "rotate")
    ?.ask?.nextTime;
  return { res, nextTime };
}

const droppedWarnings = (w?: string[]) =>
  (w ?? []).filter((x) => x.includes("ask.nextTime.proposalId was dropped"));

beforeAll(async () => {
  await h.init();
  await h.client!.exec(pgliteAllTablesDdl());
  await q(
    `insert into users (id, name, email, user_type) values ($1, 'P', 'u@x', 'human')`,
    [USER]
  );
  for (const [id, email] of [
    [AGENT, "a@x"],
    [OTHER_AGENT, "b@x"],
  ] as const) {
    await q(
      `insert into users (id, name, email, user_type, agent_type, agent_metadata, created_by_user_id)
       values ($1, 'Agent', $3, 'agent', 'claude-code', '{}'::jsonb, $2)`,
      [id, USER, email]
    );
  }
}, 120_000);

beforeEach(async () => {
  await q(`delete from focus_sessions`);
  await q(`delete from proposals`);
  await q(`delete from lifecycle_transition_outbox`);
});

describe("ask.nextTime.proposalId is kept only for this author's pending proposal on this session", () => {
  it("keeps a pending proposal this agent filed on this session, with no warning", async () => {
    const id = await session();
    const pid = await proposal({ sessionId: id });
    const { res, nextTime } = await ask(id, pid);
    expect(res.status).toBe("updated");
    expect(nextTime).toEqual({
      line: "A rule that rotates it nightly",
      proposalId: pid,
    });
    expect(droppedWarnings(res.warnings)).toEqual([]);
  });

  it.each([
    ["an unknown id", async () => randomUUID()],
    [
      "another session's proposal",
      async () => proposal({ sessionId: randomUUID() }),
    ],
    ["a proposal on no session", async () => proposal({ sessionId: null })],
  ])("drops %s, keeps the line, names what it dropped", async (_n, make) => {
    const id = await session();
    const pid = await make();
    const { res, nextTime } = await ask(id, pid);
    expect(res.status).toBe("updated");
    expect(nextTime).toEqual({ line: "A rule that rotates it nightly" });
    const warned = droppedWarnings(res.warnings);
    expect(warned).toHaveLength(1);
    expect(warned[0]).toContain(`"Rotate the token"`);
    expect(warned[0]).toContain(pid);
  });

  it.each(["approved", "rejected", "withdrawn"])(
    "drops a %s (decided) proposal",
    async (status) => {
      const id = await session();
      const pid = await proposal({ sessionId: id, status });
      const { res, nextTime } = await ask(id, pid);
      expect(nextTime).toEqual({ line: "A rule that rotates it nightly" });
      expect(droppedWarnings(res.warnings)).toHaveLength(1);
    }
  );

  it("drops a proposal another agent filed on this same session", async () => {
    const id = await session();
    const pid = await proposal({ sessionId: id, agent: OTHER_AGENT });
    const { res, nextTime } = await ask(id, pid);
    expect(nextTime).toEqual({ line: "A rule that rotates it nightly" });
    expect(droppedWarnings(res.warnings)).toHaveLength(1);
  });
});

/**
 * The OTHER doors that stamp an `ask`: the block door (tRPC `blockOutput`,
 * Hub REST `/outputs/block`: both call `fileAsk` -> `blockExpectedOutput`) and
 * the session start. Each runs the SAME vet; a foreign id never reaches a card.
 */
describe("the block door and the session start vet ask.nextTime.proposalId too", () => {
  const nextTimeAsk = (proposalId: string) => ({
    mode: "act" as const,
    steps: ["Rotate it"],
    nextTime: { line: "A rule that rotates it nightly", proposalId },
  });

  async function declared(): Promise<string> {
    const id = await session();
    await q(
      `update focus_sessions set expected_outputs = $2::jsonb where id = $1`,
      [
        id,
        JSON.stringify([
          { key: "rotate", kind: "access", label: "Rotate the token" },
        ]),
      ]
    );
    return id;
  }

  async function block(sessionId: string, proposalId: string) {
    const res = (await fileAsk({
      sessionId,
      userId: USER,
      agentUserId: AGENT,
      expectedLabel: "Rotate the token",
      blockedReason: "physical",
      why: "Only the person holds the token",
      unblocks: "The import",
      ask: nextTimeAsk(proposalId),
    } as never)) as { status: string; warnings?: string[] };
    const { rows } = await q<{ expected_outputs: Array<Record<string, any>> }>(
      `select expected_outputs from focus_sessions where id = $1`,
      [sessionId]
    );
    return {
      res,
      nextTime: rows[0]!.expected_outputs.find((o) => o.key === "rotate")?.ask
        ?.nextTime,
    };
  }

  it("block door: keeps this author's pending proposal on this session", async () => {
    const id = await declared();
    const pid = await proposal({ sessionId: id });
    const { res, nextTime } = await block(id, pid);
    expect(res.status).toBe("blocked");
    expect(nextTime?.proposalId).toBe(pid);
    expect(droppedWarnings(res.warnings)).toEqual([]);
  });

  it.each([
    [
      "another session's proposal",
      async () => proposal({ sessionId: randomUUID() }),
    ],
    ["an unknown id", async () => randomUUID()],
  ])("block door: drops %s, keeps the line, says so", async (_n, make) => {
    const id = await declared();
    const pid = await make();
    const { res, nextTime } = await block(id, pid);
    expect(res.status).toBe("blocked");
    expect(nextTime).toEqual({ line: "A rule that rotates it nightly" });
    expect(droppedWarnings(res.warnings)).toHaveLength(1);
  });

  it("block door: a proposal already approved is said to be decided, not foreign", async () => {
    const id = await declared();
    const pid = await proposal({ sessionId: id, status: "approved" });
    const { res, nextTime } = await block(id, pid);
    expect(nextTime).toEqual({ line: "A rule that rotates it nightly" });
    const warned = droppedWarnings(res.warnings);
    expect(warned).toHaveLength(1);
    expect(warned[0]).toContain("already approved");
    expect(warned[0]).not.toContain("not a pending proposal you filed");
  });

  it("session start: a foreign proposalId on a declared slot is dropped and said back", async () => {
    const foreign = await proposal({ sessionId: randomUUID() });
    const res = (await createFocusSession({
      userId: USER,
      agentUserId: AGENT,
      goal: `Rotate ${randomUUID()}`,
      forceCreate: true,
      matchTemplate: false,
      expectedOutputs: [
        {
          key: "rotate",
          kind: "access",
          label: "Rotate the token",
          owner: "human",
          blockedReason: "physical",
          why: "Only the person holds the token",
          unblocks: "The import",
          ask: nextTimeAsk(foreign),
        },
      ],
    } as never)) as unknown as {
      session?: { id: string };
      id?: string;
      warnings?: string[];
    };
    const sid = (res.session?.id ?? res.id)!;
    const { rows } = await q<{ expected_outputs: Array<Record<string, any>> }>(
      `select expected_outputs from focus_sessions where id = $1`,
      [sid]
    );
    const slot = rows[0]!.expected_outputs.find((o) => o.key === "rotate");
    expect(slot?.ask?.nextTime).toEqual({
      line: "A rule that rotates it nightly",
    });
    expect(droppedWarnings(res.warnings)).toHaveLength(1);
  });
});
