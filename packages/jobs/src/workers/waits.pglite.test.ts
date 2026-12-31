/**
 * HOLDS WRITE WAITS, evaluated on the dispatcher (Waits plan W2), on PGlite.
 *
 * Real: the pause doors (`setSessionStatus`, which binds the hold's Wait in
 * its transaction), the one write door of `waits` (the 0499 migration as
 * shipped: its unique index and defaults), `listHolds`, the evaluator
 * (`waitMet`), the shared resume (`resumeHeldThing`), hold-resume itself for
 * the dual-run. Stubbed: the queue (`getBoss().send` is recorded and drained
 * here by hand) and the event delivery.
 *
 * Each ref kind of the one grammar is driven through the path that wakes it
 * in production: a thing's move and a proposal's through the reactor, a dev
 * fact and an answer through `wakeWaits`, a date and a lapse through the
 * minute tick, and every pause through its birth check.
 */
import {
  describe,
  it,
  expect,
  vi,
  afterEach,
  beforeAll,
  beforeEach,
} from "vitest";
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
  /** Every send, never drained (a delayed job is read off it). */
  history: [] as Array<{ queue: string; data: unknown; options: unknown }>,
  latest: null as null | { availableSince: string | null; checkedAt: string },
  followUps: [] as Array<Record<string, unknown>>,
  woken: [] as string[],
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
      availability: h.latest ?? undefined,
      sync: null,
    }),
    EventRepository: class {
      async append() {
        return {};
      }
    },
  };
});

vi.mock("@synap/events", () => ({
  getBoss: () => ({
    send: async (queue: string, data: unknown, options: unknown) => {
      h.sent.push({ queue, data, options });
      h.history.push({ queue, data, options });
      return "job";
    },
  }),
  dispatchLifecycleTransition: vi.fn(async () => true),
  registerReactor: vi.fn(),
  wakeQueueWhenNextDue: (...a: unknown[]) => {
    h.woken.push(a[1] as string);
  },
}));

import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
import {
  events,
  focusSessions,
  healthSnapshots,
  lifecycleTransitionOutbox,
  podSettings,
  projectTracks,
  projects,
  podMembers,
  proposals,
  sessionRunners,
  users,
  workspaceMembers,
  workspaces,
} from "@synap/database/schema";
import {
  backfillHoldWaits,
  createWait,
  db,
  drizzleSql,
  holdsWithoutWaits,
  HoldRefusedError,
  registerWaitFactDoor,
  setSessionStatus,
} from "@synap/database";
import { historyWaitFactDoor } from "@synap/database/testing/fact-doors";
import type { AnyTransitionPayload } from "@synap-core/types/lifecycle";
import { MAX_AUTOMATION_CHAIN_DEPTH } from "@synap-core/types/automations";
import {
  HOLD_RESUME_SAFETY_LAPSE_DAYS,
  registerWaitScheduler,
} from "@synap/database";
import {
  AI_HOLD_RETRY_AFTER_S,
  HOLD_RESUME_EVALUATION_SETTING,
  HOLD_RESUME_OFF_CLEAN_DAYS,
  HOLDS_WITHOUT_WAIT_METRIC,
  HOLD_RESUME_QUEUE,
  handleHoldResume,
  holdResumeSwitch,
  registerAiHeldGateRegrader,
  registerHoldResumeFollowUp,
  resetHoldResumeSwitchForTests,
} from "./hold-resume.js";
import {
  WAITS_QUEUE,
  evaluateWait,
  handleWaits,
  registerWaitEffect,
  regradeGateWaitEffect,
  scheduleWaitDueJobs,
  registerWaitsReactor,
  waitsReactor,
  type WaitEffectInput,
  type WaitsJobData,
} from "./waits.js";
import { judgeWaitNow, wakeWaits } from "./waits-wake.js";
import { installEventProjections } from "@synap/database/testing/event-projections";

const HERE = dirname(fileURLToPath(import.meta.url));
const M0499 = readFileSync(
  join(HERE, "../../../database/migrations/0499_waits.sql"),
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
const AGENT = { kind: "agent" as const, userId: "u1", agentUserId: "a1" };
const HUMAN = { kind: "human" as const, userId: "u1" };
const DAY = 86_400_000;
const at = (ms: number) => new Date(Date.now() + ms).toISOString();

interface WaitRow {
  id: string;
  user_id: string;
  subject_type: string;
  subject_id: string;
  until_ref: string;
  until_to: string | null;
  until_at: string | null;
  then: { kind: string };
  lapses_at: string | null;
  on_lapse: { kind: string; params?: Record<string, unknown> } | null;
  since: string;
  state: string;
  outcome_code: string | null;
  settled_event_id: string | null;
  origin: string;
}

const waitsOf = async (subjectId: string) =>
  (
    await q<WaitRow>(
      `select * from waits where subject_id = $1 order by created_at, id`,
      [subjectId]
    )
  ).rows;
/** The hold's RESUME Wait (resume, or a check gate's re-grade), newest first. */
const resumeWaitOf = async (subjectId: string) =>
  (await waitsOf(subjectId)).filter((w) => w.then.kind !== "notify").at(-1);
/** The hold's REVIEW Wait (`date:<reviewBy>`, then notify), newest first. */
const reviewWaitOf = async (subjectId: string) =>
  (await waitsOf(subjectId)).filter((w) => w.then.kind === "notify").at(-1);
const statusOf = async (id: string) =>
  (
    await q<{ status: string }>(
      `select status from focus_sessions where id = $1`,
      [id]
    )
  ).rows[0]!.status;
/** Every move of a thing, oldest first (the transition log). */
const movesOf = async (id: string) =>
  (
    await q<{ transition: AnyTransitionPayload }>(
      `select transition from lifecycle_transition_outbox
        where transition->>'subjectId' = $1
        order by (transition->>'recordedAt'), created_at`,
      [id]
    )
  ).rows.map((r) => r.transition);
const waitRow = async (id: string) =>
  (await q<WaitRow>(`select * from waits where id = $1`, [id])).rows[0]!;
const waitEvents = async (waitId: string) =>
  (
    await q<{ type: string }>(
      `select type from events where subject_type = 'wait' and subject_id = $1 order by timestamp`,
      [waitId]
    )
  ).rows.map((r) => r.type);

async function session(
  status = "active",
  user = "u1",
  expectedOutputs?: unknown[]
): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into focus_sessions (id, user_id, goal, status, expected_outputs, updated_at)
     values ($1, $2, 'g', $3, $4::jsonb, now())`,
    [id, user, status, JSON.stringify(expectedOutputs ?? [])]
  );
  return id;
}

async function pause(
  id: string,
  until: { moves: string; to?: string } | { date: string },
  extra: { ref?: string; reviewBy?: string } = {}
): Promise<AnyTransitionPayload> {
  const { transitions } = await setSessionStatus(db, {
    sessionId: id,
    from: "active",
    to: "paused",
    actor: AGENT,
    hold: { on: "thing", until, ...extra },
  });
  return transitions[0]!;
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

/**
 * Run every queued Waits job (and what they queue), as the worker would, in
 * order. Returns what each ONE-WAIT job decided (a fan-out's or a tick's own
 * count is not an outcome).
 */
async function drain(
  now = new Date(),
  /** Only this subject's Waits' outcomes are returned (every job still runs). */
  onlySubject?: string
): Promise<string[]> {
  const out: string[] = [];
  for (let i = 0; i < 500; i++) {
    // A job delayed to a date still ahead is not run yet (a real queue holds it).
    const next = h.sent.findIndex(
      (s) =>
        s.queue === WAITS_QUEUE &&
        !(
          (s.options as { startAfter?: unknown } | null)?.startAfter instanceof
            Date &&
          (s.options as { startAfter: Date }).startAfter.getTime() >
            now.getTime()
        )
    );
    if (next < 0) return out;
    const [job] = h.sent.splice(next, 1);
    const data = job!.data as WaitsJobData;
    const r = await handleWaits(data, now);
    if (typeof r !== "string") continue;
    if (onlySubject) {
      const waitId = "waitId" in data ? data.waitId : undefined;
      const row = waitId
        ? (
            await q<{ subject_id: string }>(
              `select subject_id from waits where id = $1`,
              [waitId]
            )
          ).rows[0]
        : undefined;
      if (row?.subject_id !== onlySubject) continue;
    }
    out.push(r);
  }
  throw new Error("drain: the Waits queue never emptied");
}

/**
 * The sweeper now sweeps on EVERY tick (step 7), so a tick also judges the
 * Waits earlier cases left waiting in this shared database: a test that reads
 * ONE Wait's outcome asks `drain(now, subject)`. (This keeps a time off the
 * old sweep minute; harmless now.)
 */
function offSweep(d: Date): Date {
  if (d.getUTCMinutes() % 10 === WAITS_SWEEP_MINUTE) {
    d.setUTCMinutes(d.getUTCMinutes() + 1);
  }
  return d;
}

beforeAll(async () => {
  // @synap/events is mocked whole here: its Wait door never registers.
  registerWaitFactDoor(historyWaitFactDoor);
  registerHoldResumeFollowUp(async (r) => {
    h.followUps.push(r);
  });
  for (const t of [
    events,
    focusSessions,
    healthSnapshots,
    lifecycleTransitionOutbox,
    // hold-resume's switch-off is asked by a pod setting.
    podSettings,
    // A session's end fences its worker runs (0510, `fenceSessionRuns`).
    sessionRunners,
    projects,
    projectTracks,
    proposals,
    // A proposal's decision is read through the personal rule, which reads
    // who people are and who is a pod admin.
    users,
    workspaces,
    workspaceMembers,
    podMembers,
  ]) {
    await h.client!.exec(ddlFor(t as unknown as PgTable));
  }
  await h.client!.exec(M0499);
  // The events log's projections (0548): a main wait reads its newest
  // snapshot off `repo_state`.
  await installEventProjections((s) => h.client!.exec(s));
}, 120_000);

beforeEach(() => {
  h.sent = [];
  h.latest = null;
});

describe("a pause writes its Wait (the doors)", () => {
  it("records TWO Waits in the pause's transaction — the resume (safety lapse, no review lapse) and the review — and stamps both ids on the hold", async () => {
    const thing = await session();
    const waiter = await session();
    const reviewBy = at(3 * DAY);
    const pauseMove = await pause(
      waiter,
      { moves: `focus_session:${thing}`, to: "done" },
      { reviewBy }
    );
    expect(await waitsOf(waiter)).toHaveLength(2);
    const resume = await resumeWaitOf(waiter);
    const review = await reviewWaitOf(waiter);
    const since = pauseMove.hold!.since;
    expect(resume).toMatchObject({
      user_id: "u1",
      subject_type: "focus_session",
      until_ref: `focus_session:${thing}`,
      until_to: "done",
      then: { kind: "resume" },
      on_lapse: { kind: "notify", params: { signal: "still_waiting" } },
      state: "waiting",
      origin: "hold",
    });
    expect(new Date(resume!.since).toISOString()).toBe(since);
    // No review lapse: the safety lapse, HOLD_RESUME_SAFETY_LAPSE_DAYS after since.
    expect(new Date(resume!.lapses_at!).getTime()).toBe(
      Date.parse(since) + HOLD_RESUME_SAFETY_LAPSE_DAYS * DAY
    );
    expect(review).toMatchObject({
      until_ref: `date:${new Date(reviewBy).toISOString()}`,
      until_to: null,
      then: { kind: "notify", params: { signal: "review_due" } },
      lapses_at: null,
      state: "waiting",
      origin: "hold",
    });
    expect(new Date(review!.until_at!).toISOString()).toBe(
      new Date(reviewBy).toISOString()
    );
    // The hold stays the pause's description, and names both Waits.
    const [owed] = (await movesOf(waiter)).slice(-1);
    expect(owed!.hold).toMatchObject({
      on: "thing",
      waitId: resume!.id,
      reviewWaitId: review!.id,
    });
    expect(pauseMove.hold!.waitId).toBe(resume!.id);
    expect(await waitEvents(resume!.id)).toEqual(["wait.created"]);
    expect(await waitEvents(review!.id)).toEqual(["wait.created"]);
  });

  it("a refused pause writes no Wait (one transaction), and a hold with no until makes none", async () => {
    const other = await session("active", "u2", [{ key: "k", label: "K" }]);
    const waiter = await session();
    await expect(
      pause(waiter, { moves: `answer:${other}/k` })
    ).rejects.toBeInstanceOf(HoldRefusedError);
    expect(await statusOf(waiter)).toBe("active");
    expect(await waitsOf(waiter)).toEqual([]);

    await setSessionStatus(db, {
      sessionId: waiter,
      from: "active",
      to: "paused",
      actor: HUMAN,
    });
    expect(await statusOf(waiter)).toBe("paused");
    expect(await waitsOf(waiter)).toEqual([]);
  });

  it("a new hold on a paused thing cancels the Waits it replaces; a carried hold keeps its Waits", async () => {
    const a = await session();
    const b = await session();
    const waiter = await session();
    await pause(waiter, { moves: `focus_session:${a}` });
    const first = await resumeWaitOf(waiter);
    const firstReview = await reviewWaitOf(waiter);
    // The reaper's paused → stale carries the hold: same Waits.
    await setSessionStatus(db, {
      sessionId: waiter,
      from: "paused",
      to: "stale",
      actor: { kind: "system" },
    });
    expect((await movesOf(waiter)).at(-1)!.hold).toMatchObject({
      waitId: first!.id,
      reviewWaitId: firstReview!.id,
    });
    expect(await waitsOf(waiter)).toHaveLength(2);
    // A re-hold on another thing: the first Waits no longer describe it.
    await setSessionStatus(db, {
      sessionId: waiter,
      from: "stale",
      to: "paused",
      actor: AGENT,
      hold: { on: "thing", until: { moves: `focus_session:${b}` } },
    });
    const all = await waitsOf(waiter);
    expect(all).toHaveLength(4);
    for (const old of [first!, firstReview!]) {
      expect(all.find((w) => w.id === old.id)).toMatchObject({
        state: "cancelled",
        outcome_code: "hold_replaced",
      });
    }
    const now = await resumeWaitOf(waiter);
    expect(now).toMatchObject({
      state: "waiting",
      until_ref: `focus_session:${b}`,
    });
    expect((await movesOf(waiter)).at(-1)!.hold!.waitId).toBe(now!.id);
  });
});

describe("each ref kind fires its Wait through the effect's door", () => {
  it("a subject move: the thing's transition fires it, through the session's door, caused by the Wait one link deeper", async () => {
    const thing = await session();
    const waiter = await session();
    await deliver(
      await pause(waiter, { moves: `focus_session:${thing}`, to: "done" })
    );
    // Born before the fact: the birth check finds nothing yet.
    expect(await drain()).toEqual(["waiting"]);
    expect(await statusOf(waiter)).toBe("paused");

    const { transitions } = await setSessionStatus(db, {
      sessionId: thing,
      from: "active",
      to: "closed",
      actor: { kind: "system" },
      cause: {
        by: "automation",
        automationId: "auto-1",
        transitionId: "run-1",
        chainId: "chain-1",
        depth: 1,
      },
    });
    await deliver(transitions[0]!);
    expect(await drain()).toEqual(["fired"]);
    expect(await statusOf(waiter)).toBe("active");
    const wait = await resumeWaitOf(waiter);
    expect(wait).toMatchObject({
      state: "fired",
      outcome_code: "met",
      settled_event_id: transitions[0]!.transitionId,
    });
    expect((await movesOf(waiter)).at(-1)).toMatchObject({
      from: "paused",
      to: "active",
      actorKind: "system",
      reason: `What it waited on (focus_session:${thing}) moved to closed.`,
      cause: {
        by: "wait",
        waitId: wait!.id,
        transitionId: transitions[0]!.transitionId,
        chainId: "chain-1",
        depth: 2,
      },
    });
    expect(await waitEvents(wait!.id)).toEqual(["wait.created", "wait.fired"]);
    // The api's follow-up (the wake, a goal's notices) ran, once.
    expect(
      h.followUps.filter((f) => f.subjectId === waiter && f.to === "active")
    ).toHaveLength(1);
  });

  it("a subject move born AFTER the fact: the thing already ended, the birth check fires it", async () => {
    const thing = await session("closed");
    await setSessionStatus(db, {
      sessionId: thing,
      from: "closed",
      to: "active",
      actor: HUMAN,
    });
    await setSessionStatus(db, {
      sessionId: thing,
      from: "active",
      to: "closed",
      actor: HUMAN,
    });
    const waiter = await session();
    await deliver(await pause(waiter, { moves: `focus_session:${thing}` }));
    expect(await drain()).toEqual(["fired"]);
    expect(await statusOf(waiter)).toBe("active");
  });

  it("an answer: the owner's answer fires it (another person's words do not); an answer given before the pause fires it at birth", async () => {
    const SLOT = { key: "host", label: "Founder picks a host", owner: "human" };
    const answered = (by: string) => [
      {
        ...SLOT,
        answer: { text: "Hetzner", answeredBy: by, answeredAt: at(0) },
      },
    ];
    const waiter = await session("active", "u1", [SLOT]);
    await deliver(await pause(waiter, { moves: `answer:${waiter}/host` }));
    expect(await drain()).toEqual(["waiting"]);

    await q(`update focus_sessions set expected_outputs = $2 where id = $1`, [
      waiter,
      JSON.stringify(answered("u2")),
    ]);
    await wakeWaits({ answerSessionId: waiter }, { eventId: null });
    expect(await drain()).toEqual(["waiting"]);
    expect(await statusOf(waiter)).toBe("paused");

    await q(`update focus_sessions set expected_outputs = $2 where id = $1`, [
      waiter,
      JSON.stringify(answered("u1")),
    ]);
    await wakeWaits({ answerSessionId: waiter }, { eventId: null });
    expect(await drain()).toEqual(["fired"]);
    expect(await statusOf(waiter)).toBe("active");

    // The early fact: answered BEFORE the wait began.
    const early = await session("active", "u1", answered("u1"));
    await deliver(await pause(early, { moves: `answer:${early}/host` }));
    expect(await drain()).toEqual(["fired"]);
    expect(await statusOf(early)).toBe("active");
  });

  it("a proposal: its decision's transition fires the Wait (the reactor's `proposal:<id>` key)", async () => {
    const waiter = await session();
    const proposalId = randomUUID();
    await q(
      `insert into proposals (id, target_type, proposal_type, data, status, session_id, created_at, updated_at)
       values ($1, 'entity', 'create', '{"actsWithAccountOf":null}'::jsonb, 'pending', $2, now(), now())`,
      [proposalId, waiter]
    );
    await deliver(await pause(waiter, { moves: `proposal:${proposalId}` }));
    expect(await drain()).toEqual(["waiting"]);

    await q(`update proposals set status = 'approved' where id = $1`, [
      proposalId,
    ]);
    const decided = {
      transitionId: randomUUID(),
      subjectType: "proposal",
      subjectId: proposalId,
      to: "approved",
      category: "done",
    } as unknown as AnyTransitionPayload;
    await deliver(decided);
    expect(await drain()).toEqual(["fired"]);
    expect(await statusOf(waiter)).toBe("active");
    expect(await resumeWaitOf(waiter)).toMatchObject({
      state: "fired",
      settled_event_id: decided.transitionId,
    });
  });

  describe("a dev fact (pr:)", () => {
    const PR = "pr:synap-core/backend#47";
    async function merged(
      user: string,
      number = 47,
      trust?: string
    ): Promise<string> {
      const id = randomUUID();
      await q(
        `insert into events (id, type, user_id, subject_id, subject_type, data, timestamp)
         values ($1, 'dev.pr_merged', $2, $3, 'observation', $4::jsonb, now())`,
        [
          id,
          user,
          randomUUID(),
          JSON.stringify({
            repo: "Synap-core/backend",
            number,
            url: `https://github.com/Synap-core/backend/pull/${number}`,
            intoDefault: true,
            ...(trust ? { trust } : {}),
          }),
        ]
      );
      return id;
    }

    it("a fact from a source with only a shared secret (trust asserted) does not fire it; the keyed copy does", async () => {
      // Its own PR: the facts of the sibling tests stay in the table.
      const SECRET_ONLY = "pr:synap-core/backend#49";
      const waiter = await session();
      await deliver(await pause(waiter, { moves: SECRET_ONLY }));
      expect(await drain()).toEqual(["waiting"]);

      const claim = await merged("u1", 49, "asserted");
      await wakeWaits({ refs: [SECRET_ONLY] }, { eventId: claim });
      expect(await drain()).toEqual(["waiting"]);
      expect(await statusOf(waiter)).toBe("paused");

      const keyed = await merged("u1", 49, "keyed");
      await wakeWaits({ refs: [SECRET_ONLY] }, { eventId: keyed });
      expect(await drain()).toEqual(["fired"]);
      expect(await statusOf(waiter)).toBe("active");
    });

    it("the owner's merge fires it, naming the recorded fact; another person's merge does not", async () => {
      const waiter = await session();
      await deliver(await pause(waiter, { moves: PR }));
      expect(await drain()).toEqual(["waiting"]);

      const theirs = await merged("u2");
      await wakeWaits({ refs: [PR] }, { eventId: theirs });
      expect(await drain()).toEqual(["waiting"]);

      const mine = await merged("u1");
      await wakeWaits({ refs: [PR] }, { eventId: mine });
      expect(await drain()).toEqual(["fired"]);
      expect(await statusOf(waiter)).toBe("active");
      expect(await resumeWaitOf(waiter)).toMatchObject({
        state: "fired",
        settled_event_id: mine,
      });
    });

    it("a merge recorded BEFORE the pause is counted at birth (today's gap: it waited for the sweep)", async () => {
      await merged("u1", 48);
      const waiter = await session();
      await deliver(await pause(waiter, { moves: "pr:Synap-core/backend#48" }));
      expect((await resumeWaitOf(waiter))!.until_ref).toBe(
        "pr:synap-core/backend#48"
      );
      expect(await drain()).toEqual(["fired"]);
      expect(await statusOf(waiter)).toBe("active");
    });
  });

  it("a date: the minute tick fires it once it is due, not before", async () => {
    const waiter = await session();
    const due = at(DAY);
    await deliver(await pause(waiter, { date: due }));
    expect(await drain()).toEqual(["waiting"]);
    // A dated hold has no review (nothing to look at again): one Wait.
    const [wait, ...more] = await waitsOf(waiter);
    expect(more).toEqual([]);
    expect(wait!.until_ref).toBe(`date:${new Date(due).toISOString()}`);
    expect(new Date(wait!.until_at!).toISOString()).toBe(
      new Date(due).toISOString()
    );

    const now = offSweep(new Date());
    await handleWaits({}, now);
    expect(await drain(now, waiter)).toEqual([]);
    const later = offSweep(new Date(Date.now() + 2 * DAY));
    await handleWaits({}, later);
    expect(await drain(later, waiter)).toEqual(["fired"]);
    expect(await statusOf(waiter)).toBe("active");
    expect((await movesOf(waiter)).at(-1)!.reason).toBe(
      `Its hold ran until ${new Date(due).toISOString()}.`
    );
  });
});

describe("a date hold is ONE wait (hold-resume's duplicate run is retired)", () => {
  it("resumes exactly once at its time: the Wait fires it, the waitless sweep and a second tick find nothing", async () => {
    const waiter = await session();
    const due = at(DAY);
    await deliver(await pause(waiter, { date: due }));
    expect(await drain()).toEqual(["waiting"]);
    const later = new Date(Date.now() + 2 * DAY);
    await handleWaits({}, later);
    expect(await drain(later, waiter)).toEqual(["fired"]);
    expect(await statusOf(waiter)).toBe("active");
    // What the sweeper sends hold-resume: nothing left to do.
    expect((await handleHoldResume({ waitless: true }, later)).resumed).toBe(0);
    await handleWaits({}, later);
    expect(await drain(later, waiter)).toEqual([]);
    expect(
      (await movesOf(waiter)).filter((m) => m.from === "paused")
    ).toHaveLength(1);
  });
});

describe("a date Wait has its own job at its time", () => {
  it("the door schedules ONE delayed job at its date, which fires it at its time with no sweeper tick", async () => {
    registerWaitScheduler(scheduleWaitDueJobs);
    try {
      const waiter = await session();
      const due = at(DAY);
      h.sent = [];
      await deliver(await pause(waiter, { date: due }));
      expect(await drain()).toEqual(["waiting"]);
      const delayed = h.sent.filter(
        (x) =>
          x.queue === WAITS_QUEUE && (x.data as { why?: string }).why === "due"
      );
      expect(delayed).toHaveLength(1);
      expect(delayed[0]!.options).toMatchObject({
        startAfter: new Date(due),
        singletonKey: expect.stringMatching(/^wait:.+:due-at:\d+$/),
      });
      // The queue runs it at its time; no tick, no sweep.
      const atDue = new Date(new Date(due).getTime() + 1_000);
      expect(await drain(atDue)).toEqual(["fired"]);
      expect(await statusOf(waiter)).toBe("active");
    } finally {
      registerWaitScheduler(null);
    }
  });
});

describe("a due-time job and a worker clock that reads early", () => {
  it("fires at its time with the clock a few ms behind (it carries its own due time); without it the date reads not yet", async () => {
    registerWaitScheduler(scheduleWaitDueJobs);
    try {
      const waiter = await session();
      const due = at(DAY);
      h.sent = [];
      await deliver(await pause(waiter, { date: due }));
      expect(await drain()).toEqual(["waiting"]);
      const job = h.sent.find(
        (x) =>
          x.queue === WAITS_QUEUE && (x.data as { why?: string }).why === "due"
      )!;
      const data = job.data as Extract<WaitsJobData, { waitId: string }>;
      expect(data.dueAt).toBe(new Date(due).toISOString());
      const behind = new Date(new Date(due).getTime() - 5);
      // The same job minus its due time: judged by the early clock, not met.
      const { dueAt: _omitted, ...bare } = data;
      expect(await handleWaits(bare, behind)).toBe("waiting");
      expect(await statusOf(waiter)).toBe("paused");
      expect(await handleWaits(data, behind)).toBe("fired");
      expect(await statusOf(waiter)).toBe("active");
    } finally {
      registerWaitScheduler(null);
    }
  });
});

describe("a date Wait through the real wiring", () => {
  it("registerWaitsReactor registers the scheduler: createWait queues the delayed jobs with no hand registration", async () => {
    registerWaitScheduler(null);
    registerWaitsReactor();
    try {
      const waiter = await session();
      const due = at(DAY);
      h.sent = [];
      await deliver(await pause(waiter, { date: due }));
      expect(
        h.sent.filter(
          (x) =>
            x.queue === WAITS_QUEUE &&
            (x.data as { why?: string }).why === "due"
        )
      ).toHaveLength(1);
    } finally {
      registerWaitScheduler(null);
    }
  });

  it("the tick's look-ahead queues the exact-time job of a Wait due before the next tick (none for one far out) and re-arms the queue's wake", async () => {
    registerWaitScheduler(null);
    const soon = await session();
    const far = await session();
    const now = new Date();
    await pause(soon, {
      date: new Date(now.getTime() + 4 * 60_000).toISOString(),
    });
    await pause(far, { date: new Date(now.getTime() + 3 * DAY).toISOString() });
    h.sent = [];
    h.woken = [];
    await handleWaits({}, now);
    const soonWait = (await waitsOf(soon))[0]!;
    const farWait = (await waitsOf(far))[0]!;
    const delayed = h.sent.filter(
      (x) =>
        x.queue === WAITS_QUEUE &&
        (x.options as { startAfter?: unknown } | null)?.startAfter instanceof
          Date
    );
    const ids = delayed.map((x) => (x.data as { waitId: string }).waitId);
    expect(ids).toContain(soonWait.id);
    expect(ids).not.toContain(farWait.id);
    expect(
      (
        delayed.find(
          (x) => (x.data as { waitId: string }).waitId === soonWait.id
        )!.options as { singletonKey: string }
      ).singletonKey
    ).toMatch(/^wait:.+:due-at:\d+$/);
    expect(h.woken).toContain(WAITS_QUEUE);
  });
});

describe("the guards", () => {
  it("superseded: a person resumed the thing first; the fact that comes later ends the Wait, never moves it again", async () => {
    const thing = await session();
    const waiter = await session();
    await pause(waiter, { moves: `focus_session:${thing}` });
    await setSessionStatus(db, {
      sessionId: waiter,
      from: "paused",
      to: "active",
      actor: HUMAN,
    });
    const { transitions } = await setSessionStatus(db, {
      sessionId: thing,
      from: "active",
      to: "closed",
      actor: HUMAN,
    });
    await deliver(transitions[0]!);
    expect(await drain()).toEqual(["superseded"]);
    const wait = await resumeWaitOf(waiter);
    expect(wait).toMatchObject({
      state: "superseded",
      outcome_code: "left_pause",
    });
    expect(await waitEvents(wait!.id)).toEqual([
      "wait.created",
      "wait.superseded",
    ]);
    // Only the person's resume: the Wait moved nothing.
    expect(
      (await movesOf(waiter)).filter((m) => m.from === "paused")
    ).toHaveLength(1);
  });

  /** A thing's move to closed, caused at `depth` in chain `chainId`. */
  async function closedAt(thing: string, depth: number, chainId: string) {
    const { transitions } = await setSessionStatus(db, {
      sessionId: thing,
      from: "active",
      to: "closed",
      actor: { kind: "system" },
      cause: {
        by: "reaction",
        reactionId: "r",
        transitionId: `t-${chainId}`,
        chainId,
        depth,
      },
    });
    return transitions[0]!;
  }

  it("depth: a fact at the chain's cap ENDS the Wait (superseded, chain_depth, a durable notice); the safety net then fires nothing", async () => {
    const thing = await session();
    const waiter = await session();
    await pause(waiter, { moves: `focus_session:${thing}` });
    await deliver(await closedAt(thing, MAX_AUTOMATION_CHAIN_DEPTH, "deep"));
    expect(await drain()).toEqual(["chain_depth"]);
    expect(await statusOf(waiter)).toBe("paused");
    const wait = await resumeWaitOf(waiter);
    expect(wait).toMatchObject({
      state: "superseded",
      outcome_code: "chain_depth",
    });
    expect(await waitEvents(wait!.id)).toEqual([
      "wait.created",
      "wait.superseded",
    ]);

    // The safety net, which carries no cause: the Wait is no longer waiting.
    const sweepMinute = new Date();
    sweepMinute.setUTCMinutes(WAITS_SWEEP_MINUTE);
    await handleWaits({}, sweepMinute);
    await drain(sweepMinute);
    expect(await statusOf(waiter)).toBe("paused");
    expect(
      (await movesOf(waiter)).filter((m) => m.from === "paused")
    ).toHaveLength(0);
  });

  it("depth on a path that carries no cause: the safety net reads the chain the meeting move recorded, never restarts it at 0", async () => {
    const thing = await session();
    const waiter = await session();
    await pause(waiter, { moves: `focus_session:${thing}` });
    // The capped move is never delivered: only the safety net sees it.
    await closedAt(thing, MAX_AUTOMATION_CHAIN_DEPTH, "deep-lost");
    const sweepMinute = new Date();
    sweepMinute.setUTCMinutes(WAITS_SWEEP_MINUTE);
    await handleWaits({}, sweepMinute);
    expect(await drain(sweepMinute)).toContain("chain_depth");
    expect(await statusOf(waiter)).toBe("paused");
    expect(await resumeWaitOf(waiter)).toMatchObject({
      state: "superseded",
      outcome_code: "chain_depth",
    });
  });

  it("depth: one link below the cap fires, at the cap, in the fact's chain", async () => {
    const thing = await session();
    const waiter = await session();
    await pause(waiter, { moves: `focus_session:${thing}` });
    await deliver(
      await closedAt(thing, MAX_AUTOMATION_CHAIN_DEPTH - 1, "shallow")
    );
    expect(await drain()).toEqual(["fired"]);
    expect((await movesOf(waiter)).at(-1)!.cause).toMatchObject({
      by: "wait",
      chainId: "shallow",
      depth: MAX_AUTOMATION_CHAIN_DEPTH,
    });
  });

  it("idempotent re-delivery: the same fact delivered twice resumes once and fires once", async () => {
    const thing = await session();
    const waiter = await session();
    await pause(waiter, { moves: `focus_session:${thing}` });
    const { transitions } = await setSessionStatus(db, {
      sessionId: thing,
      from: "active",
      to: "closed",
      actor: HUMAN,
    });
    await deliver(transitions[0]!);
    await deliver(transitions[0]!);
    expect(await drain()).toEqual(["fired", "ended"]);
    expect(
      (await movesOf(waiter)).filter((m) => m.from === "paused")
    ).toHaveLength(1);
    expect(await waitEvents((await resumeWaitOf(waiter))!.id)).toEqual([
      "wait.created",
      "wait.fired",
    ]);
  });

  it("review: a passed reviewBy fires the REVIEW Wait only; a PR-like fact arriving after the review still resumes the hold (today's behaviour)", async () => {
    const thing = await session();
    const waiter = await session();
    await pause(
      waiter,
      { moves: `focus_session:${thing}` },
      { reviewBy: at(DAY) }
    );
    const later = offSweep(new Date(Date.now() + 2 * DAY));
    await handleWaits({}, later);
    // The tick also judges the resume Wait (a fact Wait: it stays waiting,
    // asserted below); only the review fires.
    expect((await drain(later, waiter)).filter((o) => o !== "waiting")).toEqual(
      ["fired"]
    );
    const review = await reviewWaitOf(waiter);
    expect(review).toMatchObject({ state: "fired" });
    expect(await waitEvents(review!.id)).toEqual([
      "wait.created",
      "wait.fired",
    ]);
    // The review moved nothing, and the resume Wait still waits.
    expect(await statusOf(waiter)).toBe("paused");
    expect((await resumeWaitOf(waiter))!.state).toBe("waiting");

    // The awaited fact arrives AFTER the review date: the hold resumes.
    const { transitions } = await setSessionStatus(db, {
      sessionId: thing,
      from: "active",
      to: "closed",
      actor: HUMAN,
    });
    await deliver(transitions[0]!);
    expect(await drain(later)).toEqual(["fired"]);
    expect(await statusOf(waiter)).toBe("active");
    expect((await resumeWaitOf(waiter))!.state).toBe("fired");
  });

  it("safety lapse: a resume Wait still waiting HOLD_RESUME_SAFETY_LAPSE_DAYS after the pause says so (still_waiting) and ends; the thing stays paused", async () => {
    const thing = await session();
    const waiter = await session();
    await pause(waiter, { moves: `focus_session:${thing}` });
    const resume = await resumeWaitOf(waiter);
    const past = offSweep(
      new Date(new Date(resume!.lapses_at!).getTime() + 60_000)
    );
    await handleWaits({}, past);
    expect(await drain(past)).toContain("lapsed");
    expect(await statusOf(waiter)).toBe("paused");
    expect(await resumeWaitOf(waiter)).toMatchObject({
      state: "lapsed",
      on_lapse: { kind: "notify", params: { signal: "still_waiting" } },
    });
    expect(await waitEvents(resume!.id)).toEqual([
      "wait.created",
      "wait.lapsed",
    ]);
  });

  it("a check gate's Wait is left to hold-resume during the dual-run (a re-grade is never run twice)", async () => {
    h.latest = { availableSince: at(-DAY), checkedAt: at(DAY) };
    const waiter = await session();
    await pause(waiter, { moves: "ai:available" }, { ref: "check:review" });
    expect((await resumeWaitOf(waiter))!.then).toEqual({
      kind: "regrade_gate",
    });
    await wakeWaits({ refs: ["ai:available"] }, { eventId: null });
    expect(await drain()).toEqual(["left_to_hold_resume"]);
    expect(await statusOf(waiter)).toBe("paused");
    expect((await resumeWaitOf(waiter))!.state).toBe("waiting");
  });

  it("the sweeper ALONE recovers a waiting Wait whose wake was lost, on any tick (every 5 minutes, never a rarer minute)", async () => {
    const thing = await session();
    const waiter = await session();
    await pause(waiter, { moves: `focus_session:${thing}` });
    // The thing ends; its delivery is lost (nothing is delivered).
    await setSessionStatus(db, {
      sessionId: thing,
      from: "active",
      to: "closed",
      actor: HUMAN,
    });
    const anyTick = new Date();
    anyTick.setUTCMinutes(WAITS_SWEEP_MINUTE + 1);
    await handleWaits({}, anyTick);
    expect(await drain(anyTick)).toContain("fired");
    expect(await statusOf(waiter)).toBe("active");
  });

  it("a wait bound to a subject is judged on the change, with no sweeper: its birth check alone fires it", async () => {
    const thing = await session();
    const waiter = await session();
    await pause(waiter, { moves: `focus_session:${thing}` });
    await setSessionStatus(db, {
      sessionId: thing,
      from: "active",
      to: "closed",
      actor: HUMAN,
    });
    const wait = (await resumeWaitOf(waiter))!;
    h.sent = [];
    await judgeWaitNow(wait.id);
    // One birth job for that Wait, and no tick ran.
    expect(
      h.sent.filter((x) => x.queue === WAITS_QUEUE).map((x) => x.data)
    ).toEqual([{ waitId: wait.id, eventId: null, cause: null, why: "birth" }]);
    expect(await drain()).toEqual(["fired"]);
    expect(await statusOf(waiter)).toBe("active");
  });

  it("the sweeper's tick sends the waitless-holds sweep, and that sweep never resumes a hold a Wait serves", async () => {
    const waiter = await session();
    await pause(waiter, { date: at(DAY) });
    const later = new Date(Date.now() + 2 * DAY);
    h.sent = [];
    await handleWaits({}, later);
    expect(
      h.sent.filter((x) => x.queue === HOLD_RESUME_QUEUE).map((x) => x.data)
    ).toEqual([{ waitless: true }]);
    expect((await handleHoldResume({ waitless: true }, later)).resumed).toBe(0);
    expect(await statusOf(waiter)).toBe("paused");
  });
});

describe("the dual-run with hold-resume", () => {
  it("hold-resume resumes first: the Wait's fire finds the pause gone and ends superseded; one resume in all", async () => {
    const waiter = await session();
    await pause(waiter, { date: at(DAY) });
    const later = offSweep(new Date(Date.now() + 2 * DAY));
    expect((await handleHoldResume({}, later)).resumed).toBeGreaterThan(0);
    await handleWaits({}, later);
    expect(await drain(later, waiter)).toEqual(["superseded"]);
    expect(
      (await movesOf(waiter)).filter((m) => m.from === "paused")
    ).toHaveLength(1);
  });

  it("the Wait fires first: hold-resume then finds nothing to resume", async () => {
    const thing = await session();
    const waiter = await session();
    await pause(waiter, { moves: `focus_session:${thing}` });
    const { transitions } = await setSessionStatus(db, {
      sessionId: thing,
      from: "active",
      to: "closed",
      actor: HUMAN,
    });
    await deliver(transitions[0]!);
    expect(await drain()).toEqual(["fired"]);
    const t = transitions[0]!;
    const r = await handleHoldResume({
      awaiting: {
        subjectType: t.subjectType,
        subjectId: t.subjectId,
        to: t.to,
        category: t.category,
      },
    });
    expect(r.resumed).toBe(0);
    expect(
      (await movesOf(waiter)).filter((m) => m.from === "paused")
    ).toHaveLength(1);
  });
});

describe("the backfill", () => {
  it("repairs a stored hold whose until the Wait rule refuses (a to on an answer) and binds it; the health read counts it until then (W-off-c)", async () => {
    const waiter = await session("active", "u1", [
      { key: "host", label: "Host", owner: "human" },
    ]);
    await pause(waiter, { moves: `answer:${waiter}/host` });
    // As a pod with a hold stored in a spelling the rule refuses: a `to`
    // that does not apply to a wait on the person, no Wait bound.
    await q(`delete from waits where subject_id = $1`, [waiter]);
    await q(
      `update lifecycle_transition_outbox
          set transition = jsonb_set(
                jsonb_set(transition, '{hold}', (transition->'hold') - 'waitId' - 'reviewWaitId'),
                '{hold,until,to}', '"answered"')
        where transition->>'subjectId' = $1`,
      [waiter]
    );
    expect((await movesOf(waiter)).at(-1)!.hold!.until).toEqual({
      moves: `answer:${waiter}/host`,
      to: "answered",
    });
    const before = await holdsWithoutWaits(db);
    expect(before.unbound.map((h) => h.subjectId)).toContain(waiter);

    const counts = await backfillHoldWaits(db);
    expect(counts.invalid).toBe(0);
    expect(await resumeWaitOf(waiter)).toMatchObject({
      state: "waiting",
      until_ref: `answer:${waiter}/host`,
      until_to: null,
      origin: "hold",
    });
    // The repaired Wait is the hold's (the standing match reads the same
    // repair), so it is neither unbound nor cancelled as a replaced one.
    const after = await holdsWithoutWaits(db);
    expect(after.unbound.map((h) => h.subjectId)).not.toContain(waiter);
    expect(after.ended.map((h) => h.subjectId)).not.toContain(waiter);
    expect((await backfillHoldWaits(db)).created).toBe(0);
    expect((await resumeWaitOf(waiter))!.state).toBe("waiting");
  });

  it("gives a live hold recorded before W2 its Wait, matched by since and until; a second run creates nothing", async () => {
    const thing = await session();
    const waiter = await session();
    await pause(waiter, { moves: `focus_session:${thing}` });
    // As a pod before this release: no Wait, no `waitId` on the hold.
    await q(`delete from waits where subject_id = $1`, [waiter]);
    await q(
      `update lifecycle_transition_outbox
          set transition = jsonb_set(transition, '{hold}', (transition->'hold') - 'waitId' - 'reviewWaitId')
        where transition->>'subjectId' = $1`,
      [waiter]
    );
    expect((await movesOf(waiter)).at(-1)!.hold).not.toHaveProperty("waitId");

    const first = await backfillHoldWaits(db);
    // Its resume Wait and its review Wait (a moves hold reviews in 14 days).
    expect(first.created).toBeGreaterThanOrEqual(2);
    expect(first.waitingAfter - first.waitingBefore).toBe(first.created);
    expect(await waitsOf(waiter)).toHaveLength(2);
    expect((await reviewWaitOf(waiter))!.state).toBe("waiting");
    const wait = await resumeWaitOf(waiter);
    expect(wait).toMatchObject({
      origin: "hold",
      state: "waiting",
      until_ref: `focus_session:${thing}`,
    });
    expect(new Date(wait!.since).toISOString()).toBe(
      (await movesOf(waiter)).at(-1)!.hold!.since
    );

    const second = await backfillHoldWaits(db);
    expect(second.created).toBe(0);
    expect(second.alreadyBound).toBe(first.created + first.alreadyBound);
    expect(second.waitingAfter).toBe(second.waitingBefore);

    // The backfilled Wait is the hold's (no waitId to match): it fires.
    const { transitions } = await setSessionStatus(db, {
      sessionId: thing,
      from: "active",
      to: "closed",
      actor: HUMAN,
    });
    await deliver(transitions[0]!);
    expect(await drain()).toEqual(["fired"]);
    expect(await statusOf(waiter)).toBe("active");
  });

  it("a pause that lands between the backfill's list read and its bind keeps its Waits (the bind re-reads the hold under the thing's lock)", async () => {
    const a = await session();
    const b = await session();
    const waiter = await session();
    await pause(waiter, { moves: `focus_session:${a}` });
    // As a pod before this release: the first hold has no Waits.
    await q(`delete from waits where subject_id = $1`, [waiter]);
    await q(
      `update lifecycle_transition_outbox
          set transition = jsonb_set(transition, '{hold}', (transition->'hold') - 'waitId' - 'reviewWaitId')
        where transition->>'subjectId' = $1`,
      [waiter]
    );
    let live: string | undefined;
    const counts = await backfillHoldWaits(db, new Date(), {
      // A door re-holds the thing on another fact after the list was read.
      afterList: async () => {
        await setSessionStatus(db, {
          sessionId: waiter,
          from: "paused",
          to: "stale",
          actor: AGENT,
          hold: { on: "thing", until: { moves: `focus_session:${b}` } },
        });
        live = (await resumeWaitOf(waiter))!.id;
      },
    });
    expect(counts.movedMeanwhile).toBeGreaterThanOrEqual(1);
    // The live hold's Wait stands; the stale listed hold got none.
    expect(await resumeWaitOf(waiter)).toMatchObject({
      id: live,
      state: "waiting",
      until_ref: `focus_session:${b}`,
    });
    expect(
      (await waitsOf(waiter)).filter(
        (w) => w.until_ref === `focus_session:${a}`
      )
    ).toEqual([]);
  });
});

describe("the fire re-reads the hold under the thing's lock (ABA)", () => {
  it("an old Wait never un-pauses a thing that was resumed and paused again, open-ended, before it fired", async () => {
    const thing = await session();
    const waiter = await session();
    await pause(waiter, { moves: `focus_session:${thing}` });
    const wait = await resumeWaitOf(waiter);
    const { transitions } = await setSessionStatus(db, {
      sessionId: thing,
      from: "active",
      to: "closed",
      actor: HUMAN,
    });
    const outcome = await evaluateWait(
      {
        waitId: wait!.id,
        eventId: transitions[0]!.transitionId,
        cause: null,
        why: "event",
      },
      new Date(),
      {
        // Between the evaluator's first read and its fire: the person
        // resumes the thing, then pauses it again with no `until`.
        beforeFire: async () => {
          await setSessionStatus(db, {
            sessionId: waiter,
            from: "paused",
            to: "active",
            actor: HUMAN,
          });
          await setSessionStatus(db, {
            sessionId: waiter,
            from: "active",
            to: "paused",
            actor: HUMAN,
          });
        },
      }
    );
    expect(outcome).toBe("cancelled");
    // The open-ended pause stands; the old Wait moved nothing.
    expect(await statusOf(waiter)).toBe("paused");
    expect((await movesOf(waiter)).at(-1)).toMatchObject({
      from: "active",
      to: "paused",
      actorKind: "human",
    });
    expect(await resumeWaitOf(waiter)).toMatchObject({
      id: wait!.id,
      state: "cancelled",
      outcome_code: "hold_replaced",
    });
  });
});

describe("the minute tick reads by pages and goes on where it stopped", () => {
  it("past its cap, the next tick sends the rest (keyset on id), then starts over; every send carries a dedup window", async () => {
    // 2,005 due Waits (raw rows: the tick only reads and sends).
    await q(
      `insert into waits (user_id, subject_type, subject_id, until_ref, until_at, "then", origin)
       select 'u-bulk', 'focus_session', 'bulk-' || g, 'date:2026-01-01T00:00:00.000Z',
              '2026-01-01T00:00:00Z', '{"kind":"resume"}'::jsonb, 'bulk'
         from generate_series(1, 2005) g`
    );
    const now = offSweep(new Date());
    const dueSends = () =>
      h.sent.filter(
        (x) =>
          x.queue === WAITS_QUEUE && (x.data as { why?: string }).why === "due"
      );
    try {
      h.sent = [];
      await handleWaits({}, now);
      const first = dueSends();
      expect(first).toHaveLength(2000);
      expect(first[0]!.options).toMatchObject({
        singletonKey: expect.stringMatching(/^wait:.+:due$/),
        singletonSeconds: expect.any(Number),
      });
      h.sent = [];
      await handleWaits({}, now);
      const second = dueSends();
      // The rest, none of the first page again.
      expect(second.length).toBeGreaterThanOrEqual(5);
      const firstIds = new Set(
        first.map((x) => (x.data as { waitId: string }).waitId)
      );
      expect(
        second.filter((x) =>
          firstIds.has((x.data as { waitId: string }).waitId)
        )
      ).toEqual([]);
      h.sent = [];
      await handleWaits({}, now);
      // Read to the end: it starts over from the first id.
      expect(dueSends().length).toBeGreaterThan(0);
    } finally {
      await q(`delete from waits where origin = 'bulk'`);
      h.sent = [];
    }
  });
});

describe("W-seam: an effect registered from outside fires for any origin", () => {
  /** A Wait another door makes (origin `fixture`), through the one door. */
  async function fixtureWait(
    subjectId: string,
    until: { moves: string; to?: string },
    extra: { lapsesAt?: Date; onLapse?: { kind: "move_status" } } = {}
  ): Promise<string> {
    const r = await createWait(db, {
      userId: "u1",
      subjectType: "focus_session",
      subjectId,
      until,
      then: { kind: "move_status", params: { goal: "effected" } },
      ...extra,
      origin: "fixture",
    });
    if (r.status !== "created") throw new Error(`fixture wait: ${r.status}`);
    return r.wait.id;
  }
  const goalOf = async (id: string) =>
    (
      await q<{ goal: string }>(
        `select goal from focus_sessions where id = $1`,
        [id]
      )
    ).rows[0]!.goal;
  async function closeThing(thing: string): Promise<AnyTransitionPayload> {
    const { transitions } = await setSessionStatus(db, {
      sessionId: thing,
      from: "active",
      to: "closed",
      actor: HUMAN,
    });
    return transitions[0]!;
  }

  /**
   * The fixture's door: writes the subject's goal IN the transaction it is
   * handed (so a rolled-back fire leaves no write), and records each call.
   */
  function fixtureEffect(
    result: "applied" | "lost" = "applied",
    calls: WaitEffectInput[] = []
  ) {
    return {
      calls,
      handler: {
        async apply(tx: unknown, input: WaitEffectInput) {
          calls.push(input);
          await (tx as typeof db).execute(
            drizzleSql`update focus_sessions set goal = ${String(
              input.effect.params?.goal ?? input.phase
            )} where id = ${input.wait.subjectId}`
          );
          return result === "applied"
            ? { status: "applied" as const }
            : { status: "lost" as const, outcomeCode: "fixture_moved" };
        },
      },
    };
  }

  it("a fixture Wait fires its registered effect once, in the fire's transaction, with the wait's cause", async () => {
    const fx = fixtureEffect();
    registerWaitEffect("move_status", fx.handler);
    try {
      const thing = await session();
      const subject = await session();
      const id = await fixtureWait(subject, {
        moves: `focus_session:${thing}`,
        to: "closed",
      });
      const closed = await closeThing(thing);
      await deliver(closed);
      expect(await drain()).toEqual(["fired"]);
      expect(fx.calls).toHaveLength(1);
      expect(fx.calls[0]).toMatchObject({
        phase: "fire",
        hold: null,
        effect: { kind: "move_status" },
        cause: { by: "wait", waitId: id, depth: 1 },
      });
      expect(await goalOf(subject)).toBe("effected");
      expect(await waitRow(id)).toMatchObject({
        state: "fired",
        outcome_code: "met",
      });
      expect(await waitEvents(id)).toEqual(["wait.created", "wait.fired"]);
      // A second delivery of the same fact: the Wait already ended.
      await deliver(closed);
      await drain();
      expect(fx.calls).toHaveLength(1);
    } finally {
      registerWaitEffect("move_status", null);
    }
  });

  it("fail-closed: an unregistered effect leaves the Wait waiting, logged effect_unavailable", async () => {
    const thing = await session();
    const subject = await session();
    const id = await fixtureWait(subject, { moves: `focus_session:${thing}` });
    await deliver(await closeThing(thing));
    expect(await drain()).toEqual(["effect_unavailable"]);
    expect(await waitRow(id)).toMatchObject({ state: "waiting" });
    expect(await goalOf(subject)).toBe("g");
  });

  it("an effect whose target moved first writes nothing and ends the Wait superseded with its code", async () => {
    const fx = fixtureEffect("lost");
    registerWaitEffect("move_status", fx.handler);
    try {
      const thing = await session();
      const subject = await session();
      const id = await fixtureWait(subject, {
        moves: `focus_session:${thing}`,
      });
      await deliver(await closeThing(thing));
      expect(await drain()).toEqual(["superseded"]);
      expect(fx.calls).toHaveLength(1);
      // The effect's write was rolled back with the fire.
      expect(await goalOf(subject)).toBe("g");
      expect(await waitRow(id)).toMatchObject({
        state: "superseded",
        outcome_code: "fixture_moved",
      });
      // Terminal: the safety net and a redelivery never try it again.
      const sweepMinute = new Date();
      sweepMinute.setUTCMinutes(WAITS_SWEEP_MINUTE);
      await handleWaits({}, sweepMinute);
      await drain(sweepMinute);
      expect(
        await evaluateWait({ waitId: id, eventId: null, why: "event" })
      ).toBe("ended");
      // This Wait's own calls (the safety net also judged an earlier
      // test's fixture Wait, which this registration now reaches).
      expect(fx.calls.filter((c) => c.wait.id === id)).toHaveLength(1);
    } finally {
      registerWaitEffect("move_status", null);
    }
  });

  it("not_yet: met, but the effect's own re-check says not yet: nothing written, the Wait waits on and fires once on the next fact", async () => {
    let notYet = true;
    const fx = fixtureEffect();
    registerWaitEffect("move_status", {
      async apply(tx, input) {
        if (!notYet) return fx.handler.apply(tx, input);
        // A write before the answer: rolled back with it.
        await (tx as typeof db).execute(
          drizzleSql`update focus_sessions set goal = 'too early' where id = ${input.wait.subjectId}`
        );
        return { status: "not_yet" as const, outcomeCode: "fixture_not_yet" };
      },
    });
    try {
      const thing = await session();
      const subject = await session();
      const id = await fixtureWait(subject, {
        moves: `focus_session:${thing}`,
        to: "ended",
      });
      await deliver(await closeThing(thing));
      expect(await drain()).toEqual(["waiting"]);
      expect(await goalOf(subject)).toBe("g");
      expect(await waitRow(id)).toMatchObject({
        state: "waiting",
        outcome_code: null,
      });
      expect(await waitEvents(id)).toEqual(["wait.created"]);
      // Judged again (a redelivery): still not yet, still nothing written.
      expect(
        await evaluateWait({ waitId: id, eventId: null, why: "event" })
      ).toBe("waiting");
      expect(await waitEvents(id)).toEqual(["wait.created"]);

      // The thing is reopened and ends again; now the effect applies, once.
      notYet = false;
      await setSessionStatus(db, {
        sessionId: thing,
        from: "closed",
        to: "active",
        actor: HUMAN,
      });
      const again = await closeThing(thing);
      await deliver(again);
      expect(await drain()).toEqual(["fired"]);
      expect(await goalOf(subject)).toBe("effected");
      expect(await waitRow(id)).toMatchObject({
        state: "fired",
        outcome_code: "met",
      });
      expect(await waitEvents(id)).toEqual(["wait.created", "wait.fired"]);
      await deliver(again);
      await drain();
      expect(fx.calls.filter((c) => c.wait.id === id)).toHaveLength(1);
    } finally {
      registerWaitEffect("move_status", null);
    }
  });

  it("a handler that throws (a transient fault) rolls the fire back and leaves the Wait waiting, to be tried again", async () => {
    let fail = true;
    const fx = fixtureEffect();
    registerWaitEffect("move_status", {
      async apply(tx, input) {
        if (fail) throw new Error("connection reset");
        return fx.handler.apply(tx, input);
      },
    });
    try {
      const thing = await session();
      const subject = await session();
      const id = await fixtureWait(subject, {
        moves: `focus_session:${thing}`,
      });
      await closeThing(thing);
      await expect(
        evaluateWait({ waitId: id, eventId: null, why: "event" })
      ).rejects.toThrow("connection reset");
      expect(await waitRow(id)).toMatchObject({ state: "waiting" });
      fail = false;
      expect(
        await evaluateWait({ waitId: id, eventId: null, why: "event" })
      ).toBe("fired");
      expect(fx.calls[0]).toMatchObject({
        target: { subjectType: "focus_session", subjectId: subject },
      });
    } finally {
      registerWaitEffect("move_status", null);
    }
  });

  it("a lapse runs the registered onLapse effect (phase lapse, no cause) and ends the Wait lapsed", async () => {
    const fx = fixtureEffect();
    registerWaitEffect("move_status", fx.handler);
    try {
      const thing = await session();
      const subject = await session();
      const lapsesAt = new Date(Date.now() + DAY);
      const id = await fixtureWait(
        subject,
        { moves: `focus_session:${thing}` },
        { lapsesAt, onLapse: { kind: "move_status" } }
      );
      const past = offSweep(new Date(lapsesAt.getTime() + 60_000));
      await handleWaits({}, past);
      // Other tests' Waits may come due by then too: read this one's.
      expect(await drain(past)).toContain("lapsed");
      const mine = fx.calls.filter((c) => c.wait.id === id);
      expect(mine).toHaveLength(1);
      expect(mine[0]).toMatchObject({
        phase: "lapse",
        met: null,
        cause: null,
      });
      expect(await goalOf(subject)).toBe("lapse");
      expect(await waitRow(id)).toMatchObject({ state: "lapsed" });
    } finally {
      registerWaitEffect("move_status", null);
    }
  });

  it("R2's guard: a fact at the chain's cap ends the fixture Wait chain_depth; the effect never runs", async () => {
    const fx = fixtureEffect();
    registerWaitEffect("move_status", fx.handler);
    try {
      const thing = await session();
      const subject = await session();
      const id = await fixtureWait(subject, {
        moves: `focus_session:${thing}`,
      });
      const { transitions } = await setSessionStatus(db, {
        sessionId: thing,
        from: "active",
        to: "closed",
        actor: { kind: "system" },
        cause: {
          by: "reaction",
          reactionId: "r",
          transitionId: "t-seam-deep",
          chainId: "seam-deep",
          depth: MAX_AUTOMATION_CHAIN_DEPTH,
        },
      });
      await deliver(transitions[0]!);
      expect(await drain()).toEqual(["chain_depth"]);
      expect(fx.calls).toHaveLength(0);
      expect(await waitRow(id)).toMatchObject({
        state: "superseded",
        outcome_code: "chain_depth",
      });
    } finally {
      registerWaitEffect("move_status", null);
    }
  });

  it("the built-ins: a hold's resume serves no other origin, and neither built-in can be replaced", async () => {
    expect(() => registerWaitEffect("resume", fixtureEffect().handler)).toThrow(
      /built-in/
    );
    expect(() => registerWaitEffect("notify", fixtureEffect().handler)).toThrow(
      /built-in/
    );
    const thing = await session();
    const subject = await session("paused");
    const r = await createWait(db, {
      userId: "u1",
      subjectType: "focus_session",
      subjectId: subject,
      until: { moves: `focus_session:${thing}` },
      then: { kind: "resume" },
      origin: "fixture",
    });
    if (r.status !== "created") throw new Error(r.status);
    await deliver(await closeThing(thing));
    expect(await drain()).toEqual(["effect_unavailable"]);
    expect(await statusOf(subject)).toBe("paused");
    expect(await waitRow(r.wait.id)).toMatchObject({ state: "waiting" });
  });

  it("a hold's Wait dispatches a registered kind too (a check gate's re-grade), handed the hold re-read under its lock", async () => {
    const calls: WaitEffectInput[] = [];
    registerWaitEffect("regrade_gate", {
      async apply(_tx, input) {
        calls.push(input);
        return { status: "applied" };
      },
    });
    try {
      h.latest = { availableSince: at(-DAY), checkedAt: at(DAY) };
      const waiter = await session();
      await pause(waiter, { moves: "ai:available" }, { ref: "check:review" });
      const wait = await resumeWaitOf(waiter);
      expect(wait!.then).toEqual({ kind: "regrade_gate" });
      await wakeWaits({ refs: ["ai:available"] }, { eventId: null });
      // An earlier test's check gate waits on the AI too: read this one's.
      expect(await drain()).toContain("fired");
      const mine = calls.filter((c) => c.wait.subjectId === waiter);
      expect(mine).toHaveLength(1);
      expect(mine[0]!.hold).toMatchObject({
        subjectType: "focus_session",
        subjectId: waiter,
      });
      expect((await resumeWaitOf(waiter))!.state).toBe("fired");
    } finally {
      registerWaitEffect("regrade_gate", null);
    }
  });
});

describe("W-off-a/b: a check gate's Wait re-grades it, once, beside hold-resume", () => {
  /** What the api's regrader does for each session (default: still held). */
  let grade: (sessionId: string) => Promise<"passed" | "held" | "not_gate">;
  let graded: string[] = [];
  const gradesOf = (id: string) => graded.filter((g) => g === id).length;

  beforeAll(() => {
    registerAiHeldGateRegrader(async (held) => {
      graded.push(held.sessionId);
      return grade(held.sessionId);
    });
  });
  beforeEach(() => {
    graded = [];
    grade = async () => "held";
    h.history = [];
    registerWaitEffect("regrade_gate", regradeGateWaitEffect);
    // AI back by the pull, checked after every pause below.
    h.latest = { availableSince: at(-DAY), checkedAt: at(DAY) };
  });
  afterEach(() => {
    registerWaitEffect("regrade_gate", null);
  });

  async function gate(): Promise<{ id: string; waitId: string }> {
    const id = await session();
    await pause(id, { moves: "ai:available" }, { ref: "check:review" });
    const wait = await resumeWaitOf(id);
    expect(wait!.then).toEqual({ kind: "regrade_gate" });
    return { id, waitId: wait!.id };
  }
  /** The fan-out AI coming back makes, drained: the Wait's grade. */
  async function aiBack(now = new Date()): Promise<string[]> {
    await wakeWaits({ refs: ["ai:available"] }, { eventId: null });
    return drain(now);
  }

  it("the Wait grades first: hold-resume, woken by the same fact, finds it claimed and does not grade again", async () => {
    const { id, waitId } = await gate();
    expect(await aiBack()).toContain("deferred");
    expect(gradesOf(id)).toBe(1);
    await handleHoldResume({ devFact: "ai:available" });
    expect(gradesOf(id)).toBe(1);
    expect(await statusOf(id)).toBe("paused");
    expect((await waitRow(waitId)).state).toBe("waiting");
  });

  it("the race: the Wait and hold-resume, woken by the same fact at once, run the judge exactly once", async () => {
    const { id } = await gate();
    await Promise.all([
      aiBack(),
      handleHoldResume({ devFact: "ai:available" }),
    ]);
    expect(gradesOf(id)).toBe(1);
    expect(await statusOf(id)).toBe("paused");
  });

  it("hold-resume grades first: the Wait, woken by the same fact, finds it claimed and does not grade again", async () => {
    const { id } = await gate();
    await handleHoldResume({ devFact: "ai:available" });
    expect(gradesOf(id)).toBe(1);
    expect(await aiBack()).toContain("deferred");
    expect(gradesOf(id)).toBe(1);
  });

  it("still held on the same hold: the Wait is judged again after the AI service's cache (its own delayed job), and a pass then fires it, with no hold-resume", async () => {
    const { id, waitId } = await gate();
    const now = new Date();
    await aiBack(now);
    expect(gradesOf(id)).toBe(1);
    const again = h.history.find(
      (x) =>
        x.queue === WAITS_QUEUE &&
        (x.data as { waitId?: string }).waitId === waitId &&
        (x.options as { startAfter?: number } | null)?.startAfter != null
    );
    expect(again).toMatchObject({
      data: { waitId, eventId: null, why: "due" },
      options: {
        startAfter: AI_HOLD_RETRY_AFTER_S,
        singletonSeconds: AI_HOLD_RETRY_AFTER_S,
      },
    });
    expect(new Date((await waitRow(waitId)).until_at!).getTime()).toBe(
      now.getTime() + AI_HOLD_RETRY_AFTER_S * 1000
    );
    // Before its time, a wake grades nothing.
    expect(
      await handleWaits(
        again!.data as WaitsJobData,
        new Date(now.getTime() + 60_000)
      )
    ).toBe("deferred");
    expect(gradesOf(id)).toBe(1);
    // Its time: the AI service caught up, the check passes.
    grade = async (sessionId) => {
      await setSessionStatus(db, {
        sessionId,
        from: "paused",
        to: "active",
        actor: { kind: "system" },
      });
      return "passed";
    };
    expect(
      await handleWaits(
        again!.data as WaitsJobData,
        new Date(now.getTime() + (AI_HOLD_RETRY_AFTER_S + 1) * 1000)
      )
    ).toBe("fired");
    expect(gradesOf(id)).toBe(2);
    expect(await statusOf(id)).toBe("active");
    expect(await waitRow(waitId)).toMatchObject({
      state: "fired",
      outcome_code: "met",
    });
  });

  it("a grade that replaced the hold (re-held at the check) ends the old Wait as replaced; the new hold has its own", async () => {
    const { id, waitId } = await gate();
    grade = async (sessionId) => {
      await setSessionStatus(db, {
        sessionId,
        from: "paused",
        to: "paused",
        rehold: true,
        actor: { kind: "system" },
        hold: {
          on: "thing",
          ref: "check:review",
          until: { date: at(DAY) },
        },
      });
      return "held";
    };
    // The re-hold is a pause door: it ends the Wait of the hold it replaces
    // (cancelled, hold_replaced) in its own transaction, so the grade's
    // fire finds it ended.
    expect(await aiBack()).toContain("ended");
    expect(gradesOf(id)).toBe(1);
    expect(await waitRow(waitId)).toMatchObject({
      state: "cancelled",
      outcome_code: "hold_replaced",
    });
    const fresh = await resumeWaitOf(id);
    expect(fresh).toMatchObject({
      state: "waiting",
      then: { kind: "regrade_gate" },
    });
    expect(fresh!.id).not.toBe(waitId);
  });

  it("no longer at its gate (not_gate): the Wait ends superseded, left_pause", async () => {
    const { id, waitId } = await gate();
    grade = async () => "not_gate";
    expect(await aiBack()).toContain("superseded");
    expect(gradesOf(id)).toBe(1);
    expect(await waitRow(waitId)).toMatchObject({
      state: "superseded",
      outcome_code: "left_pause",
    });
  });

  it.each(["passes", "is re-held"] as const)(
    "the Wait ends first while hold-resume grades another gate (it %s): hold-resume finds its listed hold stale and does not grade it (review of #1952)",
    async (how) => {
      const a = await gate();
      const b = await gate();
      const seen: { first?: string } = {};
      grade = async (sessionId) => {
        if (!seen.first) {
          seen.first = sessionId;
          // Meanwhile the OTHER gate's own Wait grades it (this gate's Wait
          // is claimed by hold-resume: deferred).
          await aiBack();
          return "held";
        }
        if (how === "passes") {
          await setSessionStatus(db, {
            sessionId,
            from: "paused",
            to: "active",
            actor: { kind: "system" },
          });
          return "passed";
        }
        await setSessionStatus(db, {
          sessionId,
          from: "paused",
          to: "paused",
          rehold: true,
          actor: { kind: "system" },
          hold: {
            on: "thing",
            ref: "check:review",
            until: { date: at(DAY) },
          },
        });
        return "held";
      };
      await handleHoldResume({ devFact: "ai:available" });
      const other = seen.first === a.id ? b : a;
      expect(gradesOf(seen.first!)).toBe(1);
      // Graded once, by its Wait: hold-resume's claim found the Wait ended
      // and the hold it listed gone, so the judge was not called again.
      expect(gradesOf(other.id)).toBe(1);
      expect(await waitRow(other.waitId)).toMatchObject(
        how === "passes"
          ? { state: "fired" }
          : { state: "cancelled", outcome_code: "hold_replaced" }
      );
    }
  );

  it("a slow sweep: each claim's lease counts from the claim, not the job's start, so the Wait's own job cannot grade the same gate in parallel (review of #1952)", async () => {
    const a = await gate();
    const b = await gate();
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const seen: { first?: string } = {};
      grade = async (sessionId) => {
        if (!seen.first) {
          seen.first = sessionId;
          // This judge call took longer than a whole lease.
          vi.setSystemTime(Date.now() + (AI_HOLD_RETRY_AFTER_S + 30) * 1000);
        }
        return "held";
      };
      await handleHoldResume({ devFact: "ai:available" }, new Date());
      const second = seen.first === a.id ? b : a;
      expect(gradesOf(second.id)).toBe(1);
      const leaseEnd = new Date(
        (await waitRow(second.waitId)).until_at!
      ).getTime();
      expect(leaseEnd).toBeGreaterThanOrEqual(
        Date.now() + (AI_HOLD_RETRY_AFTER_S - 1) * 1000
      );
      // The Wait's own job, right now: the second gate is still claimed.
      await aiBack(new Date());
      expect(gradesOf(second.id)).toBe(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("a claim that ran out on a Wait whose fact is no longer in is released: the minute tick stops sending it every minute (review of #1952)", async () => {
    const { id, waitId } = await gate();
    const now = new Date();
    await handleHoldResume({ devFact: "ai:available" }, now);
    expect(gradesOf(id)).toBe(1);
    expect((await waitRow(waitId)).until_at).not.toBeNull();
    // AI went away again; the claim ran out; the tick sends it.
    h.latest = null;
    const after = new Date(now.getTime() + (AI_HOLD_RETRY_AFTER_S + 1) * 1000);
    expect(
      await handleWaits({ waitId, eventId: null, why: "due" }, after)
    ).toBe("waiting");
    expect(await waitRow(waitId)).toMatchObject({
      state: "waiting",
      until_at: null,
    });
    expect(gradesOf(id)).toBe(1);
  });
});

describe("W-off: hold-resume's evaluation switched off, only once its rule is met", () => {
  /** One reading of the metric `daysAgo` days back (value null = not measured). */
  async function reading(
    daysAgo: number,
    value: number | null,
    now = new Date()
  ) {
    await q(
      `insert into health_snapshots (id, metric_key, section, value, exact, mark, reason, detail, at)
       values ($1, $2, 'work', $3, true, 'ok', 'r', '{}'::jsonb, $4)`,
      [
        randomUUID(),
        HOLDS_WITHOUT_WAIT_METRIC,
        value,
        new Date(now.getTime() - daysAgo * DAY).toISOString(),
      ]
    );
  }
  /** The pod's owner asks the switch (the pod setting; null = no row). */
  async function ask(value: unknown) {
    await q(`delete from pod_settings`);
    if (value === null) return;
    // The test DDL gives the uuid key no default: the row names its id.
    await q(`insert into pod_settings (id, settings) values ($1, $2::jsonb)`, [
      randomUUID(),
      JSON.stringify({ [HOLD_RESUME_EVALUATION_SETTING]: value }),
    ]);
  }
  /** A clean week: one 0 a day, the oldest 8 days back. */
  async function cleanWeek(now = new Date()) {
    for (let d = 0; d <= HOLD_RESUME_OFF_CLEAN_DAYS; d++) {
      await reading(d + 0.01, 0, now);
    }
  }

  beforeEach(async () => {
    resetHoldResumeSwitchForTests();
    await q(`delete from health_snapshots`);
  });
  afterEach(async () => {
    await q(`delete from pod_settings`);
    resetHoldResumeSwitchForTests();
  });

  it("not asked: on, whatever the readings say", async () => {
    await cleanWeek();
    expect(await holdResumeSwitch(new Date(), null)).toMatchObject({
      off: false,
    });
  });

  it("asked, but the rule is not met: stays on (fail closed: too young a record, a gap, a reading not 0, a reading not measured)", async () => {
    const asked = "off";
    // No record at all.
    expect(await holdResumeSwitch(new Date(), asked)).toMatchObject({
      off: false,
      code: "too_young",
    });
    // Read daily for 3 days only: nothing before the window.
    for (let d = 0; d < 3; d++) await reading(d + 0.01, 0);
    expect((await holdResumeSwitch(new Date(), asked)).off).toBe(false);
    // A clean week, but one reading was not 0.
    await q(`delete from health_snapshots`);
    await cleanWeek();
    await reading(2.5, 1);
    expect(await holdResumeSwitch(new Date(), asked)).toMatchObject({
      off: false,
      code: "not_zero",
      reason: expect.stringContaining("not 0"),
    });
    // ...or could not be measured.
    await q(`delete from health_snapshots`);
    await cleanWeek();
    await reading(2.5, null);
    expect((await holdResumeSwitch(new Date(), asked)).off).toBe(false);
    // An old record, but a day with no reading inside the week: a gap.
    await q(`delete from health_snapshots`);
    for (let d = 0; d <= HOLD_RESUME_OFF_CLEAN_DAYS; d++) {
      if (d !== 3) await reading(d + 0.01, 0);
    }
    expect(await holdResumeSwitch(new Date(), asked)).toMatchObject({
      off: false,
      code: "gap",
      reason: expect.stringContaining("a gap is not a 0"),
    });
    // The tick stopped: the newest reading is 2 days old.
    await q(`delete from health_snapshots`);
    for (let d = 2; d <= HOLD_RESUME_OFF_CLEAN_DAYS + 1; d++) {
      await reading(d + 0.01, 0);
    }
    expect((await holdResumeSwitch(new Date(), asked)).off).toBe(false);
    // The rule met.
    await q(`delete from health_snapshots`);
    await cleanWeek();
    expect(await holdResumeSwitch(new Date(), asked)).toMatchObject({
      off: true,
      code: "clean",
    });
  });

  it("asked before its rule is met, hold-resume still resumes a hold", async () => {
    await ask("off");
    for (let d = 0; d < 3; d++) await reading(d + 0.01, 0);
    const waiter = await session();
    await pause(waiter, { date: at(30_000) });
    await handleHoldResume({}, new Date(Date.now() + 60_000));
    expect(await statusOf(waiter)).toBe("active");
  });

  it("switched off: hold-resume resumes nothing, and every kind of hold resumes through its Waits alone (move, PR, main, job, answer, proposal, date, AI); a depth-capped pause stays paused with its notice", async () => {
    await ask("off");
    await cleanWeek();
    expect((await holdResumeSwitch()).off).toBe(true);
    const later = offSweep(new Date(Date.now() + 60_000));
    const soon = (ms: number) => new Date(Date.now() + ms);
    const fact = async (type: string, data: unknown, when: Date) => {
      const id = randomUUID();
      await q(
        `insert into events (id, type, user_id, subject_id, subject_type, data, timestamp)
         values ($1, $2, 'u1', $3, 'observation', $4::jsonb, $5)`,
        [id, type, randomUUID(), JSON.stringify(data), when.toISOString()]
      );
      return id;
    };
    const REPO = "acme/switch-off";
    h.latest = { availableSince: at(-DAY), checkedAt: at(DAY) };

    // The pauses, each on one kind.
    const thing = await session();
    const onMove = await session();
    await pause(onMove, { moves: `focus_session:${thing}` });
    const onPr = await session();
    await pause(onPr, { moves: `pr:${REPO}#5` });
    const onMain = await session();
    await pause(onMain, { moves: `main:${REPO}` });
    const onJob = await session();
    await pause(onJob, { moves: "job:switch-off" });
    const onAnswer = await session("active", "u1", [
      { key: "host", label: "Host", owner: "human" },
    ]);
    await pause(onAnswer, { moves: `answer:${onAnswer}/host` });
    const onProposal = await session();
    const proposalId = randomUUID();
    await q(
      `insert into proposals (id, target_type, proposal_type, data, status, session_id, created_at, updated_at)
       values ($1, 'entity', 'create', '{"actsWithAccountOf":null}'::jsonb, 'pending', $2, now(), now())`,
      [proposalId, onProposal]
    );
    await pause(onProposal, { moves: `proposal:${proposalId}` });
    const onDate = await session();
    await pause(onDate, { date: at(30_000) });
    const onAi = await session();
    await pause(onAi, { moves: "ai:available" });
    const capped = await session();
    const deepThing = await session();
    await pause(capped, { moves: `focus_session:${deepThing}` });
    const all = [
      onMove,
      onPr,
      onMain,
      onJob,
      onAnswer,
      onProposal,
      onDate,
      onAi,
    ];
    h.sent = [];

    // The facts.
    const moved = (
      await setSessionStatus(db, {
        sessionId: thing,
        from: "active",
        to: "closed",
        actor: HUMAN,
      })
    ).transitions[0]!;
    const prFact = await fact(
      "dev.pr_merged",
      {
        repo: REPO,
        number: 5,
        url: `https://github.com/${REPO}/pull/5`,
        intoDefault: true,
      },
      soon(1_000)
    );
    const mainFact = await fact(
      "dev.repo_snapshot",
      {
        repo: REPO,
        observedAt: soon(2_000).toISOString(),
        main: { health: "ok" },
      },
      soon(2_000)
    );
    const jobFact = await fact(
      "ci.finished",
      {
        repo: REPO,
        sha: "b".repeat(40),
        status: "success",
        workflow: "devbox switch-off",
      },
      soon(3_000)
    );
    await q(
      `update focus_sessions set expected_outputs = $2::jsonb where id = $1`,
      [
        onAnswer,
        JSON.stringify([
          {
            key: "host",
            label: "Host",
            owner: "human",
            answer: { text: "Hetzner", answeredBy: "u1", answeredAt: at(0) },
          },
        ]),
      ]
    );
    await q(`update proposals set status = 'approved' where id = $1`, [
      proposalId,
    ]);
    const decided = {
      transitionId: randomUUID(),
      subjectType: "proposal",
      subjectId: proposalId,
      to: "approved",
      category: "done",
    } as unknown as AnyTransitionPayload;
    const deep = (
      await setSessionStatus(db, {
        sessionId: deepThing,
        from: "active",
        to: "closed",
        actor: { kind: "system" },
        cause: {
          by: "reaction",
          reactionId: "r",
          transitionId: "t-off-deep",
          chainId: "off-deep",
          depth: MAX_AUTOMATION_CHAIN_DEPTH,
        },
      })
    ).transitions[0]!;

    // hold-resume, every way it is woken: switched off, it resumes nothing.
    await handleHoldResume({}, later);
    await handleHoldResume({ devFact: `pr:${REPO}#5` }, later);
    await handleHoldResume({ devFact: "ai:available" }, later);
    await handleHoldResume({ waits: { sessionId: onAnswer } }, later);
    for (const id of [...all, capped]) {
      expect(await statusOf(id)).toBe("paused");
    }

    // The Waits, woken as production wakes them.
    await deliver(moved);
    await wakeWaits({ refs: [`pr:${REPO}#5`] }, { eventId: prFact });
    await wakeWaits({ refs: [`main:${REPO}`] }, { eventId: mainFact });
    await wakeWaits({ refs: ["job:switch-off"] }, { eventId: jobFact });
    await wakeWaits({ answerSessionId: onAnswer }, { eventId: null });
    await deliver(decided);
    await wakeWaits({ refs: ["ai:available"] }, { eventId: null });
    await deliver(deep);
    await handleWaits({}, later);
    await drain(later);
    for (const id of all) {
      expect({ id, status: await statusOf(id) }).toEqual({
        id,
        status: "active",
      });
    }
    // The depth-capped pause: never resumed (terminal), its owner's notice
    // is the durable wait.superseded row (chain_depth).
    expect(await statusOf(capped)).toBe("paused");
    const cappedWait = await resumeWaitOf(capped);
    expect(cappedWait).toMatchObject({
      state: "superseded",
      outcome_code: "chain_depth",
    });
    expect(await waitEvents(cappedWait!.id)).toEqual([
      "wait.created",
      "wait.superseded",
    ]);
  });

  it("W-off-d: switched off, a depth-capped pause stays paused for good (no hold-resume wake, no Waits tick, sweep or safety net resumes it); its owner's notice is the durable wait.superseded row, and it is counted ended, never unbound", async () => {
    await ask("off");
    await cleanWeek();
    expect((await holdResumeSwitch()).off).toBe(true);
    // A hold's Waits are its mover's (the pause transition's `userId`, as
    // `listHolds` reads it): the agent pauses for u1, who owns the session.
    const OWNER = AGENT.userId;
    const capped = await session("active", OWNER);
    const deepThing = await session();
    await pause(capped, { moves: `focus_session:${deepThing}` });
    // What it waits on moves at the chain's cap.
    const deep = (
      await setSessionStatus(db, {
        sessionId: deepThing,
        from: "active",
        to: "closed",
        actor: { kind: "system" },
        cause: {
          by: "reaction",
          reactionId: "r",
          transitionId: "t-w-off-d",
          chainId: "w-off-d",
          depth: MAX_AUTOMATION_CHAIN_DEPTH,
        },
      })
    ).transitions[0]!;
    const later = offSweep(new Date(Date.now() + 60_000));
    await deliver(deep);
    await drain(later);
    const capWait = await resumeWaitOf(capped);
    expect(capWait).toMatchObject({
      state: "superseded",
      outcome_code: "chain_depth",
    });

    // Every later path, switched off: hold-resume however it is woken, the
    // Waits' tick, their sweep minute and their safety net, hours later.
    for (const hours of [1, 25, 24 * HOLD_RESUME_SAFETY_LAPSE_DAYS + 1]) {
      const at = new Date(Date.now() + hours * 3_600_000);
      await handleHoldResume({}, at);
      await handleHoldResume({ waits: { sessionId: capped } }, at);
      await handleWaits({}, at);
      const sweepAt = new Date(at);
      sweepAt.setUTCMinutes(WAITS_SWEEP_MINUTE);
      await handleWaits({}, sweepAt);
      await drain(sweepAt);
      expect(await statusOf(capped)).toBe("paused");
    }
    // Terminal: no Wait of the hold came back.
    expect(
      (await waitsOf(capped)).filter((w) => w.state === "waiting")
    ).toEqual([]);

    // The owner's notice: ONE durable row, the owner's, on that Wait.
    const notice = await q<{ user_id: string; outcome: unknown }>(
      `select user_id, data->>'outcomeCode' as outcome from events
        where subject_type = 'wait' and subject_id = $1 and type = 'wait.superseded'`,
      [capWait!.id]
    );
    expect(notice.rows).toEqual([{ user_id: OWNER, outcome: "chain_depth" }]);

    // Counted apart (ended), never unbound: it does not turn the switch
    // back on (the health metric's value is the unbound count).
    const found = await holdsWithoutWaits(db);
    expect(found.ended.map((x) => x.subjectId)).toContain(capped);
    expect(found.unbound.map((x) => x.subjectId)).not.toContain(capped);
  });

  it("the switch is asked in any case: OFF, Off and off (spaces trimmed) all ask it; anything else does not", async () => {
    await cleanWeek();
    for (const v of ["OFF", "Off", " off "]) {
      expect((await holdResumeSwitch(new Date(), v)).off).toBe(true);
    }
    for (const v of ["", "no", "of", "0"]) {
      expect((await holdResumeSwitch(new Date(), v)).off).toBe(false);
    }
  });

  it("the ask is a pod setting, read at runtime (never the env): no row, a value that is not a string, or anything but off keeps it on; the owner's off takes without a restart", async () => {
    await cleanWeek();
    await ask(null);
    expect(await holdResumeSwitch()).toMatchObject({
      off: false,
      code: "not_asked",
      reason: "the switch-off was not asked",
    });
    for (const v of [true, 0, { off: true }, "on"]) {
      await ask(v);
      expect((await holdResumeSwitch()).off).toBe(false);
    }
    await ask("off");
    expect((await holdResumeSwitch()).off).toBe(true);
    // The owner turns it back on: the next read (no restart) answers on.
    await ask("on");
    expect((await holdResumeSwitch()).off).toBe(false);
  });

  it("switched off, a hold with NO Wait (its bind refused or failed) still resumes through hold-resume, never stranded; a hold with its Wait is left to the Wait", async () => {
    await ask("OFF");
    await cleanWeek();
    expect((await holdResumeSwitch()).off).toBe(true);
    const unbound = await session();
    await pause(unbound, { date: at(30_000) });
    // As a hold that lost its Wait after the switch: no Wait, no waitId.
    await q(`delete from waits where subject_id = $1`, [unbound]);
    await q(
      `update lifecycle_transition_outbox
          set transition = jsonb_set(transition, '{hold}', (transition->'hold') - 'waitId' - 'reviewWaitId')
        where transition->>'subjectId' = $1`,
      [unbound]
    );
    expect((await movesOf(unbound)).at(-1)!.hold!.waitId).toBeUndefined();
    const bound = await session();
    await pause(bound, { date: at(30_000) });
    expect(await resumeWaitOf(bound)).toMatchObject({ state: "waiting" });

    await handleHoldResume({}, new Date(Date.now() + 60_000));
    expect(await statusOf(unbound)).toBe("active");
    // The bound one is the Wait's: hold-resume left it.
    expect(await statusOf(bound)).toBe("paused");
    expect(await resumeWaitOf(bound)).toMatchObject({ state: "waiting" });
  });

  it("a hold recorded before W2 (no waitId) but served by a backfilled Wait is its Wait's: switched off, hold-resume neither grades nor resumes it; switched on, it claims that Wait before grading (review of #1953)", async () => {
    const graded: string[] = [];
    registerAiHeldGateRegrader(async (held) => {
      graded.push(held.sessionId);
      return "held";
    });
    registerWaitEffect("regrade_gate", regradeGateWaitEffect);
    h.latest = { availableSince: at(-DAY), checkedAt: at(DAY) };
    try {
      /** As a pod whose hold predates W2: the Wait stands (backfilled), the hold names none. */
      const preW2 = async (id: string) => {
        await q(
          `update lifecycle_transition_outbox
              set transition = jsonb_set(transition, '{hold}', (transition->'hold') - 'waitId' - 'reviewWaitId')
            where transition->>'subjectId' = $1`,
          [id]
        );
        expect((await movesOf(id)).at(-1)!.hold!.waitId).toBeUndefined();
        expect(await resumeWaitOf(id)).toMatchObject({ state: "waiting" });
      };
      const gateOn = await session();
      await pause(gateOn, { moves: "ai:available" }, { ref: "check:review" });
      await preW2(gateOn);
      const dated = await session();
      await pause(dated, { date: at(30_000) });
      await preW2(dated);

      // Switched on (the dual-run): hold-resume claims the found Wait, so
      // the Wait, woken by the same fact, does not grade again.
      await handleHoldResume({ devFact: "ai:available" });
      expect(graded.filter((g) => g === gateOn)).toHaveLength(1);
      await wakeWaits({ refs: ["ai:available"] }, { eventId: null });
      expect(await drain()).toContain("deferred");
      expect(graded.filter((g) => g === gateOn)).toHaveLength(1);

      // Switched off: both are their Waits'; hold-resume touches neither.
      await ask("off");
      resetHoldResumeSwitchForTests();
      await cleanWeek();
      const later = new Date(Date.now() + (AI_HOLD_RETRY_AFTER_S + 60) * 1000);
      await handleHoldResume({ devFact: "ai:available" }, later);
      await handleHoldResume({}, later);
      expect(graded.filter((g) => g === gateOn)).toHaveLength(1);
      expect(await statusOf(dated)).toBe("paused");
    } finally {
      registerWaitEffect("regrade_gate", null);
    }
  });
});
