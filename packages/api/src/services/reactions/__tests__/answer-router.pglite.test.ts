/**
 * THE QUESTION KINDS through the reactions engine (R5c), on one PGlite with
 * the REAL doors:
 *
 *  - an answer given through THE answer door (`answerExpectedOutput`) is owed
 *    and delivered for real (`oweEvent`, `dispatchOwed`, the one `events`
 *    row); the reactions job (`handleReactions({ eventId })`) runs the
 *    built-in rule `builtin:answer-reaches-its-question` on that fact, and
 *    the answer reaches the ONE question kind its slot is, with the fields
 *    the door wrote; a slot no kind is, or a refusal of "Choose an agent",
 *    routes nowhere; a kind REFUSED is final (`refused`), a PASSING fault
 *    fails the job so pg-boss retries it (and the retry acts), and on the
 *    last try the router gives up and tells the owner once; a real kind
 *    that acted before the fault is safe on the retry; an answer a
 *    rule relayed (a cause that does not chain) still reaches its kind; an
 *    answer corrected (or its slot retired) before its job runs acts on
 *    nothing, and the newer answer's own job carries it;
 *  - a run moved to `blocked` through THE run door (`setRunStatus`, the
 *    reaper's move) asks its person through `builtin:blocked-run-asks-you`,
 *    the move's reason as the card's why; a run claimed meanwhile asks
 *    nothing.
 *
 * Each kind's own code (`answer`) is SPIED: its own suites drive it
 * (run-blocked-ask, redispatch-on-choice, self-heal, pod-care). Captured:
 * the hand-off read and, except where a move is delivered twice, the run ask
 * door (`raiseRunAsk`, its own suite).
 */
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type Mock,
} from "vitest";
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
    asks: [] as Array<Record<string, unknown>>,
    /** Ask through the REAL run ask door instead of capturing the ask. */
    realAsk: false,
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

vi.mock("../../focus-sessions/needs-you-raised.js", async () => ({
  ...(await import("../../../__tests__/needs-you-inline.js")).needsYouInline(),
}));
vi.mock("../../../../../database/dist/client-pg.js", () => h.clientPgModule());
vi.mock("../../../../../database/src/client-pg.js", () => h.clientPgModule());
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
    // The REAL repository on this PGlite: the fact's ONE `events` row is
    // appended through it by the delivery, as on a pod.
    eventRepository: new EventRepository({
      unsafe: async (text: string, params: unknown[]) =>
        (await h.client!.query(text, params)).rows,
    }),
  };
});
vi.mock("../../../utils/permission-check.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  checkPermissionOrPropose: async () => ({ granted: true }),
}));
vi.mock(
  "../../proposals/expire-lapsed-proposals.js",
  async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    expireSessionEphemerals: async () => 0,
  })
);
vi.mock(
  "../../focus-sessions/accept-on-engagement.js",
  async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    acceptDraftOnEngagement: async () => undefined,
  })
);
vi.mock("../../focus-sessions/notify-needs-you.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  notifySessionNeedsYou: async () => false,
  settleSessionNeedsYou: async () => undefined,
}));
vi.mock("../../focus-sessions/block-guidelines.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  guidanceForBlockedSlots: async () => undefined,
}));
vi.mock(
  "../../focus-sessions/assert-output-ref-visible.js",
  async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    findUnreachableOutputRefs: async () => [],
  })
);
vi.mock("../../runs/run-ask.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../runs/run-ask.js")>();
  return {
    ...actual,
    raiseRunAsk: async (p: Parameters<typeof actual.raiseRunAsk>[0]) => {
      if (h.realAsk) return actual.raiseRunAsk(p);
      h.asks.push(p as unknown as Record<string, unknown>);
      return true;
    },
  };
});
vi.mock(
  "../../agent-dispatch/agents-for-handoff.js",
  async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    readAgentsForHandoff: async () => ({ agents: [] }),
  })
);

import { TRPCError } from "@trpc/server";
import { isOwedByYouIn } from "@synap-core/types/units";
import type { ExpectedOutput } from "@synap/playbooks";
import { runHolder, setRunStatus } from "@synap/database";
import { NotificationService } from "../../../notifications/NotificationService.js";
import {
  handleReactions,
  REACTIONS_RETRY,
} from "@synap/jobs/workers/reactions.js";
import { registerReactionEffect } from "@synap/jobs/utils/reaction-effects.js";
import { recheckAnswerReactionEffect } from "../unblock-effects.js";
import { quietRoomReactionEffect } from "../../../__tests__/quiet-room-effect.js";
import {
  ANSWER_ROUTER_REACTION_ID,
  BLOCKED_RUN_ASK_REACTION_ID,
} from "@synap/jobs/utils/reactions.js";
import { answerExpectedOutput } from "../../focus-sessions/answer-slot.js";
import { pgliteAllTablesDdl } from "../../../__tests__/pglite-ddl.js";
import { whileWritesFail } from "../../../__tests__/while-writes-fail.js";
import { registerInertProposalRules } from "../../../__tests__/inert-proposal-rules.js";
import {
  ANSWER_NOT_ACTED_NOTIFICATION_TYPE,
  AnswerNotActedYetError,
  QUESTION_KINDS,
  askReactionEffect,
  routeAnswerReactionEffect,
  type QuestionKind,
} from "../answer-router.js";
import {
  RUN_BLOCKED_SLOT_LABEL,
  runBlockedQuestion,
} from "../../runs/run-blocked-ask.js";
import { chooseAgentQuestion } from "../../agent-dispatch/redispatch-on-choice.js";
import {
  AGENT_TEMPLATE_ASK_LABEL,
  AGENT_TEMPLATE_ASK_SLOT_KIND,
  agentTemplateQuestion,
} from "../../agent-templates/self-heal.js";
import { POD_CARE_SLOT_KIND, podCareQuestion } from "../../pod-care/index.js";
import { CHOOSE_AGENT_SLOT_LABEL } from "../../playbooks/executors/external-agent-executor.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const M0502 = readFileSync(
  resolve(HERE, "../../../../../database/migrations/0502_event_outbox.sql"),
  "utf8"
);

const USER = "user-answer-router";
const ANSWERED = "focus_session.slot_answered.completed";
/** A rule that does not chain (default 4): its cause names it. */
const UNCHAINED_RULE = "builtin:stopped-run-needs-you";

const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

/** pg-boss's retry limit for these jobs, as the worker reads it off the job. */
const RETRY_LIMIT = REACTIONS_RETRY.retryLimit;
/** The job's try as pg-boss hands it out: `retryCount` retries so far. */
const tryNo = (retryCount: number) => ({
  retryCount,
  retryLimit: RETRY_LIMIT,
});

beforeAll(async () => {
  await h.init();
  await h.client!.exec(pgliteAllTablesDdl());
  await h.client!.exec(`DROP TABLE IF EXISTS "event_outbox"`);
  await h.client!.exec(M0502);
  // The unique claim of an act once per fact (0531; the DDL emits no index).
  await h.client!.exec(
    `create unique index write_receipts_claim_uq
       on write_receipts (principal, door, key, request_hash)`
  );
  // pg-boss, faked: nothing here enqueues for real.
  (globalThis as Record<string, unknown>).__synap_pg_boss__ = {
    send: async () => "job",
  };
  // The rules' effects, as apps/api registers them at boot.
  registerReactionEffect(routeAnswerReactionEffect);
  registerReactionEffect(askReactionEffect);
  // The proposal rules' effects are stubbed (`inert-proposal-rules.ts`).
  registerInertProposalRules();
  // An answer also reaches the re-check rule, as at boot.
  registerReactionEffect(recheckAnswerReactionEffect);
  registerReactionEffect(quietRoomReactionEffect);
}, 180_000);

/** Each kind's REAL code, kept before the spies replace it. */
const REAL_ANSWER = new Map(
  QUESTION_KINDS.map((k) => [k, k.answer?.bind(k)] as const)
);

/** Each kind's own code, spied (its own suite drives it). */
const spies = new Map<
  QuestionKind,
  Mock<NonNullable<QuestionKind["answer"]>>
>();

beforeEach(() => {
  h.asks.length = 0;
  h.realAsk = false;
  spies.clear();
  for (const kind of QUESTION_KINDS) {
    if (!kind.answer) continue;
    spies.set(kind, vi.spyOn(kind, "answer").mockResolvedValue(true));
  }
});

afterEach(() => {
  vi.restoreAllMocks();
});

/** An active session owing the person one slot. */
async function sessionAsking(slot: Record<string, unknown>): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into focus_sessions (id, user_id, goal, status, expected_outputs, agent_ids, metadata, created_at, updated_at, started_at)
     values ($1, $2, 'g', 'active', $3::jsonb, '{}', '{}'::jsonb, now(), now(), now())`,
    [
      id,
      USER,
      JSON.stringify([
        { owner: "human", owedSince: "2026-12-01T00:00:00.000Z", ...slot },
      ]),
    ]
  );
  return id;
}

/** Answer through THE answer door; returns the answer's owed fact id. */
async function answer(
  sessionId: string,
  label: string,
  opts: { value?: unknown; cause?: Record<string, unknown> } = {}
): Promise<string> {
  const out = await answerExpectedOutput({
    sessionId,
    userId: USER,
    expectedLabel: label,
    text: "My answer",
    messageId: null,
    ...(opts.value ? { value: opts.value as never } : {}),
    ...(opts.cause ? { cause: opts.cause as never } : {}),
  });
  expect(out.status).toBe("answered");
  const [fact] = (
    await q<{ id: string }>(
      // The newest: a slot answered twice owes two facts.
      `select id from event_outbox where subject_key = $1 and type = $2
        order by seq desc limit 1`,
      [`focus_session:${sessionId}`, ANSWERED]
    )
  ).rows;
  expect(fact, "the answer door owed its fact").toBeTruthy();
  // Delivered: its ONE events row, the one the reactions job reads.
  const [row] = (
    await q<{ n: number }>(
      `select count(*)::int as n from events where id = $1 and type = $2`,
      [fact!.id, ANSWERED]
    )
  ).rows;
  expect(row!.n).toBe(1);
  return fact!.id;
}

/** The rule log rows of one rule for one fact. */
async function logOf(reactionId: string, sourceId: string) {
  return (
    await q<{ type: string; data: Record<string, unknown> }>(
      `select type, data from events where subject_id = $1 and data->>'sourceTransitionId' = $2`,
      [reactionId, sourceId]
    )
  ).rows.map((r) => ({
    type: r.type,
    code: r.data.code,
    detail: r.data.detail,
  }));
}

const calledKinds = () =>
  [...spies.entries()]
    .filter(([, spy]) => spy.mock.calls.length > 0)
    .map(([kind]) => kind.key);

const CASES: Array<{
  name: string;
  kind: QuestionKind;
  slot: Record<string, unknown>;
  value?: unknown;
}> = [
  {
    name: "Nobody started this run",
    kind: runBlockedQuestion,
    slot: { kind: "decision", label: RUN_BLOCKED_SLOT_LABEL },
    value: { type: "confirm", confirmed: true },
  },
  {
    name: "Choose an agent",
    kind: chooseAgentQuestion,
    slot: { kind: "playbook_param", label: CHOOSE_AGENT_SLOT_LABEL },
  },
  {
    name: "Which program is each agent?",
    kind: agentTemplateQuestion,
    slot: {
      kind: AGENT_TEMPLATE_ASK_SLOT_KIND,
      label: AGENT_TEMPLATE_ASK_LABEL,
    },
    value: { type: "form", values: { "agent-1": "Claude Code" } },
  },
  {
    name: "the pod-care card",
    kind: podCareQuestion,
    slot: { kind: POD_CARE_SLOT_KIND, label: "Disk almost full" },
    value: { type: "chip", chip: { label: "Clean up", value: "clean" } },
  },
];

describe("an answer reaches the one question kind its slot is", () => {
  for (const c of CASES) {
    it(`${c.name}: routed once, with the answer the door recorded`, async () => {
      const sessionId = await sessionAsking(c.slot);
      const eventId = await answer(sessionId, c.slot.label as string, {
        value: c.value,
      });
      expect((await handleReactions({ eventId })).applied).toBe(1);

      expect(calledKinds()).toEqual([c.kind.key]);
      expect(spies.get(c.kind)!.mock.calls).toEqual([
        [
          {
            sessionId,
            expectedLabel: c.slot.label,
            kind: c.slot.kind,
            value: c.value ?? null,
            answeredBy: USER,
            answeredAt: expect.any(String),
          },
        ],
      ]);
      expect(await logOf(ANSWER_ROUTER_REACTION_ID, eventId)).toEqual([
        {
          type: "reaction.applied",
          code: "applied",
          detail: expect.any(String),
        },
      ]);
    });
  }

  it("a slot no kind is routes nowhere, and says nothing", async () => {
    const sessionId = await sessionAsking({
      kind: "document",
      label: "The go-ahead",
    });
    const eventId = await answer(sessionId, "The go-ahead");
    expect(await handleReactions({ eventId })).toEqual({
      applied: 0,
      proposed: 0,
      skipped: 0,
    });
    expect(calledKinds()).toEqual([]);
    expect(await logOf(ANSWER_ROUTER_REACTION_ID, eventId)).toEqual([]);
  });

  it("a refusal of 'Choose an agent' names no agent: nothing is re-dispatched", async () => {
    const sessionId = await sessionAsking({
      kind: "playbook_param",
      label: CHOOSE_AGENT_SLOT_LABEL,
    });
    const eventId = await answer(sessionId, CHOOSE_AGENT_SLOT_LABEL, {
      value: { type: "declined" },
    });
    expect((await handleReactions({ eventId })).applied).toBe(0);
    expect(calledKinds()).toEqual([]);
  });

  it("a kind REFUSED (a refusal code) is final: logged as not acted on, and the job does not retry it", async () => {
    spies
      .get(chooseAgentQuestion)!
      .mockRejectedValue(
        new TRPCError({ code: "FORBIDDEN", message: "not yours" })
      );
    const sessionId = await sessionAsking({
      kind: "playbook_param",
      label: CHOOSE_AGENT_SLOT_LABEL,
    });
    const eventId = await answer(sessionId, CHOOSE_AGENT_SLOT_LABEL);
    // Resolves: the job is not retried, the refusal is the answer.
    expect(await handleReactions({ eventId })).toMatchObject({
      applied: 0,
      skipped: 1,
    });
    expect(spies.get(chooseAgentQuestion)!).toHaveBeenCalledTimes(1);
    expect(await logOf(ANSWER_ROUTER_REACTION_ID, eventId)).toEqual([
      {
        type: "reaction.skipped",
        code: "refused",
        detail: expect.stringContaining("choose_agent"),
      },
    ]);
  });

  it("a PASSING fault fails the job, so pg-boss retries it; the retry acts", async () => {
    const notices = vi.spyOn(NotificationService, "create");
    spies
      .get(chooseAgentQuestion)!
      .mockRejectedValueOnce(new Error("Connection terminated unexpectedly"));
    const sessionId = await sessionAsking({
      kind: "playbook_param",
      label: CHOOSE_AGENT_SLOT_LABEL,
    });
    const eventId = await answer(sessionId, CHOOSE_AGENT_SLOT_LABEL);
    // The first try throws: pg-boss retries a failed job.
    await expect(handleReactions({ eventId }, tryNo(0))).rejects.toBeInstanceOf(
      AnswerNotActedYetError
    );
    expect(await logOf(ANSWER_ROUTER_REACTION_ID, eventId)).toEqual([
      {
        type: "reaction.skipped",
        code: "failed",
        detail: expect.stringContaining("choose_agent"),
      },
    ]);
    // pg-boss's retry: the same job again. It acts.
    expect((await handleReactions({ eventId }, tryNo(1))).applied).toBe(1);
    expect(spies.get(chooseAgentQuestion)!).toHaveBeenCalledTimes(2);
    const codes = (await logOf(ANSWER_ROUTER_REACTION_ID, eventId))
      .map((l) => l.code)
      .sort();
    expect(codes).toEqual(["applied", "failed"]);
    expect(notices).not.toHaveBeenCalled();
  });

  it("a passing fault on EVERY try: the last try gives up (refused) and the owner is told once", async () => {
    const notices = vi
      .spyOn(NotificationService, "create")
      .mockResolvedValue("notice-1");
    spies
      .get(chooseAgentQuestion)!
      .mockRejectedValue(new Error("Connection terminated unexpectedly"));
    const sessionId = await sessionAsking({
      kind: "playbook_param",
      label: CHOOSE_AGENT_SLOT_LABEL,
    });
    const eventId = await answer(sessionId, CHOOSE_AGENT_SLOT_LABEL);
    // The first try and pg-boss's retries but the last: each throws.
    for (let i = 0; i < RETRY_LIMIT; i++) {
      await expect(
        handleReactions({ eventId }, tryNo(i))
      ).rejects.toBeInstanceOf(AnswerNotActedYetError);
    }
    expect(notices).not.toHaveBeenCalled();
    // The last try: final, said, and the owner told.
    expect(
      await handleReactions({ eventId }, tryNo(RETRY_LIMIT))
    ).toMatchObject({
      applied: 0,
      skipped: 1,
    });
    const log = await logOf(ANSWER_ROUTER_REACTION_ID, eventId);
    expect(log.filter((l) => l.code === "failed")).toHaveLength(RETRY_LIMIT);
    expect(log.filter((l) => l.code === "refused")).toEqual([
      {
        type: "reaction.skipped",
        code: "refused",
        detail: expect.stringContaining(
          `after ${RETRY_LIMIT + 1} tries: choose_agent`
        ),
      },
    ]);
    expect(notices).toHaveBeenCalledTimes(1);
    expect(notices.mock.calls[0]![0]).toMatchObject({
      type: ANSWER_NOT_ACTED_NOTIFICATION_TYPE,
      userId: USER,
      sourceType: "session",
      sourceId: sessionId,
      groupKey: expect.stringContaining(sessionId),
      data: {
        expectedLabel: CHOOSE_AGENT_SLOT_LABEL,
        tries: RETRY_LIMIT + 1,
      },
    });
  });

  it("the LAST try is pg-boss's own count: tries that left no `failed` row still end refused, with one notice", async () => {
    // A try can end with no log row (the append failed, a read before the
    // apply threw, a crash or an expiry redelivered the job): only pg-boss's
    // `retryCount` says which try this is.
    const notices = vi
      .spyOn(NotificationService, "create")
      .mockResolvedValue("notice-1");
    spies
      .get(chooseAgentQuestion)!
      .mockRejectedValue(new Error("Connection terminated unexpectedly"));
    const sessionId = await sessionAsking({
      kind: "playbook_param",
      label: CHOOSE_AGENT_SLOT_LABEL,
    });
    const eventId = await answer(sessionId, CHOOSE_AGENT_SLOT_LABEL);
    // The earlier tries were spent without a row: the log is empty.
    expect(await logOf(ANSWER_ROUTER_REACTION_ID, eventId)).toEqual([]);
    // The real last try gives up: refused, said once, the owner told once.
    expect(
      await handleReactions({ eventId }, tryNo(RETRY_LIMIT))
    ).toMatchObject({ applied: 0, skipped: 1 });
    expect(await logOf(ANSWER_ROUTER_REACTION_ID, eventId)).toEqual([
      {
        type: "reaction.skipped",
        code: "refused",
        detail: expect.stringContaining(
          `after ${RETRY_LIMIT + 1} tries: choose_agent`
        ),
      },
    ]);
    expect(spies.get(chooseAgentQuestion)!).toHaveBeenCalledTimes(1);
    expect(notices).toHaveBeenCalledTimes(1);
    expect(notices.mock.calls[0]![0]).toMatchObject({
      type: ANSWER_NOT_ACTED_NOTIFICATION_TYPE,
      sourceId: sessionId,
      data: { tries: RETRY_LIMIT + 1 },
    });
  });

  it("a passing fault in the STAND-CHECK is classified too: retried, and on the last try refused with one notice", async () => {
    const notices = vi
      .spyOn(NotificationService, "create")
      .mockResolvedValue("notice-1");
    const sessionId = await sessionAsking({
      kind: "playbook_param",
      label: CHOOSE_AGENT_SLOT_LABEL,
    });
    const eventId = await answer(sessionId, CHOOSE_AGENT_SLOT_LABEL);
    // The stand-check's read of the session (`answerStillStands`) blinks.
    const db = (await h.init()) as {
      query: { focusSessions: { findFirst: (...a: unknown[]) => unknown } };
    };
    const read = vi
      .spyOn(db.query.focusSessions, "findFirst")
      .mockRejectedValue(new Error("Connection terminated unexpectedly"));
    // Not the last try: thrown, so pg-boss tries again.
    await expect(handleReactions({ eventId }, tryNo(0))).rejects.toBeInstanceOf(
      AnswerNotActedYetError
    );
    expect(notices).not.toHaveBeenCalled();
    // The last try: final, said, and the owner told once.
    expect(
      await handleReactions({ eventId }, tryNo(RETRY_LIMIT))
    ).toMatchObject({ applied: 0, skipped: 1 });
    expect(read).toHaveBeenCalledTimes(2);
    expect(calledKinds()).toEqual([]);
    expect(
      (await logOf(ANSWER_ROUTER_REACTION_ID, eventId))
        .map((l) => l.code)
        .sort()
    ).toEqual(["failed", "refused"]);
    expect(notices).toHaveBeenCalledTimes(1);
    expect(notices.mock.calls[0]![0]).toMatchObject({
      type: ANSWER_NOT_ACTED_NOTIFICATION_TYPE,
      userId: USER,
      sourceId: sessionId,
      data: { tries: RETRY_LIMIT + 1 },
    });
  });

  it("a REAL kind that acted before a passing fault is safe on the retry: the run is taken back once", async () => {
    // A blocked run of an agent: "yes" takes it back `queued` for the same
    // agent (no dispatch), a compare-and-set from `blocked`.
    const sessionId = await sessionAsking({
      kind: "decision",
      label: RUN_BLOCKED_SLOT_LABEL,
    });
    const runId = randomUUID();
    const playbookId = randomUUID();
    await q(
      `insert into playbooks (id, created_by, name, goal_template, executor, status, version, created_at, updated_at)
       values ($1, $2, 'Enrich', 'Enrich it', 'external-agent', 'active', 1, now(), now())`,
      [playbookId, USER]
    );
    await q(
      `insert into playbook_runs (id, playbook_id, session_id, executor, status, started_at, created_by, input, holder)
       values ($1, $2, $3, 'external-agent', 'blocked', now() - interval '1 hour', $4, '{}'::jsonb, $5::jsonb)`,
      [
        runId,
        playbookId,
        sessionId,
        USER,
        JSON.stringify(runHolder("agent", "agent-1")),
      ]
    );
    const real = REAL_ANSWER.get(runBlockedQuestion)!;
    const results: boolean[] = [];
    spies
      .get(runBlockedQuestion)!
      // The first try ACTS, then a passing fault hits.
      .mockImplementationOnce(async (a) => {
        results.push(await real(a));
        throw new Error("Connection terminated unexpectedly");
      })
      .mockImplementation(async (a) => {
        const r = await real(a);
        results.push(r);
        return r;
      });
    const eventId = await answer(sessionId, RUN_BLOCKED_SLOT_LABEL, {
      value: { type: "confirm", confirmed: true },
    });
    await expect(handleReactions({ eventId }, tryNo(0))).rejects.toBeInstanceOf(
      AnswerNotActedYetError
    );
    // The retry runs the kind again: it finds nothing blocked to take. It
    // is `unchanged` (no row): nothing claims an act this try did not do, and
    // the first try's `failed` row stands.
    expect(await handleReactions({ eventId }, tryNo(1))).toEqual({
      applied: 0,
      proposed: 0,
      skipped: 0,
    });
    expect(results).toEqual([true, false]);
    expect(
      (await logOf(ANSWER_ROUTER_REACTION_ID, eventId)).map((l) => l.code)
    ).toEqual(["failed"]);
    const [row] = (
      await q<{ status: string }>(
        `select status from playbook_runs where id = $1`,
        [runId]
      )
    ).rows;
    expect(row!.status).toBe("queued");
    const moves = (
      await q<{ n: number }>(
        `select count(*)::int as n from lifecycle_transition_outbox
          where transition->>'subjectId' = $1 and transition->>'to' = 'queued'`,
        [runId]
      )
    ).rows[0]!.n;
    expect(moves).toBe(1);
  });

  it("an answer corrected before its job runs acts on nothing; the correction's own job acts", async () => {
    const sessionId = await sessionAsking({
      kind: "decision",
      label: RUN_BLOCKED_SLOT_LABEL,
    });
    const first = await answer(sessionId, RUN_BLOCKED_SLOT_LABEL, {
      value: { type: "confirm", confirmed: true },
    });
    // A distinct `answeredAt`: the answer's identity.
    await new Promise((r) => setTimeout(r, 5));
    const second = await answer(sessionId, RUN_BLOCKED_SLOT_LABEL, {
      value: { type: "confirm", confirmed: false },
    });

    // The OLD job runs late (retried, reordered): it does nothing.
    expect(await handleReactions({ eventId: first })).toMatchObject({
      applied: 0,
      skipped: 1,
    });
    expect(calledKinds()).toEqual([]);
    expect(await logOf(ANSWER_ROUTER_REACTION_ID, first)).toEqual([
      {
        type: "reaction.skipped",
        code: "moved_meanwhile",
        detail: expect.stringContaining("changed or withdrawn"),
      },
    ]);

    // The correction's own job acts, with the corrected value.
    expect((await handleReactions({ eventId: second })).applied).toBe(1);
    expect(spies.get(runBlockedQuestion)!.mock.calls).toEqual([
      [
        expect.objectContaining({
          sessionId,
          value: { type: "confirm", confirmed: false },
        }),
      ],
    ]);
  });

  it("an answer whose slot was retired before its job runs acts on nothing", async () => {
    const sessionId = await sessionAsking({
      kind: "decision",
      label: RUN_BLOCKED_SLOT_LABEL,
    });
    const eventId = await answer(sessionId, RUN_BLOCKED_SLOT_LABEL, {
      value: { type: "confirm", confirmed: true },
    });
    await q(
      `update focus_sessions
          set expected_outputs = jsonb_set(expected_outputs, '{0,retiredAt}', to_jsonb(now()::text))
        where id = $1`,
      [sessionId]
    );
    expect((await handleReactions({ eventId })).applied).toBe(0);
    expect(calledKinds()).toEqual([]);
  });

  it("an answer a rule relayed (a cause that does not chain) still reaches its kind", async () => {
    const sessionId = await sessionAsking({
      kind: "decision",
      label: RUN_BLOCKED_SLOT_LABEL,
    });
    const link = randomUUID();
    const eventId = await answer(sessionId, RUN_BLOCKED_SLOT_LABEL, {
      value: { type: "confirm", confirmed: false },
      cause: {
        by: "reaction",
        reactionId: UNCHAINED_RULE,
        transitionId: link,
        chainId: link,
        depth: 1,
      },
    });
    expect((await handleReactions({ eventId })).applied).toBe(1);
    expect(calledKinds()).toEqual([runBlockedQuestion.key]);
  });
});

describe("a run nobody started asks its person (builtin:blocked-run-asks-you)", () => {
  async function queuedRun(): Promise<{ runId: string; sessionId: string }> {
    const sessionId = randomUUID();
    const runId = randomUUID();
    const playbookId = randomUUID();
    await q(
      `insert into playbooks (id, created_by, name, goal_template, executor, status, version, created_at, updated_at)
       values ($1, $2, 'Enrich', 'Enrich it', 'is-agent', 'active', 1, now(), now())`,
      [playbookId, USER]
    );
    await q(
      `insert into focus_sessions (id, user_id, goal, status, expected_outputs, agent_ids, metadata, created_at, updated_at, started_at)
       values ($1, $2, 'g', 'active', '[]'::jsonb, '{}', '{}'::jsonb, now(), now(), now())`,
      [sessionId, USER]
    );
    await q(
      `insert into playbook_runs (id, playbook_id, session_id, executor, status, started_at, created_by, input, holder)
       values ($1, $2, $3, 'is-agent', 'queued', now() - interval '1 hour', $4, '{}'::jsonb, $5::jsonb)`,
      [
        runId,
        playbookId,
        sessionId,
        USER,
        JSON.stringify(runHolder("synap_ai", null)),
      ]
    );
    return { runId, sessionId };
  }

  /** The reaper's move, through THE run door; returns the move's id. */
  async function block(runId: string, reason: string): Promise<string> {
    const { rows } = await setRunStatus(h.db as never, {
      runId,
      from: "queued",
      to: "blocked",
      actor: { kind: "system" },
      reason,
    });
    expect(rows).toHaveLength(1);
    const [move] = (
      await q<{ id: string }>(
        `select transition_id as id from lifecycle_transition_outbox
          where transition->>'subjectType' = 'playbook_run'
            and transition->>'subjectId' = $1
            and transition->>'to' = 'blocked'`,
        [runId]
      )
    ).rows;
    expect(move, "the run door owed its move").toBeTruthy();
    return move!.id;
  }

  it("asks once on the run's session, the move's reason as the card's why", async () => {
    const { runId, sessionId } = await queuedRun();
    const reason = "Nobody started this run: Synap AI did not pick it up.";
    const transitionId = await block(runId, reason);

    expect((await handleReactions({ transitionId })).applied).toBe(1);
    expect(h.asks).toHaveLength(1);
    expect(h.asks[0]).toMatchObject({
      runId,
      session: { id: sessionId, userId: USER },
      why: reason,
      slot: { label: RUN_BLOCKED_SLOT_LABEL, kind: "decision" },
    });
    expect(await logOf(BLOCKED_RUN_ASK_REACTION_ID, transitionId)).toEqual([
      { type: "reaction.applied", code: "applied", detail: expect.any(String) },
    ]);
  });

  /** What the person has: the open cards, and the questions ever asked. */
  async function questionsOf(sessionId: string) {
    const [session] = (
      await q<{ slots: ExpectedOutput[] }>(
        `select expected_outputs as slots from focus_sessions where id = $1`,
        [sessionId]
      )
    ).rows;
    const [asked] = (
      await q<{ n: number }>(
        `select count(*)::int as n from event_outbox
          where subject_key = $1 and type = 'focus_session.slot_asked.completed'`,
        [`focus_session:${sessionId}`]
      )
    ).rows;
    const slots = session!.slots.filter(
      (o) => o.label === RUN_BLOCKED_SLOT_LABEL
    );
    return {
      open: slots.filter((o) => isOwedByYouIn(o, session!.slots)).length,
      asked: asked!.n,
      answers: slots.map((o) => o.answer?.value ?? null),
    };
  }

  it("a redelivered move asks no second time, and keeps the answer given meanwhile", async () => {
    h.realAsk = true;
    const { runId, sessionId } = await queuedRun();
    const transitionId = await block(runId, "Nobody started it.");
    expect((await handleReactions({ transitionId })).applied).toBe(1);
    expect((await handleReactions({ transitionId })).applied).toBe(0);
    expect(await questionsOf(sessionId)).toEqual({
      open: 1,
      asked: 1,
      answers: [null],
    });
    // Answered, but the answer's own job still waits: the run is blocked.
    const value = {
      type: "chip",
      chip: { label: "Stop the run", value: "stop" },
    };
    await answer(sessionId, RUN_BLOCKED_SLOT_LABEL, { value });
    expect((await handleReactions({ transitionId })).applied).toBe(0);
    expect(await questionsOf(sessionId)).toMatchObject({
      open: 0,
      asked: 1,
      answers: [value],
    });
  });

  it("an ask that failed halfway fails the job, and its retry asks once", async () => {
    h.realAsk = true;
    const { runId, sessionId } = await queuedRun();
    const transitionId = await block(runId, "Nobody started it.");
    // The slot is declared, then handing it to the person fails.
    await whileWritesFail(h.client, "event_outbox", () =>
      expect(handleReactions({ transitionId }, tryNo(0))).rejects.toThrow()
    );
    expect(await questionsOf(sessionId)).toMatchObject({ open: 0, asked: 0 });
    expect((await handleReactions({ transitionId }, tryNo(1))).applied).toBe(1);
    expect(await questionsOf(sessionId)).toMatchObject({ open: 1, asked: 1 });
  });

  it("a run claimed meanwhile asks nothing", async () => {
    const { runId } = await queuedRun();
    const transitionId = await block(runId, "Nobody started it.");
    await q(`update playbook_runs set status = 'running' where id = $1`, [
      runId,
    ]);
    expect((await handleReactions({ transitionId })).applied).toBe(0);
    expect(h.asks).toEqual([]);
  });
});
