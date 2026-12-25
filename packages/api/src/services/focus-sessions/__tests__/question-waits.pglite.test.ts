/**
 * A QUESTION CLOSES ITSELF WHEN WHAT IT WAITS ON HAPPENS (plan b4e8769a A7,
 * Waits plan 0cd0e3bc §3 A7), on PGlite.
 *
 * Real: the slot door (`updateExpectedOutputsLocked`), which binds the
 * question's Wait in its transaction (`oweSlotTransitions` →
 * `bindAskWaits`); the one write door of `waits` (the 0499 migration as
 * shipped: its unique index and defaults); the Waits evaluator and its
 * reactor (`@synap/jobs` `workers/waits.ts`); THE close (`closeAskOnWait`),
 * registered as apps/api registers it; the pause door (`setSessionStatus`) for
 * an agent paused on the question's answer.
 *
 * Stubbed: the queue (`getBoss().send` is recorded and drained here by hand,
 * as the Waits suite does), the session room (`roomLine`: the line is
 * recorded, not posted) and the request's title (`proposalNeighborNames`:
 * naming is the object graph's, tested there; the line's words are tested in
 * `@synap-core/types` `ask/closed-line.test.ts`).
 *
 * A question gets its `resolvesWhen` here by the slot door directly: no agent
 * door accepts it yet (PR2 opens them), which is the point of this PR: the
 * machinery, invisible until then.
 */
import { describe, it, expect, vi, beforeAll, beforeEach } from "vitest";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
  sent: [] as Array<{ queue: string; data: unknown; options: unknown }>,
  lines: [] as Array<{ sessionId: string; content: string; key: string }>,
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const schema = await import("@synap/database/schema");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  return {
    ...actual,
    db: drizzle(client, { schema }),
    readPodAiAvailability: async () => ({
      availability: undefined,
      sync: null,
    }),
    EventRepository: class {
      async append() {
        return {};
      }
    },
  };
});

vi.mock("@synap/events", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    getBoss: () => ({
      send: async (queue: string, data: unknown, options: unknown) => {
        h.sent.push({ queue, data, options });
        return "job";
      },
    }),
    dispatchLifecycleTransition: vi.fn(async () => true),
    emitSideEffects: vi.fn(async () => undefined),
    registerReactor: vi.fn(),
  };
});

vi.mock("../../playbooks/stage-child.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  roomLine: async (
    session: { id: string },
    content: string,
    key: string
  ): Promise<string> => {
    h.lines.push({ sessionId: session.id, content, key });
    return "message";
  },
}));

vi.mock("../../object-graph/graph-service.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  proposalNeighborNames: async (rows: Array<{ id: string }>) =>
    new Map(rows.map((r) => [r.id, "Publish the March post"])),
}));

import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
import {
  events,
  focusSessions,
  eventOutbox,
  lifecycleTransitionOutbox,
  projectTracks,
  projects,
  proposals,
  users,
  messages,
} from "@synap/database/schema";
import { db, registerWaitScheduler, setSessionStatus } from "@synap/database";
import type { AnyTransitionPayload } from "@synap-core/types/lifecycle";
import { MAX_AUTOMATION_CHAIN_DEPTH } from "@synap-core/types/automations";
import { ASK_LAPSE_DAYS } from "@synap-core/types/ask/envelope";
import type { ExpectedOutput } from "@synap/playbooks";
import {
  WAITS_QUEUE,
  evaluateWait,
  handleWaits,
  registerAskCloser,
  scheduleWaitDueJobs,
  waitsReactor,
  type WaitsJobData,
} from "@synap/jobs/workers/waits.js";
import { updateExpectedOutputsLocked } from "../delegate-output.js";
import { closeAskOnWait, questionWords } from "../close-ask.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const M0499 = readFileSync(
  join(HERE, "../../../../../database/migrations/0499_waits.sql"),
  "utf8"
);

const BASIC =
  /^(text|uuid|jsonb|json|boolean|integer|bigint|real|numeric|timestamp|date|varchar|double precision|smallint)/;

function ddlFor(table: PgTable): string {
  const cfg = getTableConfig(table);
  const cols = cfg.columns.map((c) => {
    const t = c.getSQLType();
    const type = BASIC.test(t) ? t.replace(/\(.*\)/, "") : "text";
    const def =
      type.startsWith("timestamp") && c.hasDefault ? " default now()" : "";
    return `"${c.name}" ${type}${c.primary ? " primary key" : ""}${def}`;
  });
  return `create table "${cfg.name}" (${cols.join(", ")});`;
}

/** A minute the sweeper may run on (it sweeps on every tick now). */
const WAITS_SWEEP_MINUTE = 7;

const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);
const USER = "u1";
const AGENT = { kind: "agent" as const, userId: USER, agentUserId: "a1" };
const DAY = 86_400_000;
const KEY = "validate";
const QUESTION = "Validate the March post?";

interface WaitRow {
  id: string;
  user_id: string;
  subject_type: string;
  subject_id: string;
  until_ref: string;
  then: { kind: string; params?: Record<string, unknown> };
  on_lapse: { kind: string; params?: Record<string, unknown> } | null;
  lapses_at: string | null;
  since: string;
  state: string;
  outcome_code: string | null;
  origin: string;
}

const askWaitsOf = async (sessionId: string) =>
  (
    await q<WaitRow>(
      `select * from waits where origin = 'ask' and subject_id like $1 order by created_at, id`,
      [`${sessionId}/%`]
    )
  ).rows;
/**
 * A Wait's history, as OWED (`WAIT_FACT_DOOR`, delivery "log", registered
 * when @synap/events loads): its facts sit in the outbox until the sweeper
 * appends their `events` rows, which this suite does not run.
 */
const waitEvents = async (waitId: string) =>
  (
    await q<{ type: string }>(
      `select type from event_outbox where subject_key = $1 order by created_at`,
      [`wait:${waitId}`]
    )
  ).rows.map((r) => r.type);
const slotOf = async (sessionId: string, key = KEY) => {
  const [row] = (
    await q<{ expected_outputs: ExpectedOutput[] }>(
      `select expected_outputs from focus_sessions where id = $1`,
      [sessionId]
    )
  ).rows;
  return row!.expected_outputs.find((o) => o.key === key)!;
};
const statusOf = async (id: string) =>
  (
    await q<{ status: string }>(
      `select status from focus_sessions where id = $1`,
      [id]
    )
  ).rows[0]!.status;
/** The latest move of one slot (`<session>/<key>`), off the transition log. */
const lastSlotMove = async (sessionId: string, key = KEY) =>
  (
    await q<{ transition: AnyTransitionPayload }>(
      `select transition from lifecycle_transition_outbox
        where transition->>'subjectType' = 'slot' and transition->>'subjectId' = $1
        order by (transition->>'recordedAt') desc, created_at desc limit 1`,
      [`${sessionId}/${key}`]
    )
  ).rows[0]?.transition;

/** A session of the person's, with one declared slot the agent owes. */
async function session(status = "active"): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into focus_sessions (id, user_id, goal, status, channel_id, expected_outputs, updated_at)
     values ($1, $2, 'g', $3, $4, $5::jsonb, now())`,
    [
      id,
      USER,
      status,
      randomUUID(),
      JSON.stringify([{ key: KEY, label: QUESTION, kind: "decision" }]),
    ]
  );
  return id;
}

async function proposal(sessionId: string, status = "pending") {
  const id = randomUUID();
  await q(
    `insert into proposals (id, target_type, target_id, proposal_type, data, status, session_id, created_at, updated_at)
     values ($1, 'entity', 'e1', 'create', '{}'::jsonb, $2, $3, now(), now())`,
    [id, status, sessionId]
  );
  return id;
}

/**
 * The agent hands the slot to the person as a question that closes when
 * `resolvesWhen` happens: THE slot door, as every ask door writes.
 */
async function ask(
  sessionId: string,
  resolvesWhen: { moves: string; to?: string },
  owedSince = new Date().toISOString()
) {
  const ok = await updateExpectedOutputsLocked(
    sessionId,
    (current) =>
      current.map((o) =>
        o.key === KEY
          ? {
              ...o,
              owner: "human",
              blockedReason: "decision",
              ask: { mode: "confirm", prompt: QUESTION },
              resolvesWhen,
              owedSince,
            }
          : o
      ) as ExpectedOutput[],
    { actor: AGENT }
  );
  expect(ok).toBe(true);
}

/** The fan-out the outbox makes of a move: the reactor, as dispatch calls it. */
async function deliver(t: AnyTransitionPayload): Promise<void> {
  await waitsReactor.handler(
    {
      subjectType: t.subjectType,
      subjectId: t.subjectId,
      action: "transition",
      eventId: t.transitionId,
      ...(t.cause ? { cause: t.cause } : {}),
      data: t as unknown as Record<string, unknown>,
    } as never,
    {
      boss: {
        send: async (queue: string, data: unknown, options: unknown) => {
          h.sent.push({ queue, data, options });
          return "job";
        },
      },
    } as never
  );
}

/** A proposal's decision, as its door records it, delivered. */
async function decide(
  proposalId: string,
  to: "approved" | "rejected",
  cause?: AnyTransitionPayload["cause"]
) {
  await q(`update proposals set status = $2 where id = $1`, [proposalId, to]);
  const decided = {
    transitionId: randomUUID(),
    subjectType: "proposal",
    subjectId: proposalId,
    to,
    category: to === "approved" ? "done" : "lost",
    ...(cause ? { cause } : {}),
  } as unknown as AnyTransitionPayload;
  await deliver(decided);
  return decided;
}

/** Run every queued Waits job (and what they queue), as the worker would. */
async function drain(now = new Date()): Promise<string[]> {
  const out: string[] = [];
  for (let i = 0; i < 500; i++) {
    const next = h.sent.findIndex((s) => s.queue === WAITS_QUEUE);
    if (next < 0) return out;
    const [job] = h.sent.splice(next, 1);
    const r = await handleWaits(job!.data as WaitsJobData, now);
    if (typeof r === "string") out.push(r);
  }
  throw new Error("drain: the Waits queue never emptied");
}

function offSweep(d: Date): Date {
  if (d.getUTCMinutes() % 10 === WAITS_SWEEP_MINUTE) {
    d.setUTCMinutes(d.getUTCMinutes() + 1);
  }
  return d;
}

beforeAll(async () => {
  for (const t of [
    events,
    focusSessions,
    lifecycleTransitionOutbox,
    // The room projector reads the room's cards before it says a close.
    messages,
    // The outbox a Wait change owes its fact into (`WAIT_FACT_DOOR`).
    eventOutbox,
    projects,
    projectTracks,
    proposals,
    users,
  ]) {
    await h.client!.exec(ddlFor(t as unknown as PgTable));
  }
  await h.client!.exec(M0499);
  await q(
    `insert into users (id, email, locale, timezone) values ($1, 'p@example.com', 'en', 'Europe/Paris')`,
    [USER]
  );
}, 120_000);

beforeEach(() => {
  h.sent = [];
  h.lines = [];
  registerAskCloser((executor, input) => closeAskOnWait(executor, input));
});

describe("a question with resolvesWhen writes its Wait (the slot door)", () => {
  it("one Wait, in the slot write's transaction: the slot is its subject, close_ask its effect, back to the agent after ASK_LAPSE_DAYS", async () => {
    const s = await session();
    const p = await proposal(s);
    const owedSince = new Date().toISOString();
    await ask(s, { moves: `proposal:${p}` }, owedSince);
    const waits = await askWaitsOf(s);
    expect(waits).toHaveLength(1);
    expect(waits[0]).toMatchObject({
      user_id: USER,
      subject_type: "slot",
      subject_id: `${s}/${KEY}`,
      until_ref: `proposal:${p}`,
      then: { kind: "close_ask", params: { reason: "resolved" } },
      on_lapse: { kind: "close_ask", params: { reason: "lapsed" } },
      state: "waiting",
      origin: "ask",
    });
    expect(new Date(waits[0]!.since).toISOString()).toBe(owedSince);
    // ASK_LAPSE_DAYS from the later of owedSince and the Wait's birth.
    const lapse = new Date(waits[0]!.lapses_at!).getTime();
    expect(lapse).toBeGreaterThanOrEqual(
      Date.parse(owedSince) + ASK_LAPSE_DAYS * DAY
    );
    expect(lapse).toBeLessThanOrEqual(Date.now() + ASK_LAPSE_DAYS * DAY);
    expect(await waitEvents(waits[0]!.id)).toEqual(["wait.created"]);

    // Writing the same question again makes no second Wait.
    await ask(s, { moves: `proposal:${p}` }, owedSince);
    expect(await askWaitsOf(s)).toHaveLength(1);
  });

  it("a question with no resolvesWhen writes no Wait", async () => {
    const s = await session();
    await updateExpectedOutputsLocked(
      s,
      (current) =>
        current.map((o) =>
          o.key === KEY
            ? { ...o, owner: "human", blockedReason: "decision" }
            : o
        ) as ExpectedOutput[],
      { actor: AGENT }
    );
    expect(await askWaitsOf(s)).toEqual([]);
  });
});

describe("it closes itself when what it waits on happens", () => {
  it("the request is approved: the question is retired 'resolved' with its receipt, no answer written, caused by the Wait, one plain room line", async () => {
    const s = await session();
    const p = await proposal(s);
    await ask(s, { moves: `proposal:${p}` });
    // Its birth check: nothing has happened yet.
    await deliver((await lastSlotMove(s))!);
    expect(await drain()).toEqual(["waiting"]);
    expect(h.lines).toEqual([]);

    const decided = await decide(p, "approved");
    expect(await drain()).toEqual(["fired"]);

    const [wait] = await askWaitsOf(s);
    expect(wait).toMatchObject({ state: "fired", outcome_code: "met" });
    expect(await waitEvents(wait!.id)).toEqual(["wait.created", "wait.fired"]);

    const slot = await slotOf(s);
    expect(slot).toMatchObject({
      retiredReason: "resolved",
      resolvedBy: {
        ref: `proposal:${p}`,
        eventId: decided.transitionId,
        waitId: wait!.id,
        to: "approved",
      },
    });
    expect(slot.answer).toBeUndefined();
    expect(typeof slot.retiredAt).toBe("string");

    // The slot's own move (owed → retired) carries the fire's cause: the why.
    const move = await lastSlotMove(s);
    expect(move).toMatchObject({ from: "owed", to: "retired" });
    expect(move!.cause).toMatchObject({
      by: "wait",
      waitId: wait!.id,
      transitionId: decided.transitionId,
      depth: 1,
    });

    // One line in the room, in plain words: the question, what happened, when.
    expect(h.lines).toHaveLength(1);
    expect(h.lines[0]!.sessionId).toBe(s);
    expect(h.lines[0]!.content).toMatch(
      /^“Validate the March post\?” closed on its own: the request “Publish the March post” was approved at \d{2}:\d{2}\.$/
    );
    expect(h.lines[0]!.content).not.toContain(p);
    // The room projector posts it, keyed by the closed cycle, so a
    // redelivery never posts it twice.
    expect(h.lines[0]!.key).toBe(
      `ask-closed:${s}:${slot.key}:${slot.owedSince}`
    );
  });

  it("a refusal closes it too, and says so", async () => {
    const s = await session();
    const p = await proposal(s);
    await ask(s, { moves: `proposal:${p}` });
    await decide(p, "rejected");
    expect(await drain()).toEqual(["fired"]);
    expect(await slotOf(s)).toMatchObject({
      retiredReason: "resolved",
      resolvedBy: { to: "rejected" },
    });
    expect(h.lines[0]!.content).toContain("was refused at");
  });

  it("birth: the request was already approved when the question was filed — its move into 'owed' closes it at once", async () => {
    const s = await session();
    const p = await proposal(s, "approved");
    await ask(s, { moves: `proposal:${p}` });
    await deliver((await lastSlotMove(s))!);
    expect(await drain()).toEqual(["fired"]);
    expect(await slotOf(s)).toMatchObject({ retiredReason: "resolved" });
  });

  it("an agent paused on the question's answer resumes when it closes (a retired slot ends an `answer:` wait)", async () => {
    const s = await session();
    const p = await proposal(s);
    await ask(s, { moves: `proposal:${p}` });
    const asker = await session();
    const { transitions } = await setSessionStatus(db, {
      sessionId: asker,
      from: "active",
      to: "paused",
      actor: AGENT,
      hold: { on: "thing", until: { moves: `answer:${s}/${KEY}` } },
    });
    await deliver(transitions[0]!);
    expect(await drain()).toEqual(["waiting"]);

    await decide(p, "approved");
    expect(await drain()).toEqual(["fired"]);
    // The close's own move (owed → retired) wakes the waits on its answer.
    await deliver((await lastSlotMove(s))!);
    expect(await drain()).toEqual(["fired"]);
    expect(await statusOf(asker)).toBe("active");
  });
});

describe("the guards", () => {
  it("answered first: the person's answer ends the Wait (superseded) in the answer's own write; the later decision closes nothing", async () => {
    const s = await session();
    const p = await proposal(s);
    await ask(s, { moves: `proposal:${p}` });
    await updateExpectedOutputsLocked(
      s,
      (current) =>
        current.map((o) => {
          if (o.key !== KEY) return o;
          const { owner: _o, ...rest } = o;
          return {
            ...rest,
            answer: {
              text: "Yes",
              answeredBy: USER,
              answeredAt: new Date().toISOString(),
            },
          };
        }) as ExpectedOutput[],
      { actor: { kind: "human", userId: USER } }
    );
    const [wait] = await askWaitsOf(s);
    expect(wait).toMatchObject({
      state: "superseded",
      outcome_code: "answered_first",
    });
    await decide(p, "approved");
    expect(await drain()).toEqual([]);
    const slot = await slotOf(s);
    expect(slot.retiredReason).toBeUndefined();
    expect(slot.answer).toMatchObject({ text: "Yes" });
    expect(h.lines).toEqual([]);
  });

  it("withdrawn by its asker: the Wait is cancelled (question_closed)", async () => {
    const s = await session();
    const p = await proposal(s);
    await ask(s, { moves: `proposal:${p}` });
    await updateExpectedOutputsLocked(
      s,
      (current) =>
        current.map((o) =>
          o.key === KEY
            ? {
                ...o,
                retiredAt: new Date().toISOString(),
                retiredReason: "withdrawn",
              }
            : o
        ) as ExpectedOutput[],
      { actor: AGENT }
    );
    expect((await askWaitsOf(s))[0]).toMatchObject({
      state: "cancelled",
      outcome_code: "question_closed",
    });
  });

  it("another resolvesWhen: the old Wait is cancelled (question_changed), the new one waits", async () => {
    const s = await session();
    const a = await proposal(s);
    const b = await proposal(s);
    await ask(s, { moves: `proposal:${a}` });
    await ask(s, { moves: `proposal:${b}` });
    const waits = await askWaitsOf(s);
    expect(waits.map((w) => [w.until_ref, w.state, w.outcome_code])).toEqual([
      [`proposal:${a}`, "cancelled", "question_changed"],
      [`proposal:${b}`, "waiting", null],
    ]);
    await decide(a, "approved");
    expect(await drain()).toEqual([]);
    expect((await slotOf(s)).retiredReason).toBeUndefined();
  });

  it("a question changed outside the slot door (a raw write) is caught by the evaluator, never closed", async () => {
    const s = await session();
    const p = await proposal(s);
    await ask(s, { moves: `proposal:${p}` });
    const slot = await slotOf(s);
    const { owner: _o, ...handedBack } = slot;
    await q(`update focus_sessions set expected_outputs = $2 where id = $1`, [
      s,
      JSON.stringify([handedBack]),
    ]);
    await decide(p, "approved");
    expect(await drain()).toEqual(["cancelled"]);
    expect((await askWaitsOf(s))[0]).toMatchObject({
      state: "cancelled",
      outcome_code: "question_closed",
    });
    expect((await slotOf(s)).retiredReason).toBeUndefined();
  });

  it("depth: a decision at the chain's cap ENDS the Wait (superseded, chain_depth); the question stays the person's", async () => {
    const s = await session();
    const p = await proposal(s);
    await ask(s, { moves: `proposal:${p}` });
    await decide(p, "approved", {
      by: "reaction",
      reactionId: "r",
      transitionId: "t-deep",
      chainId: "deep",
      depth: MAX_AUTOMATION_CHAIN_DEPTH,
    } as AnyTransitionPayload["cause"]);
    expect(await drain()).toEqual(["chain_depth"]);
    expect((await askWaitsOf(s))[0]).toMatchObject({
      state: "superseded",
      outcome_code: "chain_depth",
    });
    expect((await slotOf(s)).retiredReason).toBeUndefined();
  });

  it("no close registered (a process that did not fill the slot): the Wait stays waiting, the question stays, logged effect_unavailable", async () => {
    registerAskCloser(null);
    const s = await session();
    const p = await proposal(s);
    await ask(s, { moves: `proposal:${p}` });
    await decide(p, "approved");
    expect(await drain()).toEqual(["effect_unavailable"]);
    expect((await askWaitsOf(s))[0]).toMatchObject({ state: "waiting" });
    expect((await slotOf(s)).retiredReason).toBeUndefined();

    // Filled again, the safety net closes it.
    registerAskCloser((executor, input) => closeAskOnWait(executor, input));
    const sweep = new Date();
    sweep.setUTCMinutes(WAITS_SWEEP_MINUTE);
    await handleWaits({}, sweep);
    expect(await drain(sweep)).toContain("fired");
    expect((await slotOf(s)).retiredReason).toBe("resolved");
  });

  it("redelivery: the same decision delivered twice closes the question once", async () => {
    const s = await session();
    const p = await proposal(s);
    await ask(s, { moves: `proposal:${p}` });
    const decided = await decide(p, "approved");
    await deliver(decided);
    expect(await drain()).toEqual(["fired", "ended"]);
    expect(h.lines).toHaveLength(1);
  });
});

describe("the lapse (plan W4: back to the agent)", () => {
  it("nobody answered by its lapse: retired 'lapsed', unanswered, one room line", async () => {
    const s = await session();
    const p = await proposal(s);
    await ask(s, { moves: `proposal:${p}` });
    // ASK_LAPSE_DAYS + 1 later.
    const tick = offSweep(new Date(Date.now() + (ASK_LAPSE_DAYS + 1) * DAY));
    await handleWaits({}, tick);
    expect(await drain(tick)).toContain("lapsed");
    expect((await askWaitsOf(s))[0]).toMatchObject({
      state: "lapsed",
      outcome_code: "lapsed",
    });
    const slot = await slotOf(s);
    expect(slot).toMatchObject({ retiredReason: "lapsed" });
    expect(slot.answer).toBeUndefined();
    expect(slot.resolvedBy).toBeUndefined();
    expect(
      h.lines.filter((l) => l.sessionId === s).map((l) => l.content)
    ).toEqual([
      `“${QUESTION}” went back to the agent: nobody answered it in ${ASK_LAPSE_DAYS + 1} days.`,
    ]);
  });

  it("its lapse has its own job at its time: it lapses there with no sweeper tick", async () => {
    registerWaitScheduler(scheduleWaitDueJobs);
    try {
      const s = await session();
      const p = await proposal(s);
      h.sent = [];
      await ask(s, { moves: `proposal:${p}` });
      const lapseJobs = h.sent.filter(
        (x) =>
          x.queue === WAITS_QUEUE &&
          (x.data as { why?: string }).why === "lapse"
      );
      expect(lapseJobs).toHaveLength(1);
      const startAfter = (lapseJobs[0]!.options as { startAfter: Date })
        .startAfter;
      expect(startAfter).toBeInstanceOf(Date);
      expect(startAfter.getTime()).toBeGreaterThan(Date.now());
      h.sent = [];
      // The queue runs that one job when it is due: nothing else ran.
      const r = await handleWaits(
        lapseJobs[0]!.data as WaitsJobData,
        new Date(startAfter.getTime() + 1_000)
      );
      expect(r).toBe("lapsed");
      expect((await askWaitsOf(s))[0]).toMatchObject({ state: "lapsed" });
    } finally {
      registerWaitScheduler(null);
    }
  });

  it("not lapsed yet: the tick leaves it waiting", async () => {
    const s = await session();
    const p = await proposal(s);
    await ask(s, { moves: `proposal:${p}` });
    const tick = offSweep(new Date());
    await handleWaits({}, tick);
    await drain(tick);
    expect((await askWaitsOf(s))[0]).toMatchObject({ state: "waiting" });
  });
});

/** A proposal's decision AS ITS DOOR RECORDS IT (on the transition log), not delivered. */
async function recordDecision(
  proposalId: string,
  to: "approved" | "rejected",
  at: Date
): Promise<string> {
  const transitionId = randomUUID();
  await q(`update proposals set status = $2 where id = $1`, [proposalId, to]);
  await q(
    `insert into lifecycle_transition_outbox (transition_id, transition, created_at) values ($1, $2::jsonb, $3)`,
    [
      transitionId,
      JSON.stringify({
        transitionId,
        subjectType: "proposal",
        subjectId: proposalId,
        from: "pending",
        to,
        category: to === "approved" ? "done" : "lost",
        recordedAt: at.toISOString(),
      }),
      at.toISOString(),
    ]
  );
  return transitionId;
}

describe("the receipt names the fact, never the question (review of #1885)", () => {
  it("the line says when the request was DECIDED, not when the close ran (safety net, days later)", async () => {
    // Decided on Monday 09:15 UTC (10:15 in Paris), the question filed today.
    const monday = new Date(Date.now() - 2 * DAY);
    monday.setUTCHours(9, 15, 0, 0);
    const s = await session();
    const p = await proposal(s);
    const decision = await recordDecision(p, "approved", monday);
    await ask(s, { moves: `proposal:${p}` });
    // No fan-out reached it: the minute tick's safety net closes it.
    const sweep = new Date();
    sweep.setUTCMinutes(WAITS_SWEEP_MINUTE);
    await handleWaits({}, sweep);
    expect(await drain(sweep)).toContain("fired");
    const slot = await slotOf(s);
    expect(slot.resolvedBy).toMatchObject({
      ref: `proposal:${p}`,
      eventId: decision,
      at: monday.toISOString(),
      to: "approved",
    });
    // When it closed is the slot's own receipt, not the line's time.
    expect(slot.retiredAt).not.toBe(monday.toISOString());
    const line = h.lines.find((l) => l.sessionId === s)!.content;
    expect(line).toContain("was approved");
    expect(line).toContain("10:15");
  });

  it("birth: the receipt and the cause name the decision, never the question's own move into 'owed'", async () => {
    const s = await session();
    const p = await proposal(s);
    const decision = await recordDecision(
      p,
      "approved",
      new Date(Date.now() - DAY)
    );
    await ask(s, { moves: `proposal:${p}` });
    const birth = (await lastSlotMove(s))!;
    await deliver(birth);
    expect(await drain()).toEqual(["fired"]);
    const slot = await slotOf(s);
    expect(slot.resolvedBy!.eventId).toBe(decision);
    expect(slot.resolvedBy!.eventId).not.toBe(birth.transitionId);
    const move = await lastSlotMove(s);
    expect(move).toMatchObject({ from: "owed", to: "retired" });
    expect(move!.cause).toMatchObject({ by: "wait", transitionId: decision });
  });

  it("birth with no recorded decision: eventId stays null (never the question's birth), ref and to kept", async () => {
    const s = await session();
    const p = await proposal(s, "approved");
    await ask(s, { moves: `proposal:${p}` });
    const birth = (await lastSlotMove(s))!;
    await deliver(birth);
    expect(await drain()).toEqual(["fired"]);
    const slot = await slotOf(s);
    expect(slot.resolvedBy).toMatchObject({
      ref: `proposal:${p}`,
      eventId: null,
      to: "approved",
    });
    const move = await lastSlotMove(s);
    expect(move!.cause!.transitionId).not.toBe(birth.transitionId);
  });

  it("race: the person answers between the unlocked read and the locked fire — exactly one outcome, the answer", async () => {
    const s = await session();
    const p = await proposal(s);
    await ask(s, { moves: `proposal:${p}` });
    await q(`update proposals set status = 'approved' where id = $1`, [p]);
    const [wait] = await askWaitsOf(s);
    const outcome = await evaluateWait(
      { waitId: wait!.id, eventId: null, why: "sweep" },
      new Date(),
      {
        // The answer lands in between, by a write that does not pass the slot
        // door (the evaluator's locked re-read is then the only guard).
        beforeFire: async () => {
          const slots = (
            await q<{ expected_outputs: ExpectedOutput[] }>(
              `select expected_outputs from focus_sessions where id = $1`,
              [s]
            )
          ).rows[0]!.expected_outputs.map((o) => {
            if (o.key !== KEY) return o;
            const { owner: _o, ...rest } = o;
            return {
              ...rest,
              answer: {
                text: "Yes",
                answeredBy: USER,
                answeredAt: new Date().toISOString(),
              },
            };
          });
          await q(
            `update focus_sessions set expected_outputs = $2::jsonb where id = $1`,
            [s, JSON.stringify(slots)]
          );
        },
      }
    );
    expect(outcome).toBe("superseded");
    expect((await askWaitsOf(s))[0]).toMatchObject({
      state: "superseded",
      outcome_code: "answered_first",
    });
    const slot = await slotOf(s);
    expect(slot.retiredReason).toBeUndefined();
    expect(slot.resolvedBy).toBeUndefined();
    expect(slot.answer).toMatchObject({ text: "Yes" });
    expect(h.lines).toEqual([]);
  });
});

describe("the line names the question (questionWords)", () => {
  it("its label, else its ask's prompt shortened, never empty quotes", () => {
    expect(questionWords({ label: " Ship it? " } as ExpectedOutput)).toBe(
      "Ship it?"
    );
    expect(
      questionWords({
        label: "",
        ask: { mode: "confirm", prompt: "Publish the post today?" },
      } as ExpectedOutput)
    ).toBe("Publish the post today?");
    const long = questionWords({
      label: "",
      ask: { mode: "confirm", prompt: "x".repeat(200) },
    } as ExpectedOutput);
    expect(long.length).toBeLessThanOrEqual(80);
    expect(long.endsWith("…")).toBe(true);
    expect(questionWords({ label: "" } as ExpectedOutput)).not.toBe("");
  });
});

describe("every question lapses through a Wait (plan A6)", () => {
  /** A question with an ask and NO resolvesWhen: THE slot door. */
  async function askPlain(sessionId: string, owedSince: string) {
    const ok = await updateExpectedOutputsLocked(
      sessionId,
      (current) =>
        current.map((o) =>
          o.key === KEY
            ? {
                ...o,
                owner: "human",
                blockedReason: "decision",
                ask: { mode: "confirm", prompt: QUESTION },
                owedSince,
              }
            : o
        ) as ExpectedOutput[],
      { actor: AGENT }
    );
    expect(ok).toBe(true);
  }

  it("a question with no resolvesWhen gets one Wait, on its own answer, that only lapses", async () => {
    const s = await session();
    const owedSince = new Date().toISOString();
    await askPlain(s, owedSince);
    const waits = await askWaitsOf(s);
    expect(waits).toHaveLength(1);
    expect(waits[0]).toMatchObject({
      subject_id: `${s}/${KEY}`,
      until_ref: `answer:${s}/${KEY}`,
      on_lapse: { kind: "close_ask", params: { reason: "lapsed" } },
      state: "waiting",
      origin: "ask",
    });
    // ASK_LAPSE_DAYS from the later of owedSince and the Wait's birth.
    const lapse = new Date(waits[0]!.lapses_at!).getTime();
    expect(lapse).toBeGreaterThanOrEqual(
      Date.parse(owedSince) + ASK_LAPSE_DAYS * DAY
    );
    expect(lapse).toBeLessThanOrEqual(Date.now() + ASK_LAPSE_DAYS * DAY);
    // Its birth check finds nothing to do: it waits.
    await deliver((await lastSlotMove(s))!);
    expect(await drain()).toEqual(["waiting"]);
  });

  it("answered: the answer's own write ends it (superseded), nothing is closed", async () => {
    const s = await session();
    await askPlain(s, new Date().toISOString());
    await updateExpectedOutputsLocked(
      s,
      (current) =>
        current.map((o) => {
          if (o.key !== KEY) return o;
          const { owner: _o, ...rest } = o;
          return {
            ...rest,
            answer: {
              text: "Yes",
              answeredBy: USER,
              answeredAt: new Date().toISOString(),
            },
          };
        }) as ExpectedOutput[],
      { actor: { kind: "human", userId: USER } }
    );
    expect((await askWaitsOf(s))[0]).toMatchObject({
      state: "superseded",
      outcome_code: "answered_first",
    });
    expect((await slotOf(s)).retiredReason).toBeUndefined();
    expect(h.lines).toEqual([]);
  });

  it("nobody answered it in ASK_LAPSE_DAYS: back to the agent, retired 'lapsed', one room line", async () => {
    const s = await session();
    await askPlain(s, new Date().toISOString());
    // ASK_LAPSE_DAYS + 2 later.
    const tick = offSweep(new Date(Date.now() + (ASK_LAPSE_DAYS + 2) * DAY));
    await handleWaits({}, tick);
    expect(await drain(tick)).toContain("lapsed");
    const [wait] = await askWaitsOf(s);
    expect(wait).toMatchObject({ state: "lapsed", outcome_code: "lapsed" });
    const slot = await slotOf(s);
    expect(slot).toMatchObject({ retiredReason: "lapsed" });
    expect(slot.answer).toBeUndefined();
    expect(slot.resolvedBy).toBeUndefined();
    expect(h.lines.map((l) => l.content)).toContain(
      `“${QUESTION}” went back to the agent: nobody answered it in ${ASK_LAPSE_DAYS + 2} days.`
    );
  });

  it("a question owed 30 days, given its Wait today, does not lapse before today + ASK_LAPSE_DAYS", async () => {
    const s = await session();
    await askPlain(s, new Date(Date.now() - 30 * DAY).toISOString());
    const [wait] = await askWaitsOf(s);
    expect(new Date(wait!.lapses_at!).getTime()).toBeGreaterThanOrEqual(
      Date.now() - 60_000 + ASK_LAPSE_DAYS * DAY
    );
    // The tick right after deploy, and one day short of the lapse: it stays.
    for (const ahead of [0, ASK_LAPSE_DAYS - 1]) {
      const tick = offSweep(new Date(Date.now() + ahead * DAY));
      await handleWaits({}, tick);
      await drain(tick);
      expect((await askWaitsOf(s))[0]).toMatchObject({ state: "waiting" });
      expect((await slotOf(s)).retiredReason).toBeUndefined();
    }
    // Past it, it goes back to the agent, unanswered (never an answer taken).
    const late = offSweep(new Date(Date.now() + (ASK_LAPSE_DAYS + 1) * DAY));
    await handleWaits({}, late);
    await drain(late);
    const slot = await slotOf(s);
    expect(slot.retiredReason).toBe("lapsed");
    expect(slot.answer).toBeUndefined();
  });

  it("its session ends with the question kept owed: nothing 'resolves' it, only the lapse can end it", async () => {
    const s = await session();
    await askPlain(s, new Date().toISOString());
    // `closed` is a terminal status: an `answer:` read of its slot says
    // "ended", which a question's own lapse-only Wait must not take as met.
    await q(`update focus_sessions set status = 'closed' where id = $1`, [s]);
    await deliver({
      transitionId: randomUUID(),
      subjectType: "focus_session",
      subjectId: s,
      to: "closed",
      category: "done",
    } as unknown as AnyTransitionPayload);
    expect(await drain()).toEqual(["waiting"]);
    expect((await askWaitsOf(s))[0]).toMatchObject({ state: "waiting" });
    const slot = await slotOf(s);
    expect(slot.retiredReason).toBeUndefined();
    expect(slot.resolvedBy).toBeUndefined();
  });

  it("given a resolvesWhen later, the lapse-only Wait gives way to it (one Wait per question)", async () => {
    const s = await session();
    const p = await proposal(s);
    await askPlain(s, new Date().toISOString());
    await ask(s, { moves: `proposal:${p}` });
    const waits = await askWaitsOf(s);
    expect(waits.map((w) => [w.until_ref, w.state, w.outcome_code])).toEqual([
      [`answer:${s}/${KEY}`, "cancelled", "question_changed"],
      [`proposal:${p}`, "waiting", null],
    ]);
  });
});
