/**
 * The question door's envelope advice, through the REAL update door
 * (`updateFocusSession`, the MCP / Hub `update_session` service) on PGlite
 * (A3, review of #1917 item 1).
 *
 *  - an agent's question short of the envelope lands, and the reply says what
 *    it lacks ("short of a full question");
 *  - a question BORN RETIRED (its `resolvesWhen` already happened: "Not
 *    asked") is never posed, so the reply never calls it short: the advice
 *    reads the slots as `stampAskLife` stamps them.
 *
 * Negative control: reading the shortfall on the unstamped list (as the
 * first version did) makes the born-retired row say "short of a full
 * question" and turns it red.
 *
 * Stubbed, and why: the harness of `update-session-expected-status.pglite`
 * (the permission ladder granted, side effects with their own suites).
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
    /** Item 5 (review of #2027): the pod's stakes read fails when set. */
    failStakes: false,
    /** What the IS judge endpoint answers next: status + JSON body. */
    judge: { status: 200, body: {} as unknown },
    judgeCalls: 0,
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
// The real stakes read, failing on demand (item 5 of the review of #2027:
// a failed proposals read never stops a filing).
vi.mock("../ask-stakes.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../ask-stakes.js")>();
  return {
    ...actual,
    readPodStakesFacts: (...a: Parameters<typeof actual.readPodStakesFacts>) =>
      h.failStakes
        ? Promise.reject(new Error("proposals read failed"))
        : actual.readPodStakesFacts(...a),
  };
});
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
  postChannelMessage: async (m: { content: string }) => {
    (h as unknown as { posted: string[] }).posted.push(m.content);
    return { messageId: "m-1", ackState: "acked" };
  },
}));

import { pgliteAllTablesDdl } from "../../../__tests__/pglite-ddl.js";
import type { ExpectedOutput } from "@synap/playbooks";
import { updateFocusSession } from "../update-session.js";
import { readAskCost } from "../file-ask-context.js";
import { fileAsk } from "../file-ask.js";

const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

(h as unknown as { posted: string[] }).posted = [];
const posted = () => (h as unknown as { posted: string[] }).posted;
const USER = randomUUID();
const AGENT = randomUUID();
// A5's own asker: the suites above pose AGENT's asks for real (owed and
// delivered), so the day's count starts from zero only for another agent.
const ASKER = randomUUID();
const LABEL = "Publish the March post?";
const SHORT = /short of a full question/;

/** A question with only its mode: short of why, lookedAt, stakes, a recommendation. */
const bare = (): ExpectedOutput =>
  ({
    kind: "decision",
    label: LABEL,
    owner: "human",
    blockedReason: "decision",
    unblocks: "The March post goes out",
    ask: { mode: "confirm", prompt: LABEL },
  }) as ExpectedOutput;

async function session(outputs: ExpectedOutput[] = []): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into focus_sessions
       (id, user_id, title, goal, status, origin, channel_id, expected_outputs, criteria, metadata, agent_ids, started_at, created_at, updated_at)
     values ($1, $2, 'Q', 'Ask a question', 'active', 'agent', $3, $4::jsonb, '[]'::jsonb, '{}'::jsonb, '{}', now(), now(), now())`,
    [id, USER, randomUUID(), JSON.stringify(outputs)]
  );
  return id;
}

const warningsOf = (res: unknown): string[] =>
  ((res as { warnings?: string[] }).warnings ?? []).filter(Boolean);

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
  await q(
    `insert into users (id, name, email, user_type, agent_type, agent_metadata, created_by_user_id)
     values ($1, 'Asker', 'k@x', 'agent', 'claude-code', '{}'::jsonb, $2)`,
    [ASKER, USER]
  );
}, 120_000);

describe("update_session — the envelope advice reads the question as stamped", () => {
  it("CONTROL: an agent's bare question lands, and the reply says it is short", async () => {
    const id = await session();
    const res = await updateFocusSession({
      sessionId: id,
      userId: USER,
      agentUserId: AGENT,
      expectedOutputs: [bare()],
    });
    expect(res).toMatchObject({ status: "updated" });
    expect(warningsOf(res).some((w) => SHORT.test(w))).toBe(true);
  });

  it("a question born retired (Not asked) is never called short", async () => {
    const id = await session();
    const proposal = randomUUID();
    const res = await updateFocusSession({
      sessionId: id,
      userId: USER,
      agentUserId: AGENT,
      expectedOutputs: [bare()],
      askLife: [
        {
          label: LABEL,
          resolvesWhen: { moves: `proposal:${proposal}` },
          resolvedBy: {
            ref: `proposal:${proposal}`,
            eventId: null,
            at: new Date().toISOString(),
            to: "approved",
          },
        },
      ],
    });
    expect(res).toMatchObject({ status: "updated" });
    expect(warningsOf(res).filter((w) => SHORT.test(w))).toEqual([]);
    // Born retired, as the stamp says: never put to the person.
    const [row] = (
      await q<{ expected_outputs: ExpectedOutput[] }>(
        `select expected_outputs from focus_sessions where id = $1`,
        [id]
      )
    ).rows;
    const slot = row!.expected_outputs.find((o) => o.label === LABEL);
    expect(slot?.retiredReason).toBe("resolved");
  });
});

describe("update_session — the checks before filing read the pod (A4)", () => {
  it("a confirm about a decision already accepted is not asked, and the reply says so", async () => {
    const id = await session();
    const decision = randomUUID();
    await q(
      `insert into entities (id, user_id, type, title, properties)
       values ($1, $2, 'decision', 'Adopt the plan', $3::jsonb)`,
      [decision, USER, JSON.stringify({ decisionStatus: "accepted" })]
    );
    const res = await updateFocusSession({
      sessionId: id,
      userId: USER,
      agentUserId: AGENT,
      expectedOutputs: [
        {
          ...bare(),
          label: "Adopt the plan?",
          ref: { kind: "entity", id: decision },
        } as ExpectedOutput,
      ],
    });
    expect(res).toMatchObject({ status: "updated" });
    const warnings = warningsOf(res);
    expect(
      warnings.some((w) => /"Adopt the plan\?" was not asked/.test(w))
    ).toBe(true);
    // Never called short: it was not asked at all.
    expect(warnings.filter((w) => SHORT.test(w))).toEqual([]);
    const [row] = (
      await q<{ expected_outputs: ExpectedOutput[] }>(
        `select expected_outputs from focus_sessions where id = $1`,
        [id]
      )
    ).rows;
    const slot = row!.expected_outputs.find(
      (o) => o.label === "Adopt the plan?"
    );
    expect(slot?.retiredReason).toBe("answered_elsewhere");
    expect(slot?.answer).toBeUndefined();
  });

  it("CONTROL: a decision still proposed is asked", async () => {
    const id = await session();
    const decision = randomUUID();
    await q(
      `insert into entities (id, user_id, type, title, properties)
       values ($1, $2, 'decision', 'Adopt the plan', $3::jsonb)`,
      [decision, USER, JSON.stringify({ decisionStatus: "proposed" })]
    );
    await updateFocusSession({
      sessionId: id,
      userId: USER,
      agentUserId: AGENT,
      expectedOutputs: [
        {
          ...bare(),
          label: "Adopt the plan?",
          ref: { kind: "entity", id: decision },
        } as ExpectedOutput,
      ],
    });
    const [row] = (
      await q<{ expected_outputs: ExpectedOutput[] }>(
        `select expected_outputs from focus_sessions where id = $1`,
        [id]
      )
    ).rows;
    const slot = row!.expected_outputs.find(
      (o) => o.label === "Adopt the plan?"
    );
    expect(slot?.retiredAt).toBeUndefined();
    expect(slot?.owner).toBe("human");
  });
});

describe("update_session — the same subject, through the real door (A4 1a)", () => {
  it("a routine question the person answered recently is not asked again, and the room says when and what", async () => {
    const choice = {
      mode: "choose",
      options: [{ label: "EU" }, { label: "US" }],
    };
    await session([
      {
        kind: "decision",
        key: "where",
        // The same question (its words), on the same subject, asked the same way.
        label: "Which region?",
        owner: "human",
        blockedReason: "decision",
        subjectKey: "deploy-target:eu",
        ask: choice,
        answer: {
          text: "EU",
          messageId: null,
          answeredBy: USER,
          answeredAt: new Date(Date.now() - 2 * 86_400_000).toISOString(),
        },
      } as unknown as ExpectedOutput,
    ]);
    const id = await session();
    posted().length = 0;
    const res = await updateFocusSession({
      sessionId: id,
      userId: USER,
      agentUserId: AGENT,
      expectedOutputs: [
        {
          kind: "decision",
          label: "Which region?",
          owner: "human",
          blockedReason: "decision",
          unblocks: "The deploy",
          subjectKey: "deploy-target:eu",
          ask: choice,
        } as unknown as ExpectedOutput,
      ],
    });
    expect(res).toMatchObject({ status: "updated" });
    expect(
      warningsOf(res).some((w) => /"Which region\?" was not asked/.test(w))
    ).toBe(true);
    const [row] = (
      await q<{ expected_outputs: ExpectedOutput[] }>(
        `select expected_outputs from focus_sessions where id = $1`,
        [id]
      )
    ).rows;
    const slot = row!.expected_outputs.find((o) => o.label === "Which region?");
    expect(slot?.retiredReason).toBe("answered_elsewhere");
    expect(slot?.subjectKey).toBe("deploy-target:eu");
    expect(slot?.answer).toBeUndefined();
    expect(posted().some((c) => /You answered this on .*: EU/.test(c))).toBe(
      true
    );
  });
});

describe("update_session — fields already on file (A4 check 2, review item 4)", () => {
  it("a form whose every field is on file is not asked: the reply and the room say the values, and who wrote them", async () => {
    const id = await session();
    const contact = randomUUID();
    await q(
      `insert into entities (id, user_id, type, title, properties, agent_user_id)
       values ($1, $2, 'person', 'Ada', $3::jsonb, $4)`,
      [contact, USER, JSON.stringify({ email: "ada@x.io" }), AGENT]
    );
    posted().length = 0;
    const res = await updateFocusSession({
      sessionId: id,
      userId: USER,
      agentUserId: AGENT,
      expectedOutputs: [
        {
          kind: "decision",
          label: "Ada's email?",
          owner: "human",
          blockedReason: "decision",
          unblocks: "The intro mail",
          ref: { kind: "entity", id: contact },
          ask: {
            mode: "form",
            form: { fields: [{ key: "email", label: "Email", type: "text" }] },
          },
        } as unknown as ExpectedOutput,
      ],
    });
    expect(res).toMatchObject({ status: "updated" });
    expect(
      warningsOf(res).some((w) =>
        /"Ada's email\?" was not asked: every field is already on file \(Email = "ada@x.io" \(written by an agent, not the person\)\)/.test(
          w
        )
      )
    ).toBe(true);
    expect(
      posted().some((c) =>
        /Already on file: Email: ada@x.io \(written by an agent\)/.test(c)
      )
    ).toBe(true);
  });

  /** A form on `contact`'s email, filed through the real door; returns its warnings. */
  async function askEmail(contact: string): Promise<string[]> {
    const id = await session();
    const res = await updateFocusSession({
      sessionId: id,
      userId: USER,
      agentUserId: AGENT,
      expectedOutputs: [
        {
          kind: "decision",
          label: "Grace's email?",
          owner: "human",
          blockedReason: "decision",
          unblocks: "The intro mail",
          ref: { kind: "entity", id: contact },
          ask: {
            mode: "form",
            form: { fields: [{ key: "email", label: "Email", type: "text" }] },
          },
        } as unknown as ExpectedOutput,
      ],
    });
    expect(res).toMatchObject({ status: "updated" });
    return warningsOf(res);
  }

  it("an entity whose provenance is ai_agent (no agent user on the row) is said written by an agent", async () => {
    const contact = randomUUID();
    await q(
      `insert into entities (id, user_id, type, title, properties, created_by_kind)
       values ($1, $2, 'person', 'Grace', $3::jsonb, 'ai_agent')`,
      [contact, USER, JSON.stringify({ email: "grace@x.io" })]
    );
    const warnings = await askEmail(contact);
    expect(
      warnings.some((w) =>
        /Email = "grace@x\.io" \(written by an agent, not the person\)/.test(w)
      )
    ).toBe(true);
  });

  it("CONTROL: an entity the person wrote is never said written by an agent", async () => {
    const contact = randomUUID();
    await q(
      `insert into entities (id, user_id, type, title, properties, created_by_kind)
       values ($1, $2, 'person', 'Grace', $3::jsonb, 'human')`,
      [contact, USER, JSON.stringify({ email: "grace@x.io" })]
    );
    const warnings = await askEmail(contact);
    expect(
      warnings.some((w) => /"Grace's email\?" was not asked/.test(w))
    ).toBe(true);
    expect(warnings.some((w) => /written by an agent/.test(w))).toBe(false);
  });
});

describe("update_session — what asking costs (A5)", () => {
  it("says the cost on a write that poses a question, its own ask counted, and the cap once passed", async () => {
    const id = await session();
    // Seven asks this agent already posed today, on record.
    for (let i = 0; i < 7; i++) {
      await q(
        `insert into events (id, timestamp, type, subject_id, subject_type, data, user_id)
         values ($1, now(), 'focus_session.slot_asked.completed', $2, 'focus_session', $3::jsonb, $4)`,
        [randomUUID(), id, JSON.stringify({ askedByAgentUserId: ASKER }), USER]
      );
    }
    const res = await updateFocusSession({
      sessionId: id,
      userId: USER,
      agentUserId: ASKER,
      expectedOutputs: [{ ...bare(), label: "Eighth?" } as ExpectedOutput],
    });
    // Its own ask is owed in the write and delivered before the cost reads.
    expect(res).toMatchObject({
      status: "updated",
      askCost: {
        openInSession: 1,
        openPerSessionCap: 3,
        askedTodayByAgent: 8,
        perAgentPerDayCap: 8,
      },
    });
    // At the cap, not past it: no line.
    expect(warningsOf(res).some((w) => /soft cap/.test(w))).toBe(false);
    const again = await updateFocusSession({
      sessionId: id,
      userId: USER,
      agentUserId: ASKER,
      expectedOutputs: [{ ...bare(), label: "Ninth?" } as ExpectedOutput],
    });
    expect(
      warningsOf(again).some((w) =>
        /you asked 9 questions today \(soft cap 8\)/.test(w)
      )
    ).toBe(true);
  });

  it("counts this write's owed asks once, delivered or still owed", async () => {
    const id = await session();
    const delivered = randomUUID();
    await q(
      `insert into events (id, timestamp, type, subject_id, subject_type, data, user_id)
       values ($1, now(), 'focus_session.slot_asked.completed', $2, 'focus_session', $3::jsonb, $4)`,
      [delivered, id, JSON.stringify({ askedByAgentUserId: ASKER }), USER]
    );
    const before = await readAskCost({ agentUserId: ASKER, outputs: [] });
    expect(before).not.toBeNull();
    // One delivered (its row is there: not counted twice), one still owed.
    const cost = await readAskCost({
      agentUserId: ASKER,
      outputs: [],
      owedAskIds: [delivered, randomUUID()],
    });
    expect(cost?.askedTodayByAgent).toBe(before!.askedTodayByAgent + 1);
  });
});

describe("the block door: the day cap and the cost (F6, A9)", () => {
  it("an agent past 8 asks today: its question folds under its head, and the result says the cost", async () => {
    // Its own agent: the suites above pose other agents' asks today.
    const BLOCKER = randomUUID();
    await q(
      `insert into users (id, name, email, user_type, agent_type, agent_metadata, created_by_user_id)
       values ($1, 'Blocker', 'b@x', 'agent', 'claude-code', '{}'::jsonb, $2)`,
      [BLOCKER, USER]
    );
    const id = await session([
      {
        key: "head",
        kind: "decision",
        label: "Head?",
        owner: "human",
        blockedReason: "decision",
        owedSince: new Date(Date.now() - 3_600_000).toISOString(),
        askedBy: BLOCKER,
        ask: { mode: "confirm", prompt: "Head?" },
      } as unknown as ExpectedOutput,
      { kind: "decision", label: "Second" } as ExpectedOutput,
    ]);
    for (let i = 0; i < 8; i++) {
      await q(
        `insert into events (id, timestamp, type, subject_id, subject_type, data, user_id)
         values ($1, now(), 'focus_session.slot_asked.completed', $2, 'focus_session', $3::jsonb, $4)`,
        [
          randomUUID(),
          id,
          JSON.stringify({ askedByAgentUserId: BLOCKER }),
          USER,
        ]
      );
    }
    const res = await fileAsk({
      sessionId: id,
      userId: USER,
      agentUserId: BLOCKER,
      expectedLabel: "Second",
      blockedReason: "decision",
      why: "Which one goes first?",
      unblocks: "The March post goes out",
      ask: { mode: "confirm", prompt: "Second?" },
    });
    expect(res).toMatchObject({
      status: "blocked",
      folded: true,
      askCost: { askedTodayByAgent: 9, perAgentPerDayCap: 8 },
    });
    expect(
      warningsOf(res).some((w) =>
        /you asked 9 questions today \(soft cap 8\)/.test(w)
      )
    ).toBe(true);
  });
});

describe("the block door: a re-pose of an open question is not a new question (live 17 Dec 2026)", () => {
  it("the same slot asked again with the same dedupeKey: recorded as a re-pose, the day count unchanged", async () => {
    const REPOSER = randomUUID();
    await q(
      `insert into users (id, name, email, user_type, agent_type, agent_metadata, created_by_user_id)
       values ($1, 'Reposer', 'r@x', 'agent', 'claude-code', '{}'::jsonb, $2)`,
      [REPOSER, USER]
    );
    const id = await session([
      { kind: "decision", label: "Test ask" } as ExpectedOutput,
    ]);
    const ask = (prompt: string) => ({
      mode: "confirm" as const,
      prompt,
      dedupeKey: "dogfood-test-ask",
    });
    const first = await fileAsk({
      sessionId: id,
      userId: USER,
      agentUserId: REPOSER,
      expectedLabel: "Test ask",
      blockedReason: "decision",
      why: "Which one goes first?",
      unblocks: "The March post goes out",
      ask: ask("Ship it?"),
    });
    expect(first).toMatchObject({
      status: "blocked",
      askCost: { askedTodayByAgent: 1 },
    });
    // The same ticket again, in other words: it UPDATES the open ask.
    const again = await fileAsk({
      sessionId: id,
      userId: USER,
      agentUserId: REPOSER,
      expectedLabel: "Test ask",
      blockedReason: "decision",
      why: "Which one goes first?",
      unblocks: "The March post goes out",
      ask: ask("Ship it today?"),
    });
    expect(again).toMatchObject({
      status: "blocked",
      askCost: { askedTodayByAgent: 1 },
    });
    // Both wordings are on record (who posed each, the escalation stop's
    // read), the second one a re-pose.
    const { rows } = await q<{ repose: string | null }>(
      `select data ->> 'repose' as repose from events
        where type = 'focus_session.slot_asked.completed' and subject_id = $1
        order by repose nulls first`,
      [id]
    );
    expect(rows.map((r) => r.repose)).toEqual([null, "true"]);
    // And a fresh read of the day agrees: one question.
    expect(
      (await readAskCost({ agentUserId: REPOSER, outputs: [] }))
        ?.askedTodayByAgent
    ).toBe(1);
  });

  it("CONTROL: a re-pose that changes the blockedReason re-notifies the person, so it counts", async () => {
    const REBLOCKER = randomUUID();
    await q(
      `insert into users (id, name, email, user_type, agent_type, agent_metadata, created_by_user_id)
       values ($1, 'Reblocker', 'rb@x', 'agent', 'claude-code', '{}'::jsonb, $2)`,
      [REBLOCKER, USER]
    );
    const id = await session([
      { kind: "decision", label: "Test ask" } as ExpectedOutput,
    ]);
    const base = {
      sessionId: id,
      userId: USER,
      agentUserId: REBLOCKER,
      expectedLabel: "Test ask",
      why: "Which one goes first?",
      unblocks: "The March post goes out",
    };
    expect(
      await fileAsk({
        ...base,
        blockedReason: "decision",
        ask: { mode: "confirm", prompt: "Ship it?", dedupeKey: "rb" },
      })
    ).toMatchObject({ status: "blocked", askCost: { askedTodayByAgent: 1 } });
    // The same slot, now blocked for ANOTHER reason: a new block declaration.
    expect(
      await fileAsk({
        ...base,
        // Not "permission": a yes/no one with no request is refused.
        blockedReason: "credential",
        ask: { mode: "confirm", prompt: "May I ship it?", dedupeKey: "rb" },
      })
    ).toMatchObject({ status: "blocked", askCost: { askedTodayByAgent: 2 } });
    const { rows } = await q<{ repose: string | null }>(
      `select data ->> 'repose' as repose from events
        where type = 'focus_session.slot_asked.completed' and subject_id = $1`,
      [id]
    );
    expect(rows.map((r) => r.repose)).toEqual([null, null]);
    expect(
      (await readAskCost({ agentUserId: REBLOCKER, outputs: [] }))
        ?.askedTodayByAgent
    ).toBe(2);
  });
});

describe("the escalation stop (P11): 3 declined or lapsed, the next question is refused", () => {
  const STOP = /post ONE summary in the session's room/;
  /** One of `askedBy`'s questions that nobody answered in time. */
  const lapsed = (n: number, askedBy: string): ExpectedOutput =>
    ({
      kind: "decision",
      label: `Lapsed ${n}`,
      owner: "human",
      blockedReason: "decision",
      askedBy,
      ask: { mode: "confirm", prompt: `Lapsed ${n}?` },
      retiredAt: new Date().toISOString(),
      retiredReason: "lapsed",
    }) as unknown as ExpectedOutput;
  /** A question the person refused: handed back, so no `askedBy` left. */
  const declined = (n: number): ExpectedOutput =>
    ({
      kind: "decision",
      label: `Declined ${n}`,
      answer: {
        text: "No",
        messageId: null,
        answeredBy: USER,
        answeredAt: new Date().toISOString(),
        value: { type: "declined", reason: "Not now" },
      },
    }) as unknown as ExpectedOutput;
  const work = (): ExpectedOutput =>
    ({ kind: "document", label: "The draft" }) as ExpectedOutput;
  const outputsOf = async (id: string) =>
    (
      await q<{ expected_outputs: ExpectedOutput[] }>(
        `select expected_outputs from focus_sessions where id = $1`,
        [id]
      )
    ).rows[0]!.expected_outputs;
  /**
   * The durable record of an ask `askedBy` posed on `label` in `sessionId`,
   * `hoursAgo` hours before now (before the declines, answered now).
   */
  const askedEvent = (
    sessionId: string,
    label: string,
    askedBy: string,
    hoursAgo = 1
  ) =>
    q(
      `insert into events (id, timestamp, type, subject_id, subject_type, data, user_id)
       values (gen_random_uuid(), now() - make_interval(hours => $4::int), 'focus_session.slot_asked.completed', $1, 'focus_session', $2::jsonb, $3)`,
      [
        sessionId,
        JSON.stringify({
          sessionId,
          expectedLabel: label,
          askedByAgentUserId: askedBy,
        }),
        USER,
        hoursAgo,
      ]
    );
  const ask = (sessionId: string, agentUserId: string) =>
    updateFocusSession({
      sessionId,
      userId: USER,
      agentUserId,
      addOutput: {
        ...bare(),
        label: "One more question?",
        why: "Only you can say.",
      } as ExpectedOutput,
    });

  it("3 lapsed questions of this agent: its next one is refused, nothing changed", async () => {
    const before = [
      lapsed(1, AGENT),
      lapsed(2, AGENT),
      lapsed(3, AGENT),
      work(),
    ];
    const id = await session(before);
    const res = await ask(id, AGENT);
    expect(res).toMatchObject({ status: "denied" });
    expect((res as { reason: string }).reason).toMatch(STOP);
    // Never drops the agent's work: the row is as it was.
    expect(await outputsOf(id)).toEqual(before);
  });

  it("CONTROL: 2 lapsed, the question is filed", async () => {
    const id = await session([lapsed(1, AGENT), lapsed(2, AGENT), work()]);
    const res = await ask(id, AGENT);
    expect(res).toMatchObject({ status: "updated" });
    const slot = (await outputsOf(id)).find(
      (o) => o.label === "One more question?"
    );
    expect(slot?.owner).toBe("human");
  });

  it("CONTROL: another agent's lapses never stop this one", async () => {
    const id = await session([
      lapsed(1, ASKER),
      lapsed(2, ASKER),
      lapsed(3, ASKER),
    ]);
    const res = await ask(id, AGENT);
    expect(res).toMatchObject({ status: "updated" });
  });

  it("declines count for the agent that posed them (read from the asks' record), through the block door", async () => {
    const id = await session([declined(1), declined(2), lapsed(3, AGENT)]);
    await askedEvent(id, "Declined 1", AGENT);
    await askedEvent(id, "Declined 2", AGENT);
    await q(
      `update focus_sessions set expected_outputs = expected_outputs || $2::jsonb where id = $1`,
      [id, JSON.stringify([work()])]
    );
    const res = await fileAsk({
      sessionId: id,
      userId: USER,
      agentUserId: AGENT,
      expectedLabel: "The draft",
      blockedReason: "decision",
      why: "Which tone?",
      unblocks: "The draft goes out",
      ask: { mode: "confirm", prompt: "Formal tone?" },
    });
    expect(res).toMatchObject({ status: "ask_refused" });
    expect((res as { reason: string }).reason).toMatch(STOP);
    expect(
      (await outputsOf(id)).find((o) => o.label === "The draft")?.owner
    ).toBeUndefined();
  });

  it("CONTROL: declines another agent posed do not count for this one", async () => {
    const id = await session([
      declined(1),
      declined(2),
      lapsed(3, AGENT),
      work(),
    ]);
    await askedEvent(id, "Declined 1", ASKER);
    await askedEvent(id, "Declined 2", ASKER);
    const res = await fileAsk({
      sessionId: id,
      userId: USER,
      agentUserId: AGENT,
      expectedLabel: "The draft",
      blockedReason: "decision",
      why: "Which tone?",
      unblocks: "The draft goes out",
      ask: { mode: "confirm", prompt: "Formal tone?" },
    });
    expect(res).toMatchObject({ status: "blocked" });
  });

  it("another agent's declines and lapses never count against this one, though it once asked the same slots (item 2)", async () => {
    // AGENT asked each slot first; ASKER asked them again, and it is ASKER's
    // asks the person declined, and ASKER's question that lapsed.
    const id = await session([
      declined(1),
      declined(2),
      lapsed(3, ASKER),
      work(),
    ]);
    for (const label of ["Declined 1", "Declined 2", "Lapsed 3"]) {
      await askedEvent(id, label, AGENT, 3);
      await askedEvent(id, label, ASKER, 2);
    }
    const res = await fileAsk({
      sessionId: id,
      userId: USER,
      agentUserId: AGENT,
      expectedLabel: "The draft",
      blockedReason: "decision",
      why: "Which tone?",
      unblocks: "The draft goes out",
      ask: { mode: "confirm", prompt: "Formal tone?" },
    });
    expect(res).toMatchObject({ status: "blocked" });
  });

  it("CONTROL: the same slots, declined on THIS agent's asks, stop it", async () => {
    const id = await session([declined(1), declined(2), lapsed(3, AGENT)]);
    for (const label of ["Declined 1", "Declined 2"]) {
      await askedEvent(id, label, ASKER, 3);
      await askedEvent(id, label, AGENT, 2);
    }
    const res = await ask(id, AGENT);
    expect(res).toMatchObject({ status: "denied" });
    expect((res as { reason: string }).reason).toMatch(STOP);
  });

  it("only the question is refused: the rest of the patch lands, and the reply names what was not asked (item 3)", async () => {
    const id = await session([
      lapsed(1, AGENT),
      lapsed(2, AGENT),
      lapsed(3, AGENT),
      work(),
    ]);
    const res = await updateFocusSession({
      sessionId: id,
      userId: USER,
      agentUserId: AGENT,
      expectedOutputs: [
        { kind: "document", label: "The summary" } as ExpectedOutput,
        {
          ...bare(),
          label: "One more question?",
          why: "Only you can say.",
        } as ExpectedOutput,
      ],
    });
    expect(res).toMatchObject({ status: "updated" });
    const said = warningsOf(res).find((w) => STOP.test(w));
    expect(said).toMatch(/Not asked: "One more question\?"/);
    const labels = (await outputsOf(id)).map((o) => o.label);
    expect(labels).toContain("The summary");
    expect(labels).not.toContain("One more question?");
  });

  it("a COMMITMENT is never stopped: the person's step (item 4, isCommitmentSlot)", async () => {
    const id = await session([
      lapsed(1, AGENT),
      lapsed(2, AGENT),
      lapsed(3, AGENT),
      work(),
    ]);
    const res = await updateFocusSession({
      sessionId: id,
      userId: USER,
      agentUserId: AGENT,
      addOutput: {
        ...bare(),
        label: "Spend $40 on the domain?",
        why: "It is your card.",
        ask: {
          mode: "confirm",
          prompt: "Spend $40 on the domain?",
          stakes: "commitment",
        },
      } as ExpectedOutput,
    });
    expect(res).toMatchObject({ status: "updated" });
    const slot = (await outputsOf(id)).find(
      (o) => o.label === "Spend $40 on the domain?"
    );
    expect(slot?.owner).toBe("human");
  });

  it("a failed stakes read never stops a filing: the slot's own stakes (item 5)", async () => {
    const id = await session([work()]);
    h.failStakes = true;
    try {
      const res = await fileAsk({
        sessionId: id,
        userId: USER,
        agentUserId: ASKER,
        expectedLabel: "The draft",
        blockedReason: "decision",
        why: "Which tone?",
        unblocks: "The draft goes out",
        ask: { mode: "confirm", prompt: "Formal tone?" },
      });
      expect(res).toMatchObject({ status: "blocked" });
    } finally {
      h.failStakes = false;
    }
    expect(
      (await outputsOf(id)).find((o) => o.label === "The draft")?.owner
    ).toBe("human");
  });
});
