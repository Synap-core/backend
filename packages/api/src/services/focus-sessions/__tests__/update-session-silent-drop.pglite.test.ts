/**
 * A new outcome is never folded into a WITHDRAWN slot (finding 45163b76). The REAL `updateFocusSession` and the
 * REAL `resolveOutcomesUpdate` (the MCP `outcomes` upsert) on PGlite.
 *
 * Stubbed, and why: the harness of `merged-asks.pglite` (membrane granted,
 * agent turn captured, side effects off).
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
import type { ExpectedOutput } from "@synap/playbooks";
import {
  declinedReaskLabels,
  mergeExpectedOutputs,
  updateFocusSession,
} from "../update-session.js";
import { resolveOutcomesUpdate } from "../outcome-declarations.js";
import { selectSlotToAnswer } from "../answer-slot.js";
import { askFingerprint } from "@synap-core/types/ask";

const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

const USER = randomUUID();
const AGENT = randomUUID();
const SUBJECT = "dogfood:merge-test";

async function session(outputs: unknown[] = []): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into focus_sessions
       (id, user_id, title, goal, status, origin, channel_id, expected_outputs, criteria, metadata, agent_ids, started_at, created_at, updated_at)
     values ($1, $2, 'Q', 'Ask', 'active', 'agent', $3, $4::jsonb, '[]'::jsonb, '{}'::jsonb, '{}', now(), now(), now())`,
    [id, USER, randomUUID(), JSON.stringify(outputs)]
  );
  return id;
}
const stored = async (id: string): Promise<ExpectedOutput[]> =>
  (
    await q<{ expected_outputs: ExpectedOutput[] }>(
      `select expected_outputs from focus_sessions where id = $1`,
      [id]
    )
  ).rows[0]!.expected_outputs;
const slot = async (id: string, key: string) =>
  (await stored(id)).find((o) => o.key === key);

const outcome = (key: string, over: Record<string, unknown> = {}) => ({
  key,
  kind: "access",
  label: `Rotate ${key}`,
  owner: "human",
  blockedReason: "physical",
  why: "Only the person holds the token",
  unblocks: "The import",
  subjectKey: SUBJECT,
  ask: { mode: "act", steps: ["Rotate it"] },
  ...over,
});

/** The MCP `outcomes` shape: upserted onto the stored list, then the list written. */
async function sendOutcomes(
  sessionId: string,
  outcomes: Array<Record<string, unknown>>,
  extra: Record<string, unknown> = {}
) {
  const lists = await resolveOutcomesUpdate({
    sessionId,
    userId: USER,
    outcomes: outcomes as never,
  });
  const res = await updateFocusSession({
    sessionId,
    userId: USER,
    agentUserId: AGENT,
    expectedOutputs: lists!.expectedOutputs,
    ...extra,
  } as never);
  return res as { status: string; warnings?: string[] };
}

beforeAll(async () => {
  await h.init();
  await h.client!.exec(pgliteAllTablesDdl());
  await q(
    `insert into users (id, name, email, user_type) values ($1, 'P', 'u@x', 'human')`,
    [USER]
  );
  await q(
    `insert into users (id, name, email, user_type, agent_type, agent_metadata, created_by_user_id)
     values ($1, 'Agent', 'a@x', 'agent', 'claude-code', '{}'::jsonb, $2)`,
    [AGENT, USER]
  );
}, 120_000);

beforeEach(async () => {
  await q(`delete from focus_sessions`);
  await q(`delete from lifecycle_transition_outbox`);
});

describe("a new outcome never folds into a withdrawn slot", () => {
  it("retireOutput + a new outcome of other words in one call: the new one lands", async () => {
    const id = await session();
    await sendOutcomes(id, [outcome("a")]);
    const res = await sendOutcomes(id, [outcome("a2")], { retireOutput: "a" });
    expect((await slot(id, "a"))?.retiredAt).toBeTruthy();
    expect((await slot(id, "a2"))?.retiredAt).toBeUndefined();
    expect(
      (res.warnings ?? []).filter(
        (w) => !w.includes("short of a full question")
      )
    ).toEqual([]);
  });

  it("a new key under the SAME label as a withdrawn slot, in a later call: a live slot of its own", async () => {
    const id = await session();
    await sendOutcomes(id, [outcome("a")]);
    await sendOutcomes(id, [outcome("x")], { retireOutput: "a" });
    await sendOutcomes(id, [outcome("a2", { label: "Rotate a" })]);
    const filed = await slot(id, "a2");
    expect(filed).toBeDefined();
    expect(filed?.retiredAt).toBeUndefined();
    // The withdrawn record is untouched, beside it.
    expect((await slot(id, "a"))?.retiredAt).toBeTruthy();
  });

  it("an outcome under another key and the label of a LIVE slot updates that slot (no second card)", async () => {
    const id = await session();
    await sendOutcomes(id, [outcome("a")]);
    await sendOutcomes(id, [outcome("x")], { retireOutput: "a" });
    await sendOutcomes(id, [outcome("a2", { label: "Rotate a" })]);
    const before = (await stored(id)).length;
    await sendOutcomes(id, [
      outcome("a3", { label: "Rotate a", why: "Changed my mind" }),
    ]);
    expect((await stored(id)).length).toBe(before);
    expect((await slot(id, "a2"))?.why).toBe("Changed my mind");
    expect(await slot(id, "a3")).toBeUndefined();
  });

  it("keepUnlisted (an agent key\u2019s list): a new key over a withdrawn label is appended, the record kept", async () => {
    const id = await session();
    await sendOutcomes(id, [outcome("a")]);
    await sendOutcomes(id, [outcome("x")], { retireOutput: "a" });
    const current = await stored(id);
    const merged = mergeExpectedOutputs(
      current as never,
      [
        {
          kind: "access",
          label: "Rotate a",
          owner: "human",
          blockedReason: "physical",
          why: "again",
          key: "a-again",
        },
      ] as never,
      { keepUnlisted: true }
    ) as ExpectedOutput[];
    expect(merged).toHaveLength(current.length + 1);
    expect(merged.find((o) => o.key === "a")?.retiredAt).toBeTruthy();
    const added = merged.find((o) => o.key === "a-again");
    expect(added?.retiredAt).toBeUndefined();
  });

  it("the ANSWER door picks the live slot when a withdrawn namesake comes first", async () => {
    const id = await session();
    await sendOutcomes(id, [outcome("a")]);
    await sendOutcomes(id, [outcome("x")], { retireOutput: "a" });
    await sendOutcomes(id, [outcome("a2", { label: "Rotate a" })]);
    const outputs = await stored(id);
    // The card the person sees carries only the label.
    const picked = selectSlotToAnswer(outputs, "Rotate a");
    expect(picked).toEqual({ index: outputs.findIndex((o) => o.key === "a2") });
  });

  it("a refusal that stands on a since-withdrawn slot is not a way round the guard under a new key", async () => {
    const ask = { mode: "act", steps: ["Rotate it"] } as never;
    const refused = {
      kind: "access",
      label: "Rotate a",
      owner: "agent",
      blockedReason: "physical",
      why: "x",
      key: "a",
      ask,
      answer: {
        text: "Refused",
        messageId: null,
        answeredBy: USER,
        answeredAt: "2026-12-01T00:00:00.000Z",
        value: { type: "declined", reason: "no" },
        askFingerprint: askFingerprint(ask),
      },
      retiredAt: "2026-12-02T00:00:00.000Z",
      retiredReason: "withdrawn",
    } as unknown as ExpectedOutput;
    const again = {
      kind: "access",
      label: "Rotate a",
      owner: "human",
      blockedReason: "physical",
      why: "x",
      key: "a-again",
      ask,
    } as unknown as ExpectedOutput;
    expect(declinedReaskLabels([refused] as never, [again] as never)).toEqual([
      "Rotate a",
    ]);
    // Control: another ask under the new key is not the refused one.
    expect(
      declinedReaskLabels(
        [refused] as never,
        [{ ...again, ask: { mode: "act", steps: ["Other"] } }] as never
      )
    ).toEqual([]);
  });
});
