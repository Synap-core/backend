/**
 * NEWS WAKES THE AGENT THROUGH A WAIT (plan "One wake door", D1a step 4 and
 * D4a): the producers of `wake_session` Waits in `session-wake-waits.ts`.
 *
 * Through the REAL blocker door (`addSessionBlocker`, its link and its
 * release Wait), the REAL session status door, the REAL Wait evaluator
 * (`evaluateWait`) with the REAL effects registered as apps/api does at boot
 * (`release_link`, `wake_session`), the REAL room post door, the REAL wake
 * target rule and the REAL wake door, on one PGlite:
 *  - a blocker that delivers releases its link AND binds one wake Wait on an
 *    ACTIVE dependent, which wakes its agent exactly once (evaluated again,
 *    or bound again for the same link: nobody is woken again); a planned
 *    dependent gets no wake Wait (its status move is the unblock reactor's);
 *  - a lane's run ending blocked or failed, and the lane closing, wake its
 *    ACTIVE lead once per fact (the fact delivered again wakes nobody again);
 *    a run ending done while the lane stays open, and a paused lead, bind
 *    nothing;
 *  - a run ending blocked on its person binds a Wait on the answer: nothing
 *    wakes before the answer, the answer wakes the agent once; without an
 *    open ask nothing is bound; unanswered, the Wait lapses;
 *  - the answer door's half (`takeAnswerWakes`): a waiting Wait is taken
 *    (cancelled, so it never wakes too), one being run or fired since the
 *    answer is left to wake the agent;
 *  - a news wake that cannot be delivered (its session paused) past its lapse
 *    ends, `lost`.
 *
 * Stubbed, and why: the IS turn door (`triggerAutoRespond`, CAPTURED — the
 * call is what is under test; pg-boss + IS resolution are its own suite), the
 * owed and transition dispatch, event fan-out and realtime transports (no
 * transport here: each Wait is evaluated by calling the evaluator, as its job
 * does), the channel visibility predicate
 * (their own suites).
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
    /** The answer door's turn cannot be started. */
    unreachable: false,
    triggers: [] as Array<Record<string, unknown>>,
    /** Runs instead of the next `claimWait` (a race staged between a read and a claim). */
    claimHook: null as
      | null
      | ((
          actual: (...a: unknown[]) => Promise<unknown>,
          args: unknown[]
        ) => Promise<unknown>),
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
    claimWait: (...args: unknown[]) => {
      const claim = actual.claimWait as (...a: unknown[]) => Promise<unknown>;
      const hook = h.claimHook;
      h.claimHook = null;
      return hook ? hook(claim, args) : claim(...args);
    },
  };
});
vi.mock("@synap/jobs", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  broadcastNotification: vi.fn(async () => undefined),
}));
vi.mock("@synap/events", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  dispatchLifecycleTransition: vi.fn(async () => undefined),
  // The owed delivery: not run (its suite: events owed-events.test.ts).
  dispatchOwed: async () => 0,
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
vi.mock("../../../utils/trigger-auto-respond.js", () => ({
  triggerAutoRespond: async (p: Record<string, unknown>) => {
    if (h.unreachable) return false;
    h.triggers.push(p);
    return true;
  },
}));

import { pgliteAllTablesDdl } from "../../../__tests__/pglite-ddl.js";
import { claimWait, setSessionStatus } from "@synap/database";
import { evaluateWait, registerWaitEffect } from "@synap/jobs/workers/waits.js";
import { oweEvent, type ReactorPayload } from "@synap/events";
import { releaseLinkWaitEffect } from "../../links/blocked-by-waits.js";
import { addSessionBlocker } from "../session-blocked-by.js";
import { wakeSessionWaitEffect } from "../wake-session-wait.js";
import {
  listSessionChanges,
  type SessionChangeKind,
} from "../session-changes.js";
import { readSessionSignalAt } from "../session-signal-at.js";
import {
  ANSWER_WAKE_LAPSE_MS,
  ANSWER_WAKE_WAIT_ORIGIN,
  BLOCKER_WAKE_WAIT_ORIGIN,
  LANE_WAKE_WAIT_ORIGIN,
  WAKE_NEWS_LAPSE_MS,
  bindAnswerWake,
  bindBlockerReleasedWake,
  bindSessionNewsWakes,
  endAnswerWakes,
  takeAnswerWakes,
} from "../session-wake-waits.js";
import { answerSessionSlot } from "../session-answer.js";

const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

const OWNER = randomUUID();
const POD_AGENT = randomUUID();
const LABEL = "Stripe key";

/** An owed ask of the person (as the answer loop's seed writes one). */
const OWED_SLOT = {
  kind: "document",
  label: LABEL,
  owner: "human",
  blockedReason: "decision",
  why: "Which Stripe account?",
  owedSince: "2026-12-01T09:00:00.000Z",
};

/** A session in its own room, worked by `agentIds`. */
async function session(
  opts: { agentIds?: string[]; status?: string; slots?: unknown[] } = {}
): Promise<string> {
  const channelId = randomUUID();
  await q(
    `insert into channels (id, user_id, channel_type, title, created_at, updated_at)
     values ($1, $2, 'group', 'Ship billing', now(), now())`,
    [channelId, OWNER]
  );
  const sessionId = randomUUID();
  await q(
    `insert into focus_sessions
       (id, user_id, title, goal, status, expected_outputs, criteria, metadata, agent_ids, channel_id, started_at, created_at, updated_at)
     values ($1, $2, 'Ship billing', 'Ship billing', $3, $4::jsonb, '[]'::jsonb, '{}'::jsonb, $5, $6, now(), now(), now())`,
    [
      sessionId,
      OWNER,
      opts.status ?? "active",
      JSON.stringify(opts.slots ?? []),
      opts.agentIds ?? [POD_AGENT],
      channelId,
    ]
  );
  return sessionId;
}

/** `child --spawned_from--> parent`: a lane of its lead. */
async function lane(parentId: string, childId: string): Promise<void> {
  await q(
    `insert into links (id, from_type, from_id, to_type, to_id, link_type, metadata, state, created_at)
     values ($1, 'session', $2, 'session', $3, 'spawned_from', '{}'::jsonb, 'active', now())`,
    [randomUUID(), childId, parentId]
  );
}

type WaitRow = {
  id: string;
  state: string;
  origin: string;
  until_ref: string;
  outcome_code: string | null;
  key: string;
};
/** The wake Waits on a session, oldest first. */
const wakeWaitsOf = async (sessionId: string): Promise<WaitRow[]> =>
  (
    await q<WaitRow>(
      `select id, state, origin, until_ref, outcome_code,
              "then"->'params'->>'idempotencyKey' as key
         from waits
        where subject_type = 'focus_session' and subject_id = $1
          and "then"->>'kind' = 'wake_session'
        order by created_at`,
      [sessionId]
    )
  ).rows;

const evaluate = (
  waitId: string,
  why: "event" | "lapse" = "event",
  now: Date = new Date()
) => evaluateWait({ waitId, eventId: null, why }, now);

/** The turns started for a session's agent. */
const turnsOf = (sessionId: string) =>
  h.triggers.filter((t) => t.focusSessionId === sessionId);

/** An owed fact of a session, as its fan-out hands it to a reactor. */
const fact = (
  sessionId: string,
  action: "run_ended" | "closed",
  data: Record<string, unknown>,
  eventId: string = randomUUID()
): ReactorPayload => ({
  subjectType: "focus_session",
  action,
  subjectId: sessionId,
  userId: OWNER,
  eventId,
  data: { sessionId, ...data },
});

const move = (sessionId: string, from: string, to: string) =>
  setSessionStatus(
    h.db as never,
    {
      sessionId,
      from,
      to,
      actor: { kind: "human", userId: OWNER },
    } as never
  );

beforeAll(async () => {
  await h.init();
  await h.client!.exec(pgliteAllTablesDdl());
  // The partial unique edge (0535): the link door's insert names it.
  await h.client!.exec(
    `create unique index idx_links_unique_edge on links (from_type, from_id, to_type, to_id, link_type) where state = 'active'`
  );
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
  registerWaitEffect("release_link", releaseLinkWaitEffect);
  registerWaitEffect("wake_session", wakeSessionWaitEffect);
}, 120_000);

beforeEach(() => {
  h.triggers = [];
  h.unreachable = false;
});

describe("a blocker delivered wakes the dependent's agent (D1a step 4)", () => {
  /** `dependent --blocked_by--> blocker`, and the link's release Wait. */
  async function blocked(dependentStatus = "active") {
    const dependent = await session({ status: dependentStatus });
    const blocker = await session({ agentIds: [] });
    const r = await addSessionBlocker({
      sessionId: dependent,
      blockerSessionId: blocker,
      userId: OWNER,
    });
    expect(r).toMatchObject({ linked: true });
    const [link] = (
      await q<{ id: string; wait_id: string }>(
        `select l.id, w.id as wait_id from links l
           join waits w on w.subject_type = 'link' and w.subject_id = l.id::text
          where l.from_id = $1 and l.to_id = $2 and l.link_type = 'blocked_by'`,
        [dependent, blocker]
      )
    ).rows;
    return { dependent, blocker, link: link! };
  }

  it("the release binds ONE wake Wait on the active dependent, which wakes its agent once", async () => {
    const { dependent, blocker, link } = await blocked();
    expect(await wakeWaitsOf(dependent)).toEqual([]);

    await move(blocker, "active", "closed");
    expect(await evaluate(link.wait_id)).toBe("fired");

    const [wake] = await wakeWaitsOf(dependent);
    expect(wake).toMatchObject({
      state: "waiting",
      origin: BLOCKER_WAKE_WAIT_ORIGIN,
      key: `blocker-released:${link.id}`,
    });
    expect(turnsOf(dependent)).toHaveLength(0);

    expect(await evaluate(wake!.id)).toBe("fired");
    expect(turnsOf(dependent)).toHaveLength(1);
    // Evaluated again: the Wait ended, nobody is woken again.
    expect(await evaluate(wake!.id)).toBe("ended");
    expect(turnsOf(dependent)).toHaveLength(1);
  });

  it("a replay (the same link's wake bound again) wakes nobody again", async () => {
    const { dependent, blocker, link } = await blocked();
    await move(blocker, "active", "closed");
    expect(await evaluate(link.wait_id)).toBe("fired");
    const [first] = await wakeWaitsOf(dependent);
    expect(await evaluate(first!.id)).toBe("fired");
    expect(turnsOf(dependent)).toHaveLength(1);

    const row = { id: link.id, fromType: "session", fromId: dependent };
    expect(
      await bindBlockerReleasedWake(
        h.db as never,
        { ...row, toType: "session", toId: blocker },
        { reason: "again", now: new Date() }
      )
    ).toBe("bound");
    // The fired Wait under that key stands: no second Wait, nothing to fire.
    expect(await wakeWaitsOf(dependent)).toEqual([
      expect.objectContaining({
        id: first!.id,
        state: "fired",
        key: `blocker-released:${link.id}`,
      }),
    ]);
    expect(turnsOf(dependent)).toHaveLength(1);
  });

  it("a planned dependent gets no wake Wait: its status move is the unblock reactor's", async () => {
    const { dependent, blocker, link } = await blocked("forming");
    await move(blocker, "active", "closed");
    expect(await evaluate(link.wait_id)).toBe("fired");
    expect(await wakeWaitsOf(dependent)).toEqual([]);
    expect(turnsOf(dependent)).toHaveLength(0);
  });

  it("a blocker that ended without delivering releases nothing and wakes nobody", async () => {
    const { dependent, blocker, link } = await blocked();
    await move(blocker, "active", "cancelled");
    expect(await evaluate(link.wait_id)).toBe("waiting");
    expect(await wakeWaitsOf(dependent)).toEqual([]);
  });

  it("a detour (a blocker spawned from its dependent) wakes it once, as its lead: not again as its blocker", async () => {
    const { dependent, blocker, link } = await blocked();
    await lane(dependent, blocker);
    await move(blocker, "active", "closed");
    expect(await evaluate(link.wait_id)).toBe("fired");
    expect(
      (await wakeWaitsOf(dependent)).filter(
        (w) => w.origin === BLOCKER_WAKE_WAIT_ORIGIN
      )
    ).toEqual([]);
  });
});

describe("a lane's news wakes its lead (D1a step 4)", () => {
  async function leadWithLane(leadStatus = "active") {
    const lead = await session({ status: leadStatus });
    const child = await session();
    await lane(lead, child);
    return { lead, child };
  }

  it("a run ending blocked wakes the active lead once; the fact delivered again wakes nobody again", async () => {
    const { lead, child } = await leadWithLane();
    const ended = fact(child, "run_ended", {
      verdict: "blocked",
      reason: "needs the EU account",
      personAskOpen: false,
      endedAt: new Date().toISOString(),
    });
    await bindSessionNewsWakes(ended);
    // Delivered twice before it fired: still ONE Wait.
    await bindSessionNewsWakes(ended);
    const waits = await wakeWaitsOf(lead);
    expect(waits).toEqual([
      expect.objectContaining({
        state: "waiting",
        origin: LANE_WAKE_WAIT_ORIGIN,
        key: `lane-news:${lead}:${child}:${ended.eventId}`,
      }),
    ]);
    expect(await evaluate(waits[0]!.id)).toBe("fired");
    expect(turnsOf(lead)).toHaveLength(1);

    // Delivered again after it fired: the fired Wait under its key stands,
    // no second Wait is bound.
    await bindSessionNewsWakes(ended);
    expect(await wakeWaitsOf(lead)).toEqual([
      expect.objectContaining({ id: waits[0]!.id, state: "fired" }),
    ]);
    expect(turnsOf(lead)).toHaveLength(1);
  });

  it("every client hears it: ONE session_woken on the lead per wake, naming the lane and why, cursored by `since` (plan ee2121e6 §E)", async () => {
    const { lead, child } = await leadWithLane();
    const ended = fact(child, "run_ended", {
      verdict: "blocked",
      reason: "needs the EU account",
      personAskOpen: false,
      endedAt: new Date().toISOString(),
    });
    const feed = async (since: string | null = null) =>
      (await listSessionChanges({
        sessionId: lead,
        userId: OWNER,
        kinds: new Set<SessionChangeKind>(["session_woken"]),
        since: since ? new Date(since) : null,
      }))!.events;
    const signalAt = async () =>
      (
        await readSessionSignalAt({
          ownerId: OWNER,
          agentUserId: POD_AGENT,
          sessions: [{ id: lead, channelId: null, expectedOutputs: [] }],
        })
      ).get(lead) ?? null;

    await bindSessionNewsWakes(ended);
    // Bound, not fired: nobody was woken, nothing to tell.
    expect(await feed()).toEqual([]);
    const [w] = await wakeWaitsOf(lead);
    expect(await evaluate(w!.id)).toBe("fired");
    const events = await feed();
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      kind: "session_woken",
      id: `wait:${w!.id}`,
      wake: true,
      woken: {
        waitId: w!.id,
        origin: LANE_WAKE_WAIT_ORIGIN,
        bySessionId: child,
        reason:
          "A run of a session started from this one ended blocked: needs the EU account.",
      },
    });
    // signalAt reads the same wake, at the same instant.
    expect(await signalAt()).toBe(events[0]!.at);

    // Delivered again after it fired: no second Wait, so no second event.
    await bindSessionNewsWakes(ended);
    expect(await wakeWaitsOf(lead)).toHaveLength(1);
    expect(await feed()).toHaveLength(1);
    expect(await signalAt()).toBe(events[0]!.at);

    // A second piece of news, later: a cursor at the first wake hands out
    // the second only; one at the second hands out nothing.
    await new Promise((r) => setTimeout(r, 5));
    await bindSessionNewsWakes(
      fact(child, "closed", { status: "failed", summary: "gave up" })
    );
    const second = (await wakeWaitsOf(lead)).find((x) => x.state === "waiting");
    expect(await evaluate(second!.id)).toBe("fired");
    const both = await feed();
    expect(both.map((e) => e.id)).toEqual([
      `wait:${w!.id}`,
      `wait:${second!.id}`,
    ]);
    expect((await feed(both[0]!.at)).map((e) => e.id)).toEqual([
      `wait:${second!.id}`,
    ]);
    expect(await feed(both[1]!.at)).toEqual([]);
  });

  it("a run ending failed wakes the lead; a run ending done while the lane stays open does not", async () => {
    const { lead, child } = await leadWithLane();
    await bindSessionNewsWakes(fact(child, "run_ended", { verdict: "done" }));
    expect(await wakeWaitsOf(lead)).toEqual([]);

    await bindSessionNewsWakes(fact(child, "run_ended", { verdict: "failed" }));
    const [wake] = await wakeWaitsOf(lead);
    expect(await evaluate(wake!.id)).toBe("fired");
    expect(turnsOf(lead)).toHaveLength(1);
  });

  it("the lane closing wakes the lead, delivered or not", async () => {
    const { lead, child } = await leadWithLane();
    await bindSessionNewsWakes(
      fact(child, "closed", { status: "closed", summary: "Billing shipped" })
    );
    const [wake] = await wakeWaitsOf(lead);
    expect(wake).toMatchObject({ origin: LANE_WAKE_WAIT_ORIGIN });
    expect(await evaluate(wake!.id)).toBe("fired");
    expect(turnsOf(lead)).toHaveLength(1);
  });

  /** A live run of `sessionId` held by `agentId`. */
  const heldRun = (sessionId: string, agentId: string, status = "running") =>
    q(
      `insert into playbook_runs (id, playbook_id, session_id, executor, status, input, created_by, started_at, holder)
       values ($1, $2, $3, 'agent', $4, '{}'::jsonb, $5, now(), $6::jsonb)`,
      [
        randomUUID(),
        randomUUID(),
        sessionId,
        status,
        OWNER,
        JSON.stringify({ kind: "agent", id: agentId }),
      ]
    );
  // The fact names the closing agent (it was the ambient one, inline).
  const closedBy = (child: string, agentId: string) =>
    bindSessionNewsWakes({
      ...fact(child, "closed", { status: "closed" }),
      agentUserId: agentId,
    });

  it("the lead closing its own lane is no news to it: nothing is bound", async () => {
    const { lead, child } = await leadWithLane();
    const leadAgent = randomUUID();
    await heldRun(lead, leadAgent);
    await heldRun(child, randomUUID(), "completed");
    await closedBy(child, leadAgent);
    expect(await wakeWaitsOf(lead)).toEqual([]);
  });

  it("one agent holding both runs: its close may be the lane's own, so the lead is woken", async () => {
    const { lead, child } = await leadWithLane();
    const agent = randomUUID();
    await heldRun(lead, agent);
    await heldRun(child, agent, "completed");
    await closedBy(child, agent);
    expect(await wakeWaitsOf(lead)).toMatchObject([
      { origin: LANE_WAKE_WAIT_ORIGIN },
    ]);
  });

  it("a paused lead, and a session with no lead, bind nothing", async () => {
    const { lead, child } = await leadWithLane("paused");
    await bindSessionNewsWakes(fact(child, "run_ended", { verdict: "failed" }));
    expect(await wakeWaitsOf(lead)).toEqual([]);

    const alone = await session();
    await bindSessionNewsWakes(fact(alone, "closed", { status: "failed" }));
    expect(await wakeWaitsOf(alone)).toEqual([]);
  });

  describe("the goal's lead", () => {
    /** `leadId` is in charge of a new goal; answers the goal's id. */
    async function goalLedBy(leadId: string): Promise<string> {
      const trackId = randomUUID();
      await q(
        `insert into channels (id, user_id, channel_type, status, title, context_object_type, context_object_id, metadata, created_at, updated_at)
         values ($1, $2, 'group', 'active', 'G', 'track', $3, jsonb_build_object('holder', jsonb_build_object('sessionId', $4::text)), now(), now())`,
        [randomUUID(), OWNER, trackId, leadId]
      );
      return trackId;
    }
    const fileIn = (id: string, trackId: string) =>
      q(`update focus_sessions set track_id = $2 where id = $1`, [id, trackId]);
    const failed = () => ({
      subjectId: "",
      eventId: randomUUID(),
      action: "run_ended",
      data: { verdict: "failed", endedAt: new Date().toISOString() },
    });
    const wokenBy = async (childId: string) =>
      (
        await q<{ subject_id: string }>(
          `select subject_id from waits where origin = $1 and subject_part = $2 order by subject_id`,
          [LANE_WAKE_WAIT_ORIGIN, `lane:${childId}`]
        )
      ).rows.map((r) => r.subject_id);

    it("hears of a session filed under its goal, with no parent link", async () => {
      const lead = await session();
      const child = await session();
      await fileIn(child, await goalLedBy(lead));
      const fact = { ...failed(), subjectId: child };
      expect(await bindSessionNewsWakes(fact)).toBe(1);
      expect(await wokenBy(child)).toEqual([lead]);
    });

    it("that is also the parent is woken once; its own end is no news to it", async () => {
      const lead = await session();
      const child = await session();
      await lane(lead, child);
      const goal = await goalLedBy(lead);
      await fileIn(child, goal);
      await fileIn(lead, goal);
      expect(
        await bindSessionNewsWakes({ ...failed(), subjectId: child })
      ).toBe(1);
      expect(await wokenBy(child)).toEqual([lead]);
      expect(await bindSessionNewsWakes({ ...failed(), subjectId: lead })).toBe(
        0
      );
    });

    it("another person's session in the goal wakes nobody", async () => {
      const lead = await session();
      const child = await session();
      await fileIn(child, await goalLedBy(lead));
      await q(`update focus_sessions set user_id = $2 where id = $1`, [
        child,
        randomUUID(),
      ]);
      expect(
        await bindSessionNewsWakes({ ...failed(), subjectId: child })
      ).toBe(0);
    });
  });

  it("a news wake its session cannot take (paused) ends, lost, once its lapse has come", async () => {
    const { lead, child } = await leadWithLane();
    await bindSessionNewsWakes(fact(child, "run_ended", { verdict: "failed" }));
    const [wake] = await wakeWaitsOf(lead);
    // Paused after its news (the pause door's hold is its own suite).
    await q(`update focus_sessions set status = 'paused' where id = $1`, [
      lead,
    ]);
    const past = new Date(Date.now() + WAKE_NEWS_LAPSE_MS + 60_000);
    expect(await evaluate(wake!.id, "event", past)).toBe("superseded");
    expect((await wakeWaitsOf(lead))[0]).toMatchObject({
      state: "superseded",
      outcome_code: "session_not_active",
    });
    expect(turnsOf(lead)).toHaveLength(0);
  });
});

describe("the answer to a run that ended blocked wakes its agent (D4a)", () => {
  const blockedEnd = (sessionId: string, personAskOpen = true) =>
    fact(sessionId, "run_ended", {
      verdict: "blocked",
      reason: "waits for the Stripe key",
      personAskOpen,
    });
  /** The person answers the slot (as the answer door stores it). */
  const answer = (sessionId: string) =>
    q(`update focus_sessions set expected_outputs = $2::jsonb where id = $1`, [
      sessionId,
      JSON.stringify([
        {
          kind: "document",
          label: LABEL,
          answer: {
            text: "EU",
            answeredAt: new Date().toISOString(),
            answeredBy: OWNER,
          },
        },
      ]),
    ]);

  it("binds one Wait on the answer; nothing wakes before it; the answer wakes the agent once", async () => {
    const s = await session({ slots: [OWED_SLOT] });
    const ended = blockedEnd(s);
    await bindSessionNewsWakes(ended);
    const [wake] = await wakeWaitsOf(s);
    expect(wake).toMatchObject({
      state: "waiting",
      origin: ANSWER_WAKE_WAIT_ORIGIN,
      until_ref: `answer:${s}/${LABEL}`,
      key: `answer-wake:${s}:${LABEL.toLowerCase()}:${ended.eventId}`,
    });
    expect(await evaluate(wake!.id)).toBe("waiting");
    expect(turnsOf(s)).toHaveLength(0);

    await answer(s);
    expect(await evaluate(wake!.id)).toBe("fired");
    expect(turnsOf(s)).toHaveLength(1);
    expect(await evaluate(wake!.id)).toBe("ended");
    expect(turnsOf(s)).toHaveLength(1);

    // The run end delivered again: its wake runs under the same key.
    await bindSessionNewsWakes(ended);
    const again = (await wakeWaitsOf(s)).find((w) => w.state === "waiting");
    if (again) await evaluate(again.id);
    expect(turnsOf(s)).toHaveLength(1);
  });

  it("a run ended blocked with no ask open binds nothing", async () => {
    const s = await session({ slots: [OWED_SLOT] });
    await bindSessionNewsWakes(blockedEnd(s, false));
    expect(await wakeWaitsOf(s)).toEqual([]);
  });

  it("unanswered, the Wait lapses: it ends, and wakes nobody", async () => {
    const s = await session({ slots: [OWED_SLOT] });
    const then = new Date(Date.now() - ANSWER_WAKE_LAPSE_MS - 60_000);
    await bindSessionNewsWakes(blockedEnd(s), then);
    const [wake] = await wakeWaitsOf(s);
    expect(await evaluate(wake!.id, "lapse")).toBe("lapsed");
    expect((await wakeWaitsOf(s))[0]).toMatchObject({ state: "lapsed" });
    expect(turnsOf(s)).toHaveLength(0);
  });

  it("the answer door claims a waiting Wait, and ends it only once its own wake went out", async () => {
    const s = await session({ slots: [OWED_SLOT] });
    await bindSessionNewsWakes(blockedEnd(s));
    await answer(s);
    const take = await takeAnswerWakes(s, LABEL.toUpperCase(), new Date());
    const [wake] = await wakeWaitsOf(s);
    expect(take).toEqual({ waking: false, claimed: [wake!.id] });
    // Claimed, not ended: a door whose wake failed leaves it to fire.
    expect(wake).toMatchObject({ state: "waiting" });
    expect(await evaluate(wake!.id)).toBe("deferred");
    await endAnswerWakes(take.claimed, "answer_woke");
    expect((await wakeWaitsOf(s))[0]).toMatchObject({
      state: "cancelled",
      outcome_code: "answer_woke",
    });
    expect(await evaluate(wake!.id)).toBe("ended");
    expect(turnsOf(s)).toHaveLength(0);
  });

  it("a Wait being run, or fired since the answer, is left to wake the agent: the door does not", async () => {
    const running = await session({ slots: [OWED_SLOT] });
    await bindSessionNewsWakes(blockedEnd(running));
    const [claimed] = await wakeWaitsOf(running);
    await claimWait(h.db as never, {
      id: claimed!.id,
      until: new Date(Date.now() + 120_000),
    });
    expect(await takeAnswerWakes(running, LABEL, new Date())).toEqual({
      waking: true,
      claimed: [],
    });
    expect((await wakeWaitsOf(running))[0]).toMatchObject({
      state: "waiting",
    });

    const fired = await session({ slots: [OWED_SLOT] });
    await bindSessionNewsWakes(blockedEnd(fired));
    const answeredAt = new Date(Date.now() - 1000);
    await answer(fired);
    const [wake] = await wakeWaitsOf(fired);
    expect(await evaluate(wake!.id)).toBe("fired");
    expect((await takeAnswerWakes(fired, LABEL, answeredAt)).waking).toBe(true);
    expect(turnsOf(fired)).toHaveLength(1);
  });

  it("a Wait that fired between the door's read and its claim is waking: the door does not wake again", async () => {
    const s = await session({ slots: [OWED_SLOT] });
    await bindSessionNewsWakes(blockedEnd(s));
    await answer(s);
    const [wake] = await wakeWaitsOf(s);
    // The evaluator runs the Wait right after the door read it waiting.
    h.claimHook = async (claim, args) => {
      expect(await evaluate(wake!.id)).toBe("fired");
      return claim(...args);
    };
    // An answer time after the fire's own stamp: only the claim's
    // conflict can say the Wait is waking.
    const take = await takeAnswerWakes(s, LABEL, new Date(Date.now() + 60_000));
    expect(take).toEqual({ waking: true, claimed: [] });
    expect(turnsOf(s)).toHaveLength(1);
  });

  it("a question that ended without an answer (its slot retired) wakes nobody: the Wait ends no_answer", async () => {
    const s = await session({ slots: [OWED_SLOT] });
    await bindSessionNewsWakes(blockedEnd(s));
    await q(
      `update focus_sessions set expected_outputs = $2::jsonb where id = $1`,
      [
        s,
        JSON.stringify([
          {
            ...OWED_SLOT,
            retiredAt: new Date().toISOString(),
            retiredReason: "withdrawn",
          },
        ]),
      ]
    );
    const [wake] = await wakeWaitsOf(s);
    expect(await evaluate(wake!.id)).toBe("superseded");
    expect((await wakeWaitsOf(s))[0]).toMatchObject({
      state: "superseded",
      outcome_code: "no_answer",
    });
    expect(turnsOf(s)).toHaveLength(0);
  });

  it('the owner\'s "I did this" on the act ask is its answer: the Wait wakes the agent', async () => {
    const s = await session({ slots: [OWED_SLOT] });
    await bindSessionNewsWakes(blockedEnd(s));
    await q(
      `update focus_sessions set expected_outputs = $2::jsonb where id = $1`,
      [
        s,
        JSON.stringify([
          {
            ...OWED_SLOT,
            status: "done",
            attestedBy: OWNER,
            attestedAt: new Date().toISOString(),
          },
        ]),
      ]
    );
    const [wake] = await wakeWaitsOf(s);
    expect(await evaluate(wake!.id)).toBe("fired");
    expect(turnsOf(s)).toHaveLength(1);
  });

  // The rules run on a queued job: the person can answer BEFORE it does.
  /** The run's end, owed; then the person answers at the REAL door. */
  async function answeredBeforeTheJob(unreachable: boolean) {
    // A plain ask (a decision slot takes no free text at the door).
    const s = await session({
      slots: [{ ...OWED_SLOT, blockedReason: undefined }],
    });
    const data = {
      verdict: "blocked",
      reason: "waits for the Stripe key",
      personAskOpen: true,
      endedAt: new Date(Date.now() - 1000).toISOString(),
    };
    // The run's end is OWED (the job's fact), and the job has not run yet.
    const owed = await oweEvent(h.db as never, {
      subjectType: "focus_session",
      action: "run_ended",
      subjectId: s,
      userId: OWNER,
      data,
      source: "api",
      delivery: "full",
    });
    const ended = fact(s, "run_ended", data, owed.id);
    h.unreachable = unreachable;
    const answered = await answerSessionSlot({
      sessionId: s,
      userId: OWNER,
      expectedLabel: LABEL,
      text: "EU",
    });
    expect(answered).toMatchObject({
      status: "answered",
      triggered: !unreachable,
    });
    h.unreachable = false;
    return { s, ended };
  }

  it("answered before the job, the door reaching nobody: the job wakes the agent, once", async () => {
    const { s, ended } = await answeredBeforeTheJob(true);
    expect(turnsOf(s)).toHaveLength(0);
    await bindSessionNewsWakes(ended);
    expect(turnsOf(s)).toHaveLength(1);
    // The fact delivered again wakes nobody again.
    await bindSessionNewsWakes(ended);
    expect(turnsOf(s)).toHaveLength(1);
    expect(await wakeWaitsOf(s)).toMatchObject([{ state: "fired" }]);
  });

  it("answered before the job, the door having woken the agent: the job adds no wake", async () => {
    const { s, ended } = await answeredBeforeTheJob(false);
    expect(turnsOf(s)).toHaveLength(1);
    await bindSessionNewsWakes(ended);
    await bindSessionNewsWakes(ended);
    expect(turnsOf(s)).toHaveLength(1);
    expect(await wakeWaitsOf(s)).toEqual([]);
  });

  it("an answer that landed before the Wait was made fires it at once, not at the safety net", async () => {
    const s = await session({ slots: [OWED_SLOT] });
    await answer(s);
    const r = await bindAnswerWake(
      s,
      { userId: OWNER, workspaceId: null },
      LABEL,
      { factId: randomUUID(), cause: null }
    );
    expect(r?.status).toBe("created");
    expect((await wakeWaitsOf(s))[0]).toMatchObject({ state: "fired" });
    expect(turnsOf(s)).toHaveLength(1);
  });
});
