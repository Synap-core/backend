/**
 * A HOLD THAT ASKED TO WAKE ITS AGENT WAKES IT, ONCE, WHEN THE POD RESUMES IT
 * — through its WAKE WAIT (plan "One wake door", D1a).
 *
 * Founder (27 Nov 2026): a pause may ask to wake the agent that holds the
 * session (`hold.wake`). The wake used to run from the resume's follow-up,
 * after the resume committed, at most once: a crash in between lost it. The
 * pause now binds a Wait (`until` the session is active again, `then:
 * wake_session`), and THE wake door runs as that Wait's effect
 * (`wakeSessionWaitEffect` → `wakeSessionHolder`), outside a transaction
 * under the Wait's claim.
 *
 * Through the REAL pause door (`setSessionStatus`: the hold and its Waits in
 * the same transaction), the REAL hold-resume worker (`handleHoldResume`),
 * the REAL api follow-up in its slot, the REAL Wait evaluator
 * (`evaluateWait`) with the REAL effect registered as apps/api does at boot,
 * the REAL room post door, the REAL wake target rule and the REAL door, on
 * one PGlite:
 *  - the pause binds the wake Wait under today's key
 *    (`hold-resume-wake:<transition that recorded the hold>`); a pause
 *    without `wake` binds none; a re-hold replaces it (its own key); the
 *    boot backfill gives a hold bound before the wake Wait existed only its
 *    wake Wait, never touching its live resume Wait;
 *  - the resume itself wakes nobody (the follow-up's wake is gone, so no
 *    double wake); the Wait then wakes the pod-run agent ONCE, told why (what
 *    moved) and what it waited on, fenced as data; the Wait evaluated again,
 *    or its effect replayed under the same key, wakes nobody again;
 *  - a crash between the resume and its follow-up no longer loses the wake:
 *    the Wait is still waiting, and the safety net fires it;
 *  - a person's own resume wakes nobody (only a resume the pod made wakes);
 *  - a wake that fails after its note is judged again later, never thrown:
 *    its retry reaches the agent again under the SAME note (`holderWake`
 *    stays `pending` until the agent is reached, then `woken`);
 *  - a dev hold's wake says which fact ended it (a red run fenced);
 *  - the door's answers end the Wait as the code map says (`wakeAnswerOf`);
 *  - the door: a closed session or one with no agent wakes nobody and says
 *    so; a burst past the cap is held.
 *
 * Stubbed, and why: the IS turn door (`triggerAutoRespond`, CAPTURED — the
 * call and its named agent are what is under test; pg-boss + IS resolution
 * are its own suite), the stage runner's tool re-check (its own suite),
 * event fan-out and realtime transports (no transport here: the Wait is
 * evaluated by calling the evaluator, as its job does), the channel
 * visibility predicate (its own suite).
 */
import { describe, it, expect, vi, beforeAll, beforeEach } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => {
  process.env.DATABASE_URL ??= "postgresql://test:test@localhost:5432/test";
  const state = {
    client: null as null | {
      exec: (sql: string) => Promise<unknown>;
      query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
    },
    db: null as unknown,
    triggers: [] as Array<Record<string, unknown>>,
    /** What the IS turn door answers (false = it could not queue the turn). */
    triggerAnswer: true,
    /** The stage runner's tool re-check throws (an earlier follow-up fails). */
    recheckThrows: false,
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
  return {
    ...actual,
    db: await h.init(),
    getDb: async () => h.init(),
    oweMessageEvent: async () => null,
    dispatchMessageEvent: async () => undefined,
  };
});
vi.mock("@synap/jobs", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  broadcastNotification: vi.fn(async () => undefined),
}));
vi.mock("@synap/events", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  dispatchLifecycleTransition: vi.fn(async () => undefined),
  getBoss: () => ({ send: async () => null }),
}));
vi.mock("../../../lib/event-helpers.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  logRequested: async () => undefined,
}));
vi.mock("../../../utils/domain-event-bridge.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  emitHubRealtimeEvent: vi.fn(),
}));
vi.mock("../../../utils/chat-realtime-broadcast.js", () => ({
  emitChatEvent: () => undefined,
}));
vi.mock("../../../notifications/expo-push.js", () => ({
  sendExpoPush: async () => ({ sent: 1, revoked: 0, failed: 0 }),
}));
vi.mock("../../../utils/channel-visibility.js", async (importOriginal) => {
  const { sql } = await import("drizzle-orm");
  return {
    ...(await importOriginal<
      typeof import("../../../utils/channel-visibility.js")
    >()),
    channelVisibilityWhere: () => sql`true`,
  };
});
vi.mock("../../playbooks/stage-runner.js", () => ({
  recheckStageTools: async () => {
    if (h.recheckThrows) throw new Error("tool re-check failed");
  },
}));
vi.mock("../../../utils/trigger-auto-respond.js", () => ({
  triggerAutoRespond: async (p: Record<string, unknown>) => {
    h.triggers.push(p);
    return h.triggerAnswer;
  },
}));

import { pgliteAllTablesDdl } from "../../../__tests__/pglite-ddl.js";
import {
  backfillHoldWaits,
  db,
  eq,
  setSessionStatus,
  waitRecordOf,
} from "@synap/database";
import { waits } from "@synap/database/schema";
import {
  handleHoldResume,
  registerHoldResumeFollowUp,
} from "@synap/jobs/workers/hold-resume.js";
import { evaluateWait, registerWaitEffect } from "@synap/jobs/workers/waits.js";
import { holdResumeFollowUp } from "../../lifecycle/hold-resume-follow-up.js";
import {
  listSessionChanges,
  type SessionChangeKind,
} from "../session-changes.js";
import {
  WAKE_FAILED_AGAIN_MAX_S,
  WAKE_FAILED_AGAIN_MIN_S,
  WAKE_HELD_AGAIN_S,
  wakeAnswerOf,
  wakeSessionWaitEffect,
} from "../wake-session-wait.js";

const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

const OWNER = randomUUID();
const POD_AGENT = randomUUID();
/** An agent on a computer (its own door key: `pull`), as claude-web is. */
const PULL_AGENT = randomUUID();

/** An active session in its own room, worked by `agentIds`. */
async function session(
  agentIds: string[] = [POD_AGENT],
  status = "active"
): Promise<{ sessionId: string; channelId: string }> {
  const channelId = randomUUID();
  await q(
    `insert into channels (id, user_id, channel_type, title, created_at, updated_at)
     values ($1, $2, 'group', 'Sign the lease', now(), now())`,
    [channelId, OWNER]
  );
  const sessionId = randomUUID();
  await q(
    `insert into focus_sessions
       (id, user_id, title, goal, status, expected_outputs, criteria, metadata, agent_ids, channel_id, started_at, created_at, updated_at)
     values ($1, $2, 'Sign the lease', 'Sign the lease', $3, '[]'::jsonb, '[]'::jsonb, '{}'::jsonb, $4, $5, now(), now(), now())`,
    [sessionId, OWNER, status, agentIds, channelId]
  );
  return { sessionId, channelId };
}

/** Pause the session until `thing` moves, through the real door. */
async function pauseUntilMoved(
  sessionId: string,
  thing: string,
  wake?: boolean
): Promise<void> {
  await setSessionStatus(
    h.db as never,
    {
      sessionId,
      from: "active",
      to: "paused",
      actor: { kind: "human", userId: OWNER },
      hold: {
        on: "thing",
        ref: `entity:${thing}`,
        reason: "Waits for the signed contract",
        until: { moves: `entity:${thing}` },
        ...(wake === undefined ? {} : { wake }),
      },
    } as never
  );
}

/** The awaited thing moved: the worker's awaited-move path. */
const moved = (thing: string) =>
  handleHoldResume({
    awaiting: {
      subjectType: "entity",
      subjectId: thing,
      to: "done",
      category: "done",
    },
  });

const statusOf = async (sessionId: string) =>
  (
    await q<{ status: string }>(
      `select status from focus_sessions where id = $1`,
      [sessionId]
    )
  ).rows[0]!.status;
const roomOf = async (channelId: string) =>
  (
    await q<{ id: string; role: string; content: string }>(
      `select id, role, content from messages where channel_id = $1 order by timestamp`,
      [channelId]
    )
  ).rows;
const holdTransitionOf = async (sessionId: string) =>
  (
    await q<{ id: string; hold: Record<string, unknown> }>(
      `select transition->>'transitionId' as id, transition->'hold' as hold
         from lifecycle_transition_outbox
        where transition->>'subjectId' = $1 and transition->>'to' = 'paused'
        order by (transition->>'recordedAt') desc limit 1`,
      [sessionId]
    )
  ).rows[0]!;

/** The holder notes' marks in a room (`metadata.holderWake`), oldest first. */
const noteMarksOf = async (channelId: string) =>
  (
    await q<{ mark: string | null }>(
      `select metadata->>'holderWake' as mark from messages where channel_id = $1 order by timestamp`,
      [channelId]
    )
  ).rows.map((r) => r.mark);

/** The session's hold wake Wait (the newest), as the table holds it. */
const wakeWaitOf = async (sessionId: string) =>
  (
    await q<{
      id: string;
      state: string;
      origin: string;
      until_ref: string;
      until_to: string | null;
      then: { kind: string; params?: Record<string, unknown> };
      outcome_code: string | null;
      until_at: string | null;
    }>(
      `select id, state, origin, until_ref, until_to, "then", outcome_code, until_at
         from waits
        where subject_type = 'focus_session' and subject_id = $1
          and "then"->>'kind' = 'wake_session'
        order by created_at desc limit 1`,
      [sessionId]
    )
  ).rows[0];

/** The Wait evaluated as its job does (`why`: a fact, or the safety net). */
const evaluate = (
  waitId: string,
  why: "event" | "sweep" = "event",
  now: Date = new Date()
) => evaluateWait({ waitId, eventId: null, why }, now);

beforeAll(async () => {
  await h.init();
  await h.client!.exec(pgliteAllTablesDdl());
  await q(
    `insert into users (id, name, email, user_type) values ($1, 'Founder', 'f@x', 'human')`,
    [OWNER]
  );
  // A pod-run agent: an agent user with a type, no key of its own, no binding.
  await q(
    `insert into users (id, name, email, user_type, agent_type, agent_metadata, created_by_user_id)
     values ($1, 'Researcher', 'r@x', 'agent', 'researcher', '{}'::jsonb, $2)`,
    [POD_AGENT, OWNER]
  );
  await q(
    `insert into users (id, name, email, user_type, agent_type, agent_metadata, created_by_user_id)
     values ($1, 'Claude (Web)', 'w@x', 'agent', 'claude-web', '{}'::jsonb, $2)`,
    [PULL_AGENT, OWNER]
  );
  await q(
    `insert into api_keys (id, user_id, key_type, linked_user_id) values ($1, $2, 'hub_inbound', $3)`,
    [randomUUID(), PULL_AGENT, OWNER]
  );
  // The api's follow-up in the worker's slot, and the wake as a Wait's
  // effect, as apps/api registers them at boot.
  registerHoldResumeFollowUp((resumed) => holdResumeFollowUp(resumed));
  registerWaitEffect("wake_session", wakeSessionWaitEffect);
}, 120_000);

beforeEach(() => {
  h.triggers = [];
  h.triggerAnswer = true;
  h.recheckThrows = false;
});

describe("a hold that asked to wake its agent: its wake Wait", () => {
  it("is bound with the pause, under today's key; a pause without `wake` binds none", async () => {
    const { sessionId } = await session();
    await pauseUntilMoved(sessionId, randomUUID(), true);
    const held = await holdTransitionOf(sessionId);
    expect(held.hold).toMatchObject({ wake: true });
    const w = await wakeWaitOf(sessionId);
    expect(w).toMatchObject({
      state: "waiting",
      origin: "hold_wake",
      until_ref: `focus_session:${sessionId}`,
      until_to: "active",
    });
    expect(w!.then.params).toMatchObject({
      idempotencyKey: `hold-resume-wake:${held.id}`,
      hold: { on: "thing", reason: "Waits for the signed contract" },
    });

    const quiet = await session();
    await pauseUntilMoved(quiet.sessionId, randomUUID());
    expect(await wakeWaitOf(quiet.sessionId)).toBeUndefined();
  });

  it("a re-hold (same since and until) replaces the old pause's wake Wait with its own key", async () => {
    const { sessionId } = await session();
    const thing = randomUUID();
    await pauseUntilMoved(sessionId, thing, true);
    const first = await holdTransitionOf(sessionId);
    await setSessionStatus(
      h.db as never,
      {
        sessionId,
        from: "paused",
        to: "paused",
        rehold: true,
        actor: { kind: "human", userId: OWNER },
        hold: {
          on: "thing",
          ref: `entity:${thing}`,
          reason: "Still waits for the signed contract",
          until: { moves: `entity:${thing}` },
          wake: true,
        },
      } as never
    );
    // The re-hold's own transition (paused → paused).
    const second = (
      await q<{ id: string }>(
        `select transition->>'transitionId' as id from lifecycle_transition_outbox
          where transition->>'subjectId' = $1
            and transition->>'from' = 'paused' and transition->>'to' = 'paused'`,
        [sessionId]
      )
    ).rows[0]!;
    expect(second.id).not.toBe(first.id);
    const rows = (
      await q<{ state: string; outcome_code: string | null; key: string }>(
        `select state, outcome_code, "then"->'params'->>'idempotencyKey' as key
           from waits
          where subject_type = 'focus_session' and subject_id = $1
            and "then"->>'kind' = 'wake_session'`,
        [sessionId]
      )
    ).rows;
    expect(rows).toHaveLength(2);
    expect(rows).toEqual(
      expect.arrayContaining([
        {
          state: "cancelled",
          outcome_code: "hold_replaced",
          key: `hold-resume-wake:${first.id}`,
        },
        {
          state: "waiting",
          outcome_code: null,
          key: `hold-resume-wake:${second.id}`,
        },
      ])
    );
  });

  it("the boot backfill gives a bound hold only its missing wake Wait, never re-binding its live resume Wait", async () => {
    const { sessionId } = await session();
    await pauseUntilMoved(sessionId, randomUUID(), true);
    const held = await holdTransitionOf(sessionId);
    const resumeWaitId = held.hold.waitId as string;
    expect(resumeWaitId).toBeTruthy();
    // A pause bound before the wake Wait existed: no wake Wait; and a live
    // resume Wait that is not exactly what today's inputs would make.
    await q(`delete from waits where id = $1`, [
      (await wakeWaitOf(sessionId))!.id,
    ]);
    await q(
      `update waits set lapses_at = lapses_at + interval '1 day' where id = $1`,
      [resumeWaitId]
    );

    await backfillHoldWaits(h.db as never);

    const resume = (
      await q<{ state: string }>(`select state from waits where id = $1`, [
        resumeWaitId,
      ])
    ).rows[0];
    expect(resume).toEqual({ state: "waiting" });
    const w = await wakeWaitOf(sessionId);
    expect(w).toMatchObject({ state: "waiting", origin: "hold_wake" });
    expect(w!.then.params).toMatchObject({
      idempotencyKey: `hold-resume-wake:${held.id}`,
    });
    // A second boot makes nothing more (the hold's waiting Waits: its
    // resume, its default review and its one wake, counted before and after).
    const waiting = async () =>
      (
        await q<{ n: number; wakes: number }>(
          `select count(*)::int as n,
                  (count(*) filter (where "then"->>'kind' = 'wake_session'))::int as wakes
             from waits where subject_id = $1 and state = 'waiting'`,
          [sessionId]
        )
      ).rows[0]!;
    const once = await waiting();
    expect(once.wakes).toBe(1);
    await backfillHoldWaits(h.db as never);
    expect(await waiting()).toEqual(once);
  });

  it("wakes the session's agent exactly once after the pod resumed it, with why and what it waited on", async () => {
    const thing = randomUUID();
    const { sessionId, channelId } = await session();
    await pauseUntilMoved(sessionId, thing, true);

    expect(await moved(thing)).toMatchObject({ resumed: 1 });
    expect(await statusOf(sessionId)).toBe("active");
    // The resume itself wakes nobody: the follow-up's wake is gone, so the
    // Wait's is the only one (no double wake).
    expect(h.triggers).toHaveLength(0);
    const w = await wakeWaitOf(sessionId);
    expect(w!.state).toBe("waiting");

    expect(await evaluate(w!.id)).toBe("fired");
    // ONE turn, for the agent working the session, in its session.
    expect(h.triggers).toHaveLength(1);
    expect(h.triggers[0]).toMatchObject({
      channelId,
      focusSessionId: sessionId,
      agentType: "researcher",
      sourceUserId: OWNER,
    });
    const content = String(h.triggers[0]!.content);
    expect(content).toContain(
      `This session resumed. What it waited on (entity:${thing}) moved to done.`
    );
    // What the pauser wrote reaches the agent as fenced data.
    expect(content).toMatch(
      /BEGIN UNTRUSTED CONTENT[\s\S]*Waits for the signed contract[\s\S]*END UNTRUSTED CONTENT/
    );
    // The note it is woken at is in the room, written by the pod, its wake done.
    const room = await roomOf(channelId);
    expect(room).toHaveLength(1);
    expect(await noteMarksOf(channelId)).toEqual(["woken"]);
    expect(room[0]).toMatchObject({
      id: h.triggers[0]!.userMessageId,
      role: "system",
    });

    // Evaluated again (a redelivered fact): the Wait has ended.
    expect(await evaluate(w!.id, "sweep")).toBe("ended");
    // The same move delivered to hold-resume again: nothing is held.
    expect(await moved(thing)).toMatchObject({ resumed: 0 });
    // The effect replayed under the same key (a second runner): already.
    const [row] = await db.select().from(waits).where(eq(waits.id, w!.id));
    const resume = (
      await q<{ id: string }>(
        `select transition_id as id from lifecycle_transition_outbox
          where transition->>'subjectId' = $1 and transition->>'to' = 'active'`,
        [sessionId]
      )
    ).rows[0]!;
    const record = waitRecordOf(row!);
    expect(
      await wakeSessionWaitEffect.run({
        wait: record,
        effect: record.then,
        target: { subjectType: "focus_session", subjectId: sessionId },
        phase: "fire",
        met: {
          by: "moved",
          move: {
            to: "active",
            category: "active",
            recordedAt: new Date().toISOString(),
            transitionId: resume.id,
          },
        },
        hold: null,
        cause: null,
        settledEventId: null,
        now: new Date(),
      })
    ).toEqual({ status: "applied" });
    expect(h.triggers).toHaveLength(1);
    expect(await roomOf(channelId)).toHaveLength(1);
  });

  it("without `wake`, resumes and wakes nobody, as before", async () => {
    const thing = randomUUID();
    const { sessionId, channelId } = await session();
    await pauseUntilMoved(sessionId, thing);
    expect((await holdTransitionOf(sessionId)).hold).not.toHaveProperty("wake");

    expect(await moved(thing)).toMatchObject({ resumed: 1 });
    expect(await statusOf(sessionId)).toBe("active");
    expect(h.triggers).toHaveLength(0);
    expect(await roomOf(channelId)).toHaveLength(0);
  });

  it("a crash between the resume and its follow-up loses nothing: the Wait still waits, and the safety net wakes the agent once", async () => {
    h.recheckThrows = true;
    const thing = randomUUID();
    const { sessionId } = await session();
    await pauseUntilMoved(sessionId, thing, true);

    // The follow-up fails after the resume committed (what a crash there
    // looks like): the job fails, nobody was woken...
    await expect(moved(thing)).rejects.toThrow("tool re-check failed");
    expect(await statusOf(sessionId)).toBe("active");
    expect(h.triggers).toHaveLength(0);
    // ...and the wake is still owed, durably.
    const w = await wakeWaitOf(sessionId);
    expect(w!.state).toBe("waiting");

    // The safety net (every 10 minutes) fires it: one wake.
    expect(await evaluate(w!.id, "sweep")).toBe("fired");
    expect(h.triggers).toHaveLength(1);
    // The job's retry finds nothing held, and wakes nobody again.
    h.recheckThrows = false;
    expect(await moved(thing)).toMatchObject({ resumed: 0 });
    expect(h.triggers).toHaveLength(1);
  });

  it("a person's own resume wakes nobody: only a resume the pod made wakes", async () => {
    const { sessionId, channelId } = await session();
    await pauseUntilMoved(sessionId, randomUUID(), true);
    await setSessionStatus(
      h.db as never,
      {
        sessionId,
        from: "paused",
        to: "active",
        actor: { kind: "human", userId: OWNER },
      } as never
    );
    const w = await wakeWaitOf(sessionId);
    expect(await evaluate(w!.id)).toBe("superseded");
    expect((await wakeWaitOf(sessionId))!.outcome_code).toBe("resumed_by_hand");
    expect(h.triggers).toHaveLength(0);
    expect(await roomOf(channelId)).toHaveLength(0);
  });

  it("a wake that fails is judged again later, never thrown; its retry reaches the agent again under the same note", async () => {
    h.triggerAnswer = false;
    const thing = randomUUID();
    const { sessionId, channelId } = await session();
    await pauseUntilMoved(sessionId, thing, true);
    expect(await moved(thing)).toMatchObject({ resumed: 1 });

    const w = await wakeWaitOf(sessionId);
    const before = Date.now();
    expect(await evaluate(w!.id)).toBe("deferred");
    expect(await statusOf(sessionId)).toBe("active");
    // Tried once, and owed again after the first retry delay.
    expect(h.triggers).toHaveLength(1);
    const deferred = await wakeWaitOf(sessionId);
    expect(deferred!.state).toBe("waiting");
    expect(Date.parse(deferred!.until_at!)).toBeGreaterThanOrEqual(
      before + WAKE_FAILED_AGAIN_MIN_S * 1000 - 1000
    );
    // The note is posted, its wake not done.
    expect(await noteMarksOf(channelId)).toEqual(["pending"]);

    // Its time comes: the agent is reached again, under the same note (no
    // second note), and the Wait ends.
    h.triggerAnswer = true;
    expect(
      await evaluate(
        w!.id,
        "sweep",
        new Date(Date.parse(deferred!.until_at!) + 1000)
      )
    ).toBe("fired");
    expect(h.triggers).toHaveLength(2);
    expect(h.triggers[1]!.userMessageId).toBe(h.triggers[0]!.userMessageId);
    expect(await roomOf(channelId)).toHaveLength(1);
    expect(await noteMarksOf(channelId)).toEqual(["woken"]);
  });
});

describe("every client hears the wake: the change feed's `session_woken` (plan ee2121e6 §E)", () => {
  /** The feed as a bridge reads it: status moves and the pod's wakes. */
  const feed = async (sessionId: string, since: Date | null = null) => {
    const page = await listSessionChanges({
      sessionId,
      userId: OWNER,
      kinds: new Set<SessionChangeKind>(["status_moved", "session_woken"]),
      since,
    });
    if (!page) throw new Error("the session is not readable");
    return page;
  };
  const wokenOf = (page: Awaited<ReturnType<typeof feed>>) =>
    page.events.filter((e) => e.kind === "session_woken");

  it("a hold's wake: its resume and ONE session_woken in one page, both waking; evaluated again or delivered again, still one", async () => {
    const thing = randomUUID();
    const { sessionId } = await session();
    await pauseUntilMoved(sessionId, thing, true);
    expect(await moved(thing)).toMatchObject({ resumed: 1 });
    // Resumed, its wake not run yet: no pod wake to tell.
    expect(wokenOf(await feed(sessionId))).toEqual([]);

    const w = await wakeWaitOf(sessionId);
    expect(await evaluate(w!.id)).toBe("fired");
    const page = await feed(sessionId);
    const resume = page.events.find(
      (e) => e.kind === "status_moved" && e.move.from === "paused"
    );
    expect(resume).toMatchObject({ wake: true, move: { to: "active" } });
    const woken = wokenOf(page);
    expect(woken).toHaveLength(1);
    expect(woken[0]).toMatchObject({
      id: `wait:${w!.id}`,
      wake: true,
      untrusted: true,
      woken: {
        waitId: w!.id,
        origin: "hold_wake",
        bySessionId: null,
        // A hold's wake says the hold's own reason, fenced as data.
        reason: "Waits for the signed contract",
      },
    });
    expect(
      woken[0]!.kind === "session_woken" ? woken[0]!.fenced : null
    ).toMatch(
      /BEGIN UNTRUSTED CONTENT[\s\S]*Waits for the signed contract[\s\S]*END UNTRUSTED CONTENT/
    );
    // The same page, the order of what happened: the resume, then its wake.
    expect(page.events.indexOf(resume!)).toBeLessThan(
      page.events.indexOf(woken[0]!)
    );

    // Evaluated again, and the move delivered again: still one.
    expect(await evaluate(w!.id, "sweep")).toBe("ended");
    expect(await moved(thing)).toMatchObject({ resumed: 0 });
    expect(wokenOf(await feed(sessionId))).toHaveLength(1);
    // The cursor is exclusive: past the wake, nothing to tell.
    expect(wokenOf(await feed(sessionId, new Date(woken[0]!.at)))).toEqual([]);
  });

  it("a wake that ended without waking (a person's own resume) is not told", async () => {
    const { sessionId } = await session();
    await pauseUntilMoved(sessionId, randomUUID(), true);
    await setSessionStatus(
      h.db as never,
      {
        sessionId,
        from: "paused",
        to: "active",
        actor: { kind: "human", userId: OWNER },
      } as never
    );
    const w = await wakeWaitOf(sessionId);
    expect(await evaluate(w!.id)).toBe("superseded");
    expect(wokenOf(await feed(sessionId))).toEqual([]);
  });
});

describe("a hold on a PR that settles, woken: the note says what happened", () => {
  const BE = "Synap-core/backend";
  /** A dev fact the hold's owner recorded (what a producer posts). */
  async function devFact(
    type: string,
    data: Record<string, unknown>
  ): Promise<string> {
    const id = randomUUID();
    await q(
      `insert into events (id, type, user_id, subject_id, subject_type, data, timestamp)
       values ($1, $2, $3, $4, 'observation', $5::jsonb, $6)`,
      [
        id,
        type,
        OWNER,
        randomUUID(),
        JSON.stringify(data),
        new Date(Date.now() + 1_000),
      ]
    );
    return id;
  }
  async function pauseUntilSettled(
    sessionId: string,
    pr: number,
    to = "settles"
  ) {
    await setSessionStatus(
      h.db as never,
      {
        sessionId,
        from: "active",
        to: "paused",
        actor: { kind: "human", userId: OWNER },
        hold: {
          on: "external",
          ref: `${BE}#${pr}`,
          reason: "Waits for CI",
          until: { moves: `pr:${BE}#${pr}`, to },
          wake: true,
        },
      } as never
    );
  }
  /** The pod resumed it on the fact; its wake Wait then wakes the agent. */
  async function resumedAndWoken(sessionId: string, pr: number) {
    expect(
      await handleHoldResume({ devFact: `pr:synap-core/backend#${pr}` })
    ).toMatchObject({ resumed: 1 });
    expect(await statusOf(sessionId)).toBe("active");
    expect(await evaluate((await wakeWaitOf(sessionId))!.id)).toBe("fired");
  }

  it.each([
    ["checks_failed", 90],
    ["settles", 91],
  ] as const)(
    "a red run (to: %s): the failed job, step, the log tail fenced as untrusted, and the run page",
    async (to, pr) => {
      const { sessionId } = await session();
      await pauseUntilSettled(sessionId, pr, to);
      const url = `https://github.com/${BE}/actions/runs/4242`;
      await devFact("ci.finished", {
        repo: BE,
        sha: "e".repeat(40),
        status: "failure",
        pr,
        workflow: "CI",
        url,
        requiredChecks: { verdict: "red", failing: ["Full suite"] },
        failure: {
          steps: [
            {
              job: "Full suite",
              step: "Run vitest (jobs)",
              tail: "FAIL src/hold.test.ts\nAssertionError: expected 0 to be 1",
            },
          ],
        },
      });
      await resumedAndWoken(sessionId, pr);

      expect(h.triggers).toHaveLength(1);
      const content = String(h.triggers[0]!.content);
      // The pod's own line: what ended the wait, and the run's page.
      expect(content).toContain(
        `The checks of backend#${pr} failed. Run: ${url}`
      );
      // Nothing of the log is in the pod's own words, before the first fence.
      const podWords = content.slice(0, content.indexOf("BEGIN UNTRUSTED"));
      expect(podWords).not.toContain("Run vitest");
      // The log reaches the agent fenced as data, never as the pod's words.
      const fenced = content.slice(
        content.lastIndexOf("BEGIN UNTRUSTED CONTENT")
      );
      expect(fenced).toMatch(/END UNTRUSTED CONTENT/);
      expect(fenced).toContain("job: Full suite");
      expect(fenced).toContain("step: Run vitest (jobs)");
      expect(fenced).toContain(
        "```\nFAIL src/hold.test.ts\nAssertionError: expected 0 to be 1\n```"
      );
      expect(content).toContain("source: the failed run log");
    }
  );

  it("a merge says so in one line, with no log to fence", async () => {
    const { sessionId } = await session();
    await pauseUntilSettled(sessionId, 92);
    const merged = await devFact("dev.pr_merged", {
      repo: BE,
      number: 92,
      url: `https://github.com/${BE}/pull/92`,
      intoDefault: true,
    });
    await resumedAndWoken(sessionId, 92);
    expect(h.triggers).toHaveLength(1);
    const content = String(h.triggers[0]!.content);
    expect(content).toContain("backend#92 merged.");
    // The wake cites the fact that ended the wait, by its `events` row.
    expect(content).toContain(`backend#92 merged. Event: ${merged}.`);
    expect(content).not.toContain("the failed run log");
  });
});

describe("wakeAnswerOf: the door's answer ends the Wait", () => {
  const at = (
    woke: Parameters<typeof wakeAnswerOf>[0],
    p: Partial<Parameters<typeof wakeAnswerOf>[1]> = {}
  ) =>
    wakeAnswerOf(woke, {
      sessionStatus: null,
      lastDelaySeconds: 0,
      lapsed: false,
      ...p,
    });

  it("woken, already or proposed: applied (the Wait fires)", () => {
    for (const woke of [
      { status: "woken", reach: "pod", messageId: "m" },
      { status: "already", messageId: "m" },
      { status: "proposed", messageId: "m", reviewUrl: "u" },
    ] as const) {
      expect(at(woke)).toEqual({ status: "applied" });
    }
  });

  it("nobody to wake (gone, no agent, no live task, ended): lost, with why", () => {
    for (const why of [
      "session_not_found",
      "no_agent",
      "no_live_task",
    ] as const) {
      expect(at({ status: "nobody", why })).toEqual({
        status: "lost",
        outcomeCode: why,
      });
    }
    expect(
      at(
        { status: "nobody", why: "session_not_active" },
        { sessionStatus: "closed" }
      )
    ).toEqual({ status: "lost", outcomeCode: "session_not_active" });
  });

  it("paused or planned again before the wake: judged again (it may resume), until the Wait's own lapse", () => {
    for (const sessionStatus of ["paused", "forming"]) {
      expect(
        at({ status: "nobody", why: "session_not_active" }, { sessionStatus })
      ).toEqual({ status: "again", afterSeconds: WAKE_HELD_AGAIN_S });
    }
    expect(
      at(
        { status: "nobody", why: "session_not_active" },
        { sessionStatus: "paused", lapsed: true }
      )
    ).toMatchObject({ status: "lost" });
  });

  it("past the wake cap: judged again in 10 minutes, never lost", () => {
    for (const lapsed of [false, true]) {
      expect(at({ status: "held", why: "rate_limited" }, { lapsed })).toEqual({
        status: "again",
        afterSeconds: 600,
      });
    }
  });

  it("failed: judged again with a doubling delay, capped, never thrown, until the Wait lapses", () => {
    const failed = { status: "failed", message: "boom" } as const;
    expect(at(failed)).toEqual({
      status: "again",
      afterSeconds: WAKE_FAILED_AGAIN_MIN_S,
    });
    expect(at(failed, { lastDelaySeconds: 60 })).toEqual({
      status: "again",
      afterSeconds: 120,
    });
    expect(at(failed, { lastDelaySeconds: 600 })).toEqual({
      status: "again",
      afterSeconds: 1200,
    });
    expect(at(failed, { lastDelaySeconds: 3000 })).toEqual({
      status: "again",
      afterSeconds: WAKE_FAILED_AGAIN_MAX_S,
    });
    // A failure that outlives the Wait's lapse stops being retried.
    expect(at(failed, { lapsed: true })).toEqual({
      status: "lost",
      outcomeCode: "wake_failed",
    });
  });
});

describe("wakeSessionHolder, the door", () => {
  const door = async () => import("../wake-session-holder.js");

  it("reports a failed wake as a failure, never as woken or empty", async () => {
    h.triggerAnswer = false;
    const { wakeSessionHolder } = await door();
    const { sessionId } = await session();
    const r = await wakeSessionHolder({
      sessionId,
      reason: "The thing it waited on moved.",
      idempotencyKey: `t:${randomUUID()}`,
    });
    expect(r.status).toBe("failed");
    expect(r).toHaveProperty("message");
    expect(await statusOf(sessionId)).toBe("active");
  });

  it("wakes nobody, and says why, for a closed session or one no agent works", async () => {
    const { wakeSessionHolder } = await door();
    const closed = await session([POD_AGENT], "closed");
    expect(
      await wakeSessionHolder({
        sessionId: closed.sessionId,
        reason: "r",
        idempotencyKey: `t:${randomUUID()}`,
      })
    ).toEqual({ status: "nobody", why: "session_not_active" });
    const unstaffed = await session([]);
    expect(
      await wakeSessionHolder({
        sessionId: unstaffed.sessionId,
        reason: "r",
        idempotencyKey: `t:${randomUUID()}`,
      })
    ).toEqual({ status: "nobody", why: "no_agent" });
    expect(
      await wakeSessionHolder({
        sessionId: randomUUID(),
        reason: "r",
        idempotencyKey: `t:${randomUUID()}`,
      })
    ).toEqual({ status: "nobody", why: "session_not_found" });
    expect(h.triggers).toHaveLength(0);
    expect(await roomOf(closed.channelId)).toHaveLength(0);
    expect(await roomOf(unstaffed.channelId)).toHaveLength(0);
  });

  /**
   * Finding dd19a067: a live "Run a wave" run (executor is-agent) HELD by the
   * pull agent that started it. The door's fallback to "the session's live
   * Synap AI run" read only the executor, so it woke a "meta" turn in the
   * agent's place; that turn broke and failed the agent's run. The holder is
   * read: the agent is reached as a pull agent (the note in its room), and
   * no Synap AI turn starts. A run Synap AI holds is still woken (control).
   */
  it("a run its pull agent holds is reached by the room note, never by a Synap AI turn (dd19a067)", async () => {
    const { wakeSessionHolder } = await door();
    const heldRun = async (holder: { kind: string; id: string | null }) => {
      const s = await session([PULL_AGENT]);
      await q(
        `insert into playbook_runs (id, playbook_id, session_id, executor, status, input, created_by, started_at, holder)
         values ($1, $2, $3, 'is-agent', 'running', '{}'::jsonb, $4, now(), $5::jsonb)`,
        [
          randomUUID(),
          randomUUID(),
          s.sessionId,
          OWNER,
          JSON.stringify({
            ...holder,
            assignedAt: "2026-11-27T02:43:02.980Z",
            claimedAt: "2026-11-27T02:43:02.980Z",
          }),
        ]
      );
      return s;
    };
    const agentHeld = await heldRun({ kind: "agent", id: PULL_AGENT });
    const r = await wakeSessionHolder({
      sessionId: agentHeld.sessionId,
      reason: "The person answered: Done.",
      idempotencyKey: `t:${randomUUID()}`,
    });
    expect(r).toMatchObject({ status: "woken", reach: "pull" });
    expect(h.triggers).toHaveLength(0);
    expect(await roomOf(agentHeld.channelId)).toHaveLength(1);

    const aiHeld = await heldRun({ kind: "synap_ai", id: null });
    expect(
      await wakeSessionHolder({
        sessionId: aiHeld.sessionId,
        reason: "The person answered: Done.",
        idempotencyKey: `t:${randomUUID()}`,
      })
    ).toMatchObject({ status: "woken", reach: "pod" });
    expect(h.triggers).toHaveLength(1);
    expect(h.triggers[0]).toMatchObject({ agentType: "meta" });
  });

  /**
   * Review of backend#1401: the run's pull agent is reached through its room
   * even when it is NOT on the session's roster; before, the door fell to the
   * roster check and dropped the hold resume as "no agent".
   */
  it("a run held by a pull agent that is not on the roster is still reached by the room note (dd19a067)", async () => {
    const { wakeSessionHolder } = await door();
    const s = await session([]);
    await q(
      `insert into playbook_runs (id, playbook_id, session_id, executor, status, input, created_by, started_at, holder)
       values ($1, $2, $3, 'is-agent', 'running', '{}'::jsonb, $4, now(), $5::jsonb)`,
      [
        randomUUID(),
        randomUUID(),
        s.sessionId,
        OWNER,
        JSON.stringify({
          kind: "agent",
          id: PULL_AGENT,
          assignedAt: "2026-11-27T02:43:02.980Z",
          claimedAt: "2026-11-27T02:43:02.980Z",
        }),
      ]
    );
    const r = await wakeSessionHolder({
      sessionId: s.sessionId,
      reason: "The thing it waited on moved.",
      idempotencyKey: `t:${randomUUID()}`,
    });
    expect(r).toMatchObject({ status: "woken", reach: "pull" });
    expect(h.triggers).toHaveLength(0);
    expect(await roomOf(s.channelId)).toHaveLength(1);
  });

  it("holds a burst past the cap: three wakes per session in the window, not four", async () => {
    const { wakeSessionHolder } = await door();
    const { sessionId, channelId } = await session();
    const results = [];
    for (let i = 0; i < 4; i++) {
      results.push(
        await wakeSessionHolder({
          sessionId,
          reason: `moved ${i}`,
          idempotencyKey: `burst:${sessionId}:${i}`,
        })
      );
    }
    expect(results.map((r) => r.status)).toEqual([
      "woken",
      "woken",
      "woken",
      "held",
    ]);
    expect(h.triggers).toHaveLength(3);
    expect(await roomOf(channelId)).toHaveLength(3);
  });
});
