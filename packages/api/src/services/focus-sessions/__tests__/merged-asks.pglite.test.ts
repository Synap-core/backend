/**
 * ONE ANSWER REACHES EVERY SESSION THAT ASKED (plan aad5dabc S4), through the
 * REAL answer doors and the REAL built-in rules on PGlite: every slot move the
 * doors owe is read back from the transition outbox and handed to the rules
 * that match it, as the reactions worker does.
 *
 * Stubbed, and why: the harness of `file-ask-update-door.pglite`; the agent
 * turn is CAPTURED at its one door (`triggerAutoRespond`).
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
import { whileWritesFail } from "../../../__tests__/while-writes-fail.js";
import type { AnyTransitionPayload } from "@synap-core/types/lifecycle";
import type { ExpectedOutput } from "@synap/playbooks";
import {
  BUILT_IN_REACTIONS,
  reactionMatches,
} from "@synap/jobs/utils/reactions.js";
import { settleMergedAsksReactionEffect } from "../../reactions/settle-merged-asks-effect.js";
import { answerSessionSlot, attestSessionSlot } from "../session-answer.js";
import { recheckMergedAsks } from "../merged-asks.js";
import { updateFocusSession } from "../update-session.js";
import { fileAsk } from "../file-ask.js";
import { listOwedSlots } from "../owed-outputs.js";

const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

const USER = randomUUID();
const OTHER = randomUUID();
const AGENT = randomUUID();
const POD_WIDE = { workspaceLens: undefined, projectLens: undefined };
const KEY = "connect";
const CONNECTION = randomUUID();

const connect = (service = "gmail", over: object = {}): ExpectedOutput =>
  ({
    key: KEY,
    kind: "access",
    label: "Gmail connection",
    owner: "human",
    blockedReason: "credential",
    owedSince: "2026-12-20T09:00:00.000Z",
    delegatedTo: "claude-code",
    ask: { mode: "provide", provide: { kind: "connection", service } },
    ...over,
  }) as ExpectedOutput;

const act = (subjectKey: string, over: object = {}): ExpectedOutput =>
  ({
    ...connect(),
    blockedReason: "physical",
    label: "Rotate the DNS token",
    subjectKey,
    ask: { mode: "act", steps: ["Rotate it"] },
    ...over,
  }) as ExpectedOutput;

const mergedInto = (sessionId: string) => ({
  retiredAt: "2026-12-21T09:00:00.000Z",
  retiredReason: "merged",
  mergedInto: { sessionId, key: KEY },
});

let born = 0;
async function session(
  outputs: ExpectedOutput[] = [],
  userId = USER
): Promise<string> {
  const id = randomUUID();
  // Each session a minute younger than the last: "the oldest" is the first.
  born += 1;
  await q(
    `insert into focus_sessions
       (id, user_id, title, goal, status, origin, channel_id, expected_outputs, criteria, metadata, agent_ids, started_at, created_at, updated_at)
     values ($1, $2, 'Q', 'Ask', 'active', 'agent', $3, $4::jsonb, '[]'::jsonb, '{}'::jsonb, '{}', now(), now() + make_interval(mins => $5), now())`,
    [id, userId, randomUUID(), JSON.stringify(outputs), born]
  );
  return id;
}
const slotOf = async (id: string, key = KEY): Promise<ExpectedOutput> =>
  (
    await q<{ expected_outputs: ExpectedOutput[] }>(
      `select expected_outputs from focus_sessions where id = $1`,
      [id]
    )
  ).rows[0]!.expected_outputs.find((o) => o.key === key)!;
const isCard = (o: ExpectedOutput) => o.owner === "human" && !o.retiredAt;

/** Hand one move to the built-in rules that settle merged asks. */
async function react(move: AnyTransitionPayload): Promise<string[]> {
  const out: string[] = [];
  for (const rule of BUILT_IN_REACTIONS) {
    if (rule.do.effect !== "settle_merged_asks") continue;
    if (!reactionMatches(rule, move as never)) continue;
    for (const write of await settleMergedAsksReactionEffect.plan(move, rule)) {
      const done = await settleMergedAsksReactionEffect.apply(write, {
        transition: move,
        reaction: rule,
        cause: { reactionId: rule.id } as never,
      });
      out.push(done.status);
    }
  }
  return out;
}

/** Deliver every move the doors owed, and those the rules owe in turn. */
async function deliver(): Promise<string[]> {
  const out: string[] = [];
  for (;;) {
    const { rows } = await q<{ transition: AnyTransitionPayload }>(
      `delete from lifecycle_transition_outbox returning transition`
    );
    if (rows.length === 0) return out;
    for (const r of rows) out.push(...(await react(r.transition)));
  }
}

/** The moves the doors owed, taken off the outbox to deliver by hand. */
const owedMoves = async (): Promise<AnyTransitionPayload[]> =>
  (
    await q<{ transition: AnyTransitionPayload }>(
      `delete from lifecycle_transition_outbox returning transition`
    )
  ).rows.map((r) => r.transition);

const handOver = (sessionId: string) =>
  answerSessionSlot({
    sessionId,
    userId: USER,
    expectedLabel: KEY,
    value: {
      type: "provide",
      ref: { kind: "connection", connectionId: CONNECTION },
    },
  });
const wokenSessions = async (): Promise<string[]> => {
  const { rows } = await q<{ id: string; channel_id: string }>(
    `select id, channel_id from focus_sessions`
  );
  return h.wakes.map(
    (w) => rows.find((r) => r.channel_id === w.channelId)?.id ?? "?"
  );
};

beforeAll(async () => {
  await h.init();
  await h.client!.exec(pgliteAllTablesDdl());
  for (const [id, email] of [
    [USER, "u@x"],
    [OTHER, "o@x"],
  ]) {
    await q(
      `insert into users (id, name, email, user_type) values ($1, 'P', $2, 'human')`,
      [id, email]
    );
  }
  await q(
    `insert into users (id, name, email, user_type, agent_type, agent_metadata, created_by_user_id)
     values ($1, 'Agent', 'a@x', 'agent', 'claude-code', '{}'::jsonb, $2)`,
    [AGENT, USER]
  );
}, 120_000);

beforeEach(async () => {
  h.wakes.length = 0;
  await q(`delete from focus_sessions`);
  await q(`delete from lifecycle_transition_outbox`);
});

describe("the person did it: every merged ask is settled by it", () => {
  it("a connection handed over answers each merged ask and wakes its session once", async () => {
    const first = await session([connect()]);
    const a = await session([connect("gmail", mergedInto(first))]);
    const b = await session([connect("gmail", mergedInto(first))]);

    expect((await handOver(first)).status).toBe("answered");
    expect(await deliver()).toEqual(["applied"]);

    for (const id of [a, b]) {
      const slot = await slotOf(id);
      expect(slot.answer?.value).toEqual({
        type: "provide",
        ref: { kind: "connection", connectionId: CONNECTION },
      });
      expect(slot.retiredAt).toBeUndefined();
      expect(slot.mergedInto).toBeUndefined();
    }
    expect((await wokenSessions()).sort()).toEqual([first, a, b].sort());

    // A redelivered move finds nothing left to settle, and wakes nobody.
    await recheckMergedAsks([{ sessionId: first, key: KEY }]);
    expect(h.wakes).toHaveLength(3);
  });

  it("the same moves delivered twice settle each merged ask once", async () => {
    const first = await session([connect()]);
    const a = await session([connect("gmail", mergedInto(first))]);
    const b = await session([connect("gmail", mergedInto(first))]);
    await handOver(first);
    const moves = await owedMoves();
    for (const move of moves) await react(move);
    const settled = [await slotOf(a), await slotOf(b)];
    expect(settled.map((s) => s.answer?.value?.type)).toEqual([
      "provide",
      "provide",
    ]);
    for (const move of moves) expect(await react(move)).toEqual([]);
    expect([await slotOf(a), await slotOf(b)]).toEqual(settled);
    expect((await wokenSessions()).sort()).toEqual([first, a, b].sort());
  });

  it("failed on the second ask, the retry settles only that one", async () => {
    const first = await session([connect()]);
    const a = await session([connect("gmail", mergedInto(first))]);
    const b = await session([connect("gmail", mergedInto(first))]);
    await handOver(first);
    const [move] = await owedMoves();
    await whileWritesFail(
      h.client,
      "focus_sessions",
      () => expect(react(move!)).rejects.toThrow(),
      `new.id = '${b}'`
    );
    expect((await slotOf(b)).retiredReason).toBe("merged");
    expect(await react(move!)).toEqual(["applied"]);
    expect((await slotOf(b)).answer?.value?.type).toBe("provide");
    expect((await wokenSessions()).sort()).toEqual([first, a, b].sort());
  });

  it("“I did this” on an act settles the merged acts as done", async () => {
    const first = await session([act("dns:token")]);
    const a = await session([act("dns:token", mergedInto(first))]);
    const done = await attestSessionSlot({
      sessionId: first,
      userId: USER,
      expectedLabel: KEY,
    });
    expect(done.status).toBe("attested");
    await deliver();
    expect(await slotOf(a)).toMatchObject({
      status: "done",
      attestedBy: USER,
    });
    expect((await wokenSessions()).sort()).toEqual([first, a].sort());
  });

  it("an ask merged into another person's is never touched", async () => {
    const first = await session([connect()]);
    const theirs = await session([connect("gmail", mergedInto(first))], OTHER);
    await handOver(first);
    await deliver();
    expect((await slotOf(theirs)).retiredReason).toBe("merged");
  });
});

describe("the first ask ended undone: the next one is the card", () => {
  const refuse = (sessionId: string) =>
    answerSessionSlot({
      sessionId,
      userId: USER,
      expectedLabel: KEY,
      value: { type: "declined", reason: "Not now" },
    });

  it("refused: the oldest merged ask is the card, the others join it, nobody is answered", async () => {
    const first = await session([connect()]);
    const a = await session([connect("gmail", mergedInto(first))]);
    const b = await session([connect("gmail", mergedInto(first))]);
    expect((await refuse(first)).status).toBe("answered");
    await deliver();

    expect(isCard(await slotOf(a))).toBe(true);
    expect((await slotOf(a)).answer).toBeUndefined();
    expect(await slotOf(b)).toMatchObject({
      retiredReason: "merged",
      mergedInto: { sessionId: a, key: KEY },
    });
    // Only the session the person refused heard anything.
    expect(await wokenSessions()).toEqual([first]);

    // …and the new card settles the ones that joined it.
    await handOver(a);
    await deliver();
    expect((await slotOf(b)).answer?.value?.type).toBe("provide");
  });

  it("failed halfway, the retry still leaves ONE card, the oldest", async () => {
    const first = await session([connect()]);
    const a = await session([connect("gmail", mergedInto(first))]);
    const b = await session([connect("gmail", mergedInto(first))]);
    const c = await session([connect("gmail", mergedInto(first))]);
    await refuse(first);
    const [move] = await owedMoves();
    await whileWritesFail(
      h.client,
      "focus_sessions",
      () => expect(react(move!)).rejects.toThrow(),
      `new.id = '${c}'`
    );
    expect(await react(move!)).toEqual(["applied"]);
    expect(await react(move!)).toEqual([]);
    expect(isCard(await slotOf(a))).toBe(true);
    for (const id of [b, c]) {
      expect(await slotOf(id)).toMatchObject({
        retiredReason: "merged",
        mergedInto: { sessionId: a, key: KEY },
      });
    }
  });

  it("withdrawn: a merged ask is the card", async () => {
    const first = await session([connect()]);
    const a = await session([connect("gmail", mergedInto(first))]);
    await q(
      `update focus_sessions set expected_outputs = $2::jsonb where id = $1`,
      [
        first,
        JSON.stringify([
          connect("gmail", {
            retiredAt: new Date().toISOString(),
            retiredReason: "withdrawn",
          }),
        ]),
      ]
    );
    await react({
      subjectType: "slot",
      subjectId: `${first}/${KEY}`,
      to: "retired",
      category: "lost",
    } as never);
    expect(isCard(await slotOf(a))).toBe(true);
  });

  it("its session ended with the ask still owed: a merged ask is the card", async () => {
    const first = await session([connect()]);
    const a = await session([connect("gmail", mergedInto(first))]);
    await q(`update focus_sessions set status = 'closed' where id = $1`, [
      first,
    ]);
    await react({
      subjectType: "focus_session",
      subjectId: first,
      to: "closed",
      category: "done",
    } as never);
    expect(isCard(await slotOf(a))).toBe(true);
  });

  it("still owed: nothing moves; a merged ask whose session ended is left alone", async () => {
    const first = await session([connect()]);
    const a = await session([connect("gmail", mergedInto(first))]);
    await recheckMergedAsks([{ sessionId: first, key: KEY }]);
    expect((await slotOf(a)).retiredReason).toBe("merged");

    await q(`update focus_sessions set status = 'closed' where id = $1`, [a]);
    await refuse(first);
    await deliver();
    expect((await slotOf(a)).retiredReason).toBe("merged");
  });
});

describe("filing: one open ask per cause, across a person's sessions", () => {
  const ask = async (o: ExpectedOutput, userId = USER) => {
    // Declared first, then handed over: as an agent does. `delegatedTo` names
    // whom the answer wakes.
    const id = await session(
      [
        {
          key: KEY,
          kind: "access",
          label: o.label,
          delegatedTo: "claude-code",
        } as ExpectedOutput,
      ],
      userId
    );
    const {
      owedSince: _s,
      delegatedTo: _d,
      ...declared
    } = o as unknown as Record<string, unknown>;
    const res = await updateFocusSession({
      sessionId: id,
      userId,
      agentUserId: AGENT,
      expectedOutputs: [
        { ...declared, unblocks: "The import" } as unknown as ExpectedOutput,
      ],
    });
    expect(res).toMatchObject({ status: "updated" });
    return { id, warnings: (res as { warnings?: string[] }).warnings ?? [] };
  };

  it("the same connection asked by two sessions is one card, and the second agent is told", async () => {
    const first = await ask(connect("gmail"));
    const second = await ask(connect("Gmail"));
    expect(isCard(await slotOf(first.id))).toBe(true);
    expect(await slotOf(second.id)).toMatchObject({
      retiredReason: "merged",
      mergedInto: { sessionId: first.id, key: KEY },
    });
    expect(second.warnings.join("\n")).toContain(`answer:${first.id}/${KEY}`);
    const owed = await listOwedSlots({
      userId: USER,
      scope: POD_WIDE,
      limit: 10,
    });
    expect(owed.map((s) => s.sessionId)).toEqual([first.id]);

    // End to end: the one answer settles both and wakes each once.
    await deliver();
    await handOver(first.id);
    await deliver();
    expect((await slotOf(second.id)).answer?.value?.type).toBe("provide");
    expect((await wokenSessions()).sort()).toEqual(
      [first.id, second.id].sort()
    );
  });

  it("the block door merges too", async () => {
    const first = await ask(connect("gmail"));
    const id = await session([
      { key: KEY, kind: "access", label: "Mailbox" } as ExpectedOutput,
    ]);
    const res = await fileAsk({
      sessionId: id,
      userId: USER,
      agentUserId: AGENT,
      expectedLabel: "Mailbox",
      blockedReason: "credential",
      why: "The import reads it",
      unblocks: "The import",
      ask: connect("gmail").ask,
    } as never);
    expect(res.status).toBe("blocked");
    expect((await slotOf(id)).mergedInto).toEqual({
      sessionId: first.id,
      key: KEY,
    });
  });

  it("the same act (one subjectKey) is one card", async () => {
    const first = await ask(act("dns:token"));
    const second = await ask(act("DNS:token"));
    expect((await slotOf(second.id)).mergedInto?.sessionId).toBe(first.id);
  });

  it.each([
    ["two services", connect("gmail"), connect("slack")],
    ["two subjects", act("dns:token"), act("dns:zone")],
    [
      "a secret",
      connect("x", {
        ask: { mode: "provide", provide: { kind: "secret", name: "KEY" } },
      }),
      connect("x", {
        ask: { mode: "provide", provide: { kind: "secret", name: "KEY" } },
      }),
    ],
    [
      "a confirm",
      act("deploy:eu", { ask: { mode: "confirm", prompt: "Deploy?" } }),
      act("deploy:eu", { ask: { mode: "confirm", prompt: "Deploy?" } }),
    ],
    [
      "a choose",
      act("deploy:eu", {
        ask: { mode: "choose", options: [{ label: "A" }, { label: "B" }] },
      }),
      act("deploy:eu", {
        ask: { mode: "choose", options: [{ label: "A" }, { label: "B" }] },
      }),
    ],
  ])("%s: two cards", async (_name, one, two) => {
    const a = await ask(one);
    const b = await ask(two);
    expect(isCard(await slotOf(a.id))).toBe(true);
    expect(isCard(await slotOf(b.id))).toBe(true);
  });

  it("another person's open ask is never joined", async () => {
    await ask(connect("gmail"), OTHER);
    expect(isCard(await slotOf((await ask(connect("gmail"))).id))).toBe(true);
  });

  it("a first ask answered while the second was being filed settles the second", async () => {
    const first = await ask(connect("gmail"));
    h.beforeWrite = async () => {
      await handOver(first.id);
      // Its move is delivered before the second ask exists: nobody to settle.
      await deliver();
    };
    const second = await ask(connect("gmail"));
    expect((await slotOf(second.id)).answer?.value?.type).toBe("provide");
    expect(
      (await wokenSessions()).filter((id) => id === second.id)
    ).toHaveLength(1);
  });

  it("one merged asker asking again leaves the others merged", async () => {
    const first = await ask(connect("gmail"));
    const a = await ask(connect("gmail"));
    const b = await ask(connect("gmail"));
    await handOver(first.id);
    await deliver();
    // a's agent asks again after the answer: a new card, only in a.
    const again = await fileAsk({
      sessionId: a.id,
      userId: USER,
      agentUserId: AGENT,
      expectedLabel: KEY,
      blockedReason: "credential",
      why: "It expired",
      unblocks: "The import",
      ask: connect("gmail").ask,
    } as never);
    expect(again.status).toBe("blocked");
    expect(isCard(await slotOf(a.id))).toBe(true);
    expect((await slotOf(b.id)).answer?.value?.type).toBe("provide");
    expect((await slotOf(first.id)).answer?.value?.type).toBe("provide");
  });
});
