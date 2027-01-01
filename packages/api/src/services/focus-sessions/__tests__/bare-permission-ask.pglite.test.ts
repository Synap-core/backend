/**
 * A PERMISSION QUESTION ALWAYS COMES WITH A REAL REQUEST, through the REAL
 * write doors (`updateFocusSession`, the block door, `createFocusSession`) on
 * PGlite. An agent's yes/no card on a permission with no access request behind
 * it is refused and told what to send; naming the permission files the request
 * and the question joins it.
 *
 * Negative control: make `barePermissionAskRefusal` answer `{}` and every
 * "refused" row goes red (the card is filed).
 *
 * Stubbed, and why: the membrane grants the session write (its own suites);
 * realtime, jobs and events.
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
vi.mock("../../../utils/permission-check.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  checkPermissionOrPropose: async () => ({ granted: true }),
}));
vi.mock("../../../lib/event-helpers.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  logRequested: async () => undefined,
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

import { pgliteAllTablesDdl } from "../../../__tests__/pglite-ddl.js";
import {
  GrantRepository,
  runWithCallingKey,
  runWithHeldWritesApproved,
} from "@synap/database";
import type { ExpectedOutput } from "@synap/playbooks";
import { updateFocusSession } from "../update-session.js";
import { createFocusSession } from "../create-session.js";
import { fileAsk } from "../file-ask.js";
import { accessRequestFoldedInto } from "../file-ask-list.js";
import { checkRoomQuestionSlot } from "../room-question-slot.js";

const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

const USER = randomUUID();
const AGENT = randomUUID();
const KEY = randomUUID();
const LABEL = "May I read the health page?";
const REFUSED = /blockerKey/;

const question = (extra: Record<string, unknown> = {}): ExpectedOutput =>
  ({
    kind: "decision",
    label: LABEL,
    owner: "human",
    blockedReason: "permission",
    ask: { mode: "confirm", prompt: LABEL },
    ...extra,
  }) as ExpectedOutput;

async function session(outputs: ExpectedOutput[] = []): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into focus_sessions (id, user_id, goal, status, expected_outputs)
     values ($1, $2, 'g', 'active', $3::jsonb)`,
    [id, USER, JSON.stringify(outputs)]
  );
  return id;
}

async function slotsOf(id: string): Promise<ExpectedOutput[]> {
  const { rows } = await q<{ expected_outputs: ExpectedOutput[] }>(
    `select expected_outputs from focus_sessions where id = $1`,
    [id]
  );
  return rows[0]!.expected_outputs ?? [];
}

const update = (sessionId: string, slot: ExpectedOutput, agent = true) =>
  runWithCallingKey(KEY, () =>
    updateFocusSession({
      sessionId,
      userId: USER,
      ...(agent ? { agentUserId: AGENT } : {}),
      expectedOutputs: [slot],
    })
  );

beforeAll(async () => {
  await h.init();
  await h.client!.exec(pgliteAllTablesDdl());
  await h.client!.exec(
    `create unique index if not exists access_requests_open_key_uidx
       on access_requests (api_key_id) where status = 'open';`
  );
  await q(
    `insert into users (id, email, name, user_type) values ($1, 'p@pod.test', 'p', 'human')`,
    [USER]
  );
  await q(
    `insert into users (id, email, name, user_type, agent_type, created_by_user_id)
     values ($1, 'a@pod.test', 'a', 'agent', 'claude-code', $2)`,
    [AGENT, USER]
  );
  await q(
    `insert into api_keys (id, user_id, linked_user_id, key_name, key_prefix,
       key_hash, key_type, scope, is_active, usage_count, created_at)
     values ($1, $2, $3, 'k', 'synap_user_', 'hash-k', 'user_pat',
       '{hub-protocol.read,hub-protocol.write}', true, 0, now())`,
    [KEY, AGENT, USER]
  );
  await new GrantRepository(
    h.db as ConstructorParameters<typeof GrantRepository>[0]
  ).attach({
    apiKeyId: KEY,
    principalUserId: AGENT,
    onBehalfOf: USER,
    permissions: ["entity.read"],
    workspaceIds: null,
    expiresAt: null,
    createdBy: USER,
    clientId: null,
  });
});

describe("update_session", () => {
  it.each([
    ["a confirm", question()],
    ["no ask", question({ ask: undefined })],
    [
      "two choices",
      question({
        ask: {
          mode: "choose",
          options: [{ label: "Allow" }, { label: "Skip" }],
        },
      }),
    ],
    ["a permission the key holds", question({ blockerKey: "entity.read" })],
  ])("refuses the agent's %s and changes nothing", async (_, slot) => {
    const id = await session();
    const result = await update(id, slot);
    expect(result.status).toBe("denied");
    expect((result as { reason: string }).reason).toMatch(REFUSED);
    expect(await slotsOf(id)).toEqual([]);
  });

  it("CONTROL: an act the person does outside the pod is filed", async () => {
    const id = await session();
    const result = await update(
      id,
      question({ ask: { mode: "act", steps: ["Grant it on GitHub"] } })
    );
    expect(result.status).toBe("updated");
    expect(await slotsOf(id)).toHaveLength(1);
  });

  it("CONTROL: the person's own write is never refused", async () => {
    const id = await session();
    expect((await update(id, question(), false)).status).toBe("updated");
  });

  it("CONTROL: a card already open does not block a later write of it", async () => {
    const id = await session([question({ key: "may" })]);
    const result = await update(
      id,
      question({ key: "may", why: "Still waiting" })
    );
    expect(result.status).toBe("updated");
  });

  it("naming the permission files the request, and the question joins it", async () => {
    const id = await session();
    const result = await update(id, question({ blockerKey: "health.read" }));
    expect(result.status).toBe("updated");
    const { rows } = await q<{ id: string; permissions: string[] }>(
      `select id, permissions from access_requests where api_key_id = $1 and status = 'open'`,
      [KEY]
    );
    expect(rows.map((r) => r.permissions)).toEqual([["health.read"]]);
    const [slot] = await slotsOf(id);
    expect(accessRequestFoldedInto(slot)).toBe(rows[0]!.id);
  });
});

describe("the block door", () => {
  const hand = (sessionId: string, agentUserId?: string) =>
    runWithCallingKey(KEY, () =>
      fileAsk({
        sessionId,
        userId: USER,
        expectedLabel: LABEL,
        blockedReason: "permission",
        ask: { mode: "confirm", prompt: LABEL },
        ...(agentUserId ? { agentUserId } : {}),
      })
    );
  const declared = () =>
    session([{ kind: "decision", label: LABEL } as ExpectedOutput]);

  it("refuses the agent's hand-over and leaves the slot its own", async () => {
    const id = await declared();
    const result = await hand(id, AGENT);
    expect(result.status).toBe("ask_refused");
    expect((result as { reason: string }).reason).toMatch(REFUSED);
    expect((await slotsOf(id))[0]!.owner).not.toBe("human");
  });

  it("CONTROL: the person hands it to themselves", async () => {
    expect((await hand(await declared())).status).toBe("blocked");
  });
});

describe("start_session", () => {
  const start = (goal: string, slot: ExpectedOutput) =>
    runWithCallingKey(KEY, () =>
      createFocusSession({
        userId: USER,
        agentUserId: AGENT,
        goal,
        expectedOutputs: [slot],
        forceCreate: true,
      })
    );

  it("refuses the start and names what to send", async () => {
    await expect(start("bare start", question())).rejects.toThrow(REFUSED);
  });

  it("a start that names the permission is born with the question joined", async () => {
    await start("named start", question({ blockerKey: "health.read" }));
    const { rows } = await q<{ expected_outputs: ExpectedOutput[] }>(
      `select expected_outputs from focus_sessions where goal = 'named start'`
    );
    expect(accessRequestFoldedInto(rows[0]!.expected_outputs[0])).toBeTruthy();
  });
});

describe("the replay of a start a person approved", () => {
  it("is not judged again: no key rides it, and the session must be born", async () => {
    await runWithHeldWritesApproved(randomUUID(), () =>
      createFocusSession({
        userId: USER,
        agentUserId: AGENT,
        goal: "replayed start",
        expectedOutputs: [question({ blockerKey: "health.read" })],
        forceCreate: true,
      })
    );
    const { rows } = await q(
      `select 1 from focus_sessions where goal = 'replayed start'`
    );
    expect(rows).toHaveLength(1);
  });

  it("CONTROL: with no key and no approval, the refusal offers a decision, not a request", async () => {
    await expect(
      createFocusSession({
        userId: USER,
        agentUserId: AGENT,
        goal: "keyless start",
        expectedOutputs: [question()],
        forceCreate: true,
      })
    ).rejects.toThrow(/blockedReason "decision"/);
  });
});

describe("a write that mixes questions", () => {
  it("a named one is filed beside a deed that keeps its own card", async () => {
    const id = await session();
    const deed = question({
      label: "Grant it on GitHub",
      ask: { mode: "act", steps: ["Grant it"] },
    });
    const result = await runWithCallingKey(KEY, () =>
      updateFocusSession({
        sessionId: id,
        userId: USER,
        agentUserId: AGENT,
        expectedOutputs: [question({ blockerKey: "health.read" }), deed],
      })
    );
    expect(result.status).toBe("updated");
    const [named, own] = await slotsOf(id);
    expect(accessRequestFoldedInto(named)).toBeTruthy();
    expect(accessRequestFoldedInto(own)).toBeNull();
    expect(own!.retiredAt).toBeUndefined();
  });
});

describe("a room post", () => {
  it("is refused BEFORE it is posted, with the reason", async () => {
    const id = await session([
      question({
        key: "gh",
        ask: { mode: "act", steps: ["Grant it on GitHub"] },
      }),
    ]);
    const channelId = randomUUID();
    await q(`update focus_sessions set channel_id = $1 where id = $2`, [
      channelId,
      id,
    ]);
    const check = await runWithCallingKey(KEY, () =>
      checkRoomQuestionSlot({
        channelId,
        slotLabel: LABEL,
        userId: USER,
        agentUserId: AGENT,
        ask: { mode: "confirm", prompt: LABEL },
      })
    );
    expect(check).toMatchObject({ status: "stopped" });
    expect((check as { reason: string }).reason).toMatch(REFUSED);
  });
});
