/**
 * HOLD RESUME on PGlite (status-flow W4): the hourly sweep and the reactor's
 * job move a held thing back to the status its pause began from, as the
 * system, through its own write — and leave alone what is not due.
 *
 * Real: `listHolds`, `setSessionStatus`, `TrackRepository.transitionStatus`
 * (the outbox is the log the holds are read from). Stubbed: the event
 * delivery (`@synap/events`) and the goal receipt's event repository.
 */
import { describe, it, expect, vi, beforeAll } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
  emitted: [] as Array<Record<string, unknown>>,
  owed: [] as Array<Record<string, unknown>>,
  dispatched: [] as string[],
  followUps: [] as Array<Record<string, unknown>>,
  /** The pod's latest pulled AI availability (`aiHoldMet`). */
  latest: null as null | { availableSince: string | null; checkedAt: string },
  sent: [] as Array<{ queue: string; data: unknown; options: unknown }>,
  regraded: [] as Array<{ sessionId: string; userId: string; until?: unknown }>,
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
    // The pod's AI availability, as its pull recorded it.
    readPodAiAvailability: async () => ({
      availability: h.latest ?? undefined,
      sync: null,
    }),
    // The goal's receipt (`track.update.completed`) needs no log here.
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
      return "job";
    },
  }),
  dispatchLifecycleTransition: vi.fn(async () => true),
  emitSideEffects: vi.fn(async (p: Record<string, unknown>) => {
    h.emitted.push(p);
  }),
  // A goal's resume owes its `track.update` (FULL; the outbox itself is
  // pinned in api goal-resume-owed-once.pglite.test.ts): recorded here.
  oweEvent: vi.fn(async (_tx: unknown, fact: Record<string, unknown>) => {
    h.owed.push(fact);
    return {
      id: `owed-${h.owed.length}`,
      at: new Date(),
      type: "x",
      duplicate: false,
    };
  }),
  dispatchOwed: vi.fn(async (owed: { id: string }) => {
    h.dispatched.push(owed.id);
    return 1;
  }),
  registerReactor: vi.fn(),
}));

import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
import {
  events,
  focusSessions,
  lifecycleTransitionOutbox,
  projectTracks,
  projects,
  proposals,
  waits,
} from "@synap/database/schema";
import {
  db,
  HoldRefusedError,
  setSessionStatus,
  TrackRepository,
} from "@synap/database";
import {
  AI_HOLD_RETRY_AFTER_S,
  HOLD_RESUME_FACT_DEDUP_SECONDS,
  HOLD_RESUME_QUEUE,
  handleHoldResume,
  holdResumeReactor,
  registerAiHeldGateRegrader,
  registerHoldResumeFollowUp,
  unverifiedFactSettlesHold,
} from "./hold-resume.js";
import { installEventProjections } from "@synap/database/testing/event-projections";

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

const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);
const HUMAN = { kind: "human" as const, userId: "u1" };
const DAY = 86_400_000;
const SOON = new Date(Date.now() + DAY).toISOString();
const AFTER = new Date(Date.now() + 2 * DAY);

async function session(status = "active"): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into focus_sessions (id, user_id, goal, status, updated_at) values ($1, 'u1', 'g', $2, now() - interval '3 days')`,
    [id, status]
  );
  return id;
}
const statusOf = async (table: string, id: string) =>
  (
    await q<{ status: string }>(`select status from ${table} where id = $1`, [
      id,
    ])
  ).rows[0]!.status;
const lastOwed = async (id: string) =>
  (
    await q<{ transition: Record<string, unknown> }>(
      `select transition from lifecycle_transition_outbox
        where transition->>'subjectId' = $1
        order by (transition->>'recordedAt') desc limit 1`,
      [id]
    )
  ).rows[0]!.transition;

beforeAll(async () => {
  // The api's follow-ups (judgement notices, stale runs), recorded.
  registerHoldResumeFollowUp(async (r) => {
    h.followUps.push(r);
  });
  for (const t of [
    events,
    focusSessions,
    lifecycleTransitionOutbox,
    // A pause's `until` is its Wait (Waits plan W2), bound by the pause door.
    waits,
    projects,
    projectTracks,
    proposals,
  ]) {
    await h.client!.exec(ddlFor(t as unknown as PgTable));
  }
  // The events log's projections (0548), as a pod has them: a main hold reads
  // its newest snapshot off `repo_state`.
  await installEventProjections((s) => h.client!.exec(s));
}, 120_000);

describe("the hourly sweep (until.date)", () => {
  it("resumes a session whose hold date has come, as the system, and only that one", async () => {
    const due = await session();
    const notYet = await session();
    const idle = await session();
    await setSessionStatus(db, {
      sessionId: due,
      from: "active",
      to: "paused",
      actor: HUMAN,
      hold: { on: "person", until: { date: SOON } },
    });
    await setSessionStatus(db, {
      sessionId: notYet,
      from: "active",
      to: "paused",
      actor: HUMAN,
      hold: {
        on: "person",
        until: { date: new Date(Date.now() + 5 * DAY).toISOString() },
      },
    });
    await setSessionStatus(db, {
      sessionId: idle,
      from: "active",
      to: "stale",
      actor: { kind: "system" },
      defaultHold: { on: "nobody", reason: "idle" },
    });

    // Before the date: nothing moves.
    expect(await handleHoldResume({}, new Date())).toEqual({
      resumed: 0,
      skipped: 0,
    });
    expect(await statusOf("focus_sessions", due)).toBe("paused");

    const r = await handleHoldResume({}, AFTER);
    expect(r.resumed).toBe(1);
    expect(await statusOf("focus_sessions", due)).toBe("active");
    expect(await statusOf("focus_sessions", notYet)).toBe("paused");
    expect(await statusOf("focus_sessions", idle)).toBe("stale");
    expect(await lastOwed(due)).toMatchObject({
      from: "paused",
      to: "active",
      actorKind: "system",
      hold: null,
    });
    // The api's follow-up ran for it (as the doors' own moves do).
    expect(h.followUps).toContainEqual(
      expect.objectContaining({
        subjectType: "focus_session",
        subjectId: due,
        from: "paused",
        to: "active",
      })
    );
    // Resumed once: the next tick finds nothing.
    expect((await handleHoldResume({}, AFTER)).resumed).toBe(0);
  });

  it("resumes a goal and clears the check gate's marker", async () => {
    const projectId = randomUUID();
    const trackId = randomUUID();
    await q(`insert into projects (id, user_id, name) values ($1, 'u1', 'p')`, [
      projectId,
    ]);
    await q(
      `insert into project_tracks (id, project_id, user_id, name, status, metadata) values ($1, $2, 'u1', 'g', 'active', '{"checkGate":{"stageKey":"s"}}'::jsonb)`,
      [trackId, projectId]
    );
    await new TrackRepository(db, {
      append: async () => ({}),
    } as never).transitionStatus(
      trackId,
      {
        from: "active",
        to: "paused",
        actor: HUMAN,
        hold: { on: "external", until: { date: SOON } },
      },
      "u1"
    );
    expect(await statusOf("project_tracks", trackId)).toBe("paused");
    await handleHoldResume({}, AFTER);
    expect(await statusOf("project_tracks", trackId)).toBe("active");
    const [row] = (
      await q<{ metadata: Record<string, unknown> }>(
        `select metadata from project_tracks where id = $1`,
        [trackId]
      )
    ).rows;
    expect(row!.metadata).not.toHaveProperty("checkGate");
    expect(h.followUps).toContainEqual(
      expect.objectContaining({ subjectType: "track", subjectId: trackId })
    );
    // Its `track.update` owed (FULL) in the move's transaction, then
    // dispatched once the move committed; no fire-and-forget emit.
    expect(h.owed.at(-1)).toMatchObject({
      subjectType: "track",
      action: "update",
      subjectId: trackId,
      data: { trackId, projectId, fromStatus: "paused", toStatus: "active" },
      delivery: "full",
      // The fact's id and time, the ones the goal door's echo was appended
      // under (its receipt): the delivery adopts that row.
      id: expect.any(String),
      at: expect.any(Date),
    });
    expect(h.dispatched).toContain(`owed-${h.owed.length}`);
    expect(h.emitted).not.toContainEqual(
      expect.objectContaining({ subjectType: "track", subjectId: trackId })
    );
  });
});

// Review 459d5e5b: one hold with a bad stored date failed the whole hourly
// sweep (a `::timestamptz` cast of every row in SQL; `new Date(NaN)` in the
// dev-fact read). Each row is decided on its own: a bad one is skipped and
// logged, the others resume.
describe("the hourly sweep isolates a bad row", () => {
  const corrupt = (id: string, path: string, value: string) =>
    q(
      `update lifecycle_transition_outbox
          set transition = jsonb_set(transition, $2::text[], to_jsonb($3::text))
        where transition->>'subjectId' = $1 and transition->>'to' = 'paused'`,
      [id, path, value]
    );
  async function pausedUntil(until: Record<string, unknown>) {
    const id = await session();
    await setSessionStatus(db, {
      sessionId: id,
      from: "active",
      to: "paused",
      actor: HUMAN,
      hold: { on: "external", until } as never,
    });
    return id;
  }

  it("a hold whose until.date does not parse is skipped; the due ones still resume", async () => {
    const good = await pausedUntil({ date: SOON });
    const bad = await pausedUntil({ date: SOON });
    await corrupt(bad, "{hold,until,date}", "not-a-date");
    expect((await lastOwed(bad)).hold).toMatchObject({
      until: { date: "not-a-date" },
    });
    await handleHoldResume({}, AFTER);
    expect(await statusOf("focus_sessions", good)).toBe("active");
    expect(await statusOf("focus_sessions", bad)).toBe("paused");
  });

  it("a dev hold whose pause start does not parse is skipped; the other dev holds are still decided", async () => {
    const REPO = "acme/isolation";
    const good = await pausedUntil({ moves: `main:${REPO}` });
    const bad = await pausedUntil({ moves: `main:${REPO}` });
    await corrupt(bad, "{hold,since}", "garbage");
    const at = new Date(Date.now() + 1_000);
    await q(
      `insert into events (id, type, user_id, subject_id, subject_type, data, timestamp)
       values ($1, 'dev.repo_snapshot', 'u1', $2, 'observation', $3::jsonb, $4)`,
      [
        randomUUID(),
        randomUUID(),
        JSON.stringify({
          repo: REPO,
          observedAt: at.toISOString(),
          main: { health: "ok" },
        }),
        at,
      ]
    );
    await handleHoldResume({}, new Date(Date.now() + 2_000));
    expect(await statusOf("focus_sessions", good)).toBe("active");
    expect(await statusOf("focus_sessions", bad)).toBe("paused");
  });
});

describe("the awaited thing moved (until.moves)", () => {
  it("resumes what waited on it, only when it reached the awaited status", async () => {
    const awaited = await session();
    const waiter = await session();
    await setSessionStatus(db, {
      sessionId: waiter,
      from: "active",
      to: "paused",
      actor: HUMAN,
      hold: {
        on: "thing",
        until: { moves: `focus_session:${awaited}`, to: "done" },
      },
    });
    const moved = (to: string, category: string) => ({
      awaiting: {
        subjectType: "focus_session",
        subjectId: awaited,
        to,
        category,
      },
    });
    // A move that is not the awaited one wakes nothing.
    expect((await handleHoldResume(moved("paused", "paused"))).resumed).toBe(0);
    expect(await statusOf("focus_sessions", waiter)).toBe("paused");

    expect((await handleHoldResume(moved("closed", "done"))).resumed).toBe(1);
    expect(await statusOf("focus_sessions", waiter)).toBe("active");
    expect(await lastOwed(waiter)).toMatchObject({
      from: "paused",
      to: "active",
      actorKind: "system",
      reason: `What it waited on (focus_session:${awaited}) moved to closed.`,
    });
  });

  it("runs the api's follow-up once for the resumed session (a `wake` hold's wake is its Wait's, not the follow-up's)", async () => {
    const thing = randomUUID();
    const waiter = await session();
    await setSessionStatus(db, {
      sessionId: waiter,
      from: "active",
      to: "paused",
      actor: HUMAN,
      hold: { on: "thing", until: { moves: `entity:${thing}` }, wake: true },
    });
    const before = h.followUps.length;
    const moved = {
      awaiting: {
        subjectType: "entity",
        subjectId: thing,
        to: "done",
        category: "done",
      },
    };
    expect((await handleHoldResume(moved)).resumed).toBe(1);
    const given = h.followUps.slice(before);
    expect(given).toHaveLength(1);
    expect(given[0]).toMatchObject({
      subjectType: "focus_session",
      subjectId: waiter,
      from: "paused",
      to: "active",
    });
    // The follow-up is told only what moved: nothing of the hold to wake on.
    expect(given[0]).not.toHaveProperty("hold");
    // Delivered again: nothing is held, no second follow-up.
    expect((await handleHoldResume(moved)).resumed).toBe(0);
    expect(h.followUps.slice(before)).toHaveLength(1);
  });
});

describe("a dev fact (until.moves = pr: / main: / job:)", () => {
  const PR_REF = "pr:synap-core/backend#47";
  const BE = "Synap-core/backend";
  async function devFact(
    user: string,
    type: string,
    data: Record<string, unknown>,
    at = new Date(Date.now() + 1_000)
  ): Promise<string> {
    const id = randomUUID();
    await q(
      `insert into events (id, type, user_id, subject_id, subject_type, data, timestamp)
       values ($1, $2, $3, $4, 'observation', $5::jsonb, $6)`,
      [id, type, user, randomUUID(), JSON.stringify(data), at]
    );
    return id;
  }
  async function pausedOn(moves: string, to?: string): Promise<string> {
    const id = await session();
    await setSessionStatus(db, {
      sessionId: id,
      from: "active",
      to: "paused",
      actor: HUMAN,
      hold: { on: "external", until: { moves, ...(to ? { to } : {}) } },
    });
    return id;
  }

  it("the fact's job resumes the hold that names it, once the owner's fact is in", async () => {
    const waiter = await pausedOn("pr:Synap-core/Backend#47");
    // Recorded in ONE spelling, so the fact's ref finds it.
    expect((await lastOwed(waiter)).hold).toMatchObject({
      until: { moves: PR_REF },
    });
    const pr = {
      repo: BE,
      number: 47,
      url: `https://github.com/${BE}/pull/47`,
    };

    // No fact yet; then another person's merge: nothing moves.
    expect((await handleHoldResume({ devFact: PR_REF })).resumed).toBe(0);
    await devFact("u2", "dev.pr_merged", { ...pr, intoDefault: true });
    expect((await handleHoldResume({ devFact: PR_REF })).resumed).toBe(0);
    expect(await statusOf("focus_sessions", waiter)).toBe("paused");

    await devFact("u1", "dev.pr_merged", { ...pr, intoDefault: true });
    expect((await handleHoldResume({ devFact: PR_REF })).resumed).toBe(1);
    expect(await statusOf("focus_sessions", waiter)).toBe("active");
    expect(await lastOwed(waiter)).toMatchObject({
      from: "paused",
      to: "active",
      actorKind: "system",
      reason: `What it waited on (${PR_REF}) is in.`,
    });
  });

  it("a fact from a source with only a shared secret (data.trust asserted) resumes nothing; its keyed copy does", async () => {
    const waiter = await pausedOn(`pr:${BE}#48`);
    const pr = {
      repo: BE,
      number: 48,
      url: `https://github.com/${BE}/pull/48`,
      intoDefault: true,
    };
    await devFact("u1", "dev.pr_merged", { ...pr, trust: "asserted" });
    expect(
      (await handleHoldResume({ devFact: `pr:${BE}#48`.toLowerCase() })).resumed
    ).toBe(0);
    // The hourly sweep reads the same rows: still held.
    expect((await handleHoldResume({}, new Date())).resumed).toBe(0);
    expect(await statusOf("focus_sessions", waiter)).toBe("paused");

    // The keyed copy (or a row recorded before the stamp existed) acts.
    await devFact("u1", "dev.pr_merged", { ...pr, trust: "keyed" });
    expect(
      (await handleHoldResume({ devFact: `pr:${BE}#48`.toLowerCase() })).resumed
    ).toBe(1);
    expect(await statusOf("focus_sessions", waiter)).toBe("active");
  });

  it("main:, job: and PR-checks holds ignore an asserted fact; the keyed one acts", async () => {
    const REPO = "Synap-core/trust-repo";
    const onMain = await pausedOn(`main:${REPO}`);
    const onJob = await pausedOn("job:trust-feed", "failed");
    const onChecks = await pausedOn(`pr:${REPO}#90`, "checks_green");
    const snap = (trust: string, ms: number) => {
      const at = new Date(Date.now() + ms);
      return devFact(
        "u1",
        "dev.repo_snapshot",
        {
          repo: REPO,
          observedAt: at.toISOString(),
          main: { health: "ok" },
          trust,
        },
        at
      );
    };
    const ci = (trust: string, over: Record<string, unknown>) =>
      devFact("u1", "ci.finished", {
        repo: REPO,
        sha: "b".repeat(40),
        status: "success",
        trust,
        ...over,
      });
    await snap("asserted", 1_000);
    await ci("asserted", { workflow: "devbox trust-feed", status: "failure" });
    await ci("asserted", {
      workflow: "CI",
      pr: 90,
      requiredChecks: { verdict: "green" },
    });
    // A level this reader does not know acts on nothing either (fails closed).
    await snap("somebody-else", 1_500);
    expect((await handleHoldResume({}, new Date())).resumed).toBe(0);
    for (const id of [onMain, onJob, onChecks])
      expect(await statusOf("focus_sessions", id)).toBe("paused");

    await snap("keyed", 2_000);
    await ci("keyed", { workflow: "devbox trust-feed", status: "failure" });
    await ci("keyed", {
      workflow: "CI",
      pr: 90,
      requiredChecks: { verdict: "green" },
    });
    expect((await handleHoldResume({}, new Date())).resumed).toBe(3);
  });

  it("an unverified fact is asked about only when it would settle a hold", async () => {
    const pr = {
      repo: BE,
      number: 95,
      url: `https://github.com/${BE}/pull/95`,
    };
    const fact = {
      userId: "u1",
      type: "dev.pr_merged",
      data: { ...pr, intoDefault: true },
    };
    expect(await unverifiedFactSettlesHold(fact)).toBe(false);
    await pausedOn(`pr:${BE}#95`);
    // Nothing unverified is recorded yet: nothing would settle it.
    expect(await unverifiedFactSettlesHold(fact)).toBe(false);
    await devFact("u1", "dev.pr_merged", { ...pr, trust: "asserted" });
    expect(await unverifiedFactSettlesHold(fact)).toBe(true);
    // Another person's hold is not this person's.
    expect(await unverifiedFactSettlesHold({ ...fact, userId: "u2" })).toBe(
      false
    );
  });

  it("an ASSERTED main snapshot (not in repo_state) would settle a main: hold, so it is asked about", async () => {
    const REPO = "Synap-core/unverified-main";
    const snapshot = (trust: string) => ({
      userId: "u1",
      type: "dev.repo_snapshot",
      data: { repo: REPO, main: { health: "ok" }, trust },
    });
    await pausedOn(`main:${REPO}`);
    expect(await unverifiedFactSettlesHold(snapshot("asserted"))).toBe(false);
    const at = new Date(Date.now() + 1_000);
    await devFact(
      "u1",
      "dev.repo_snapshot",
      {
        repo: REPO,
        observedAt: at.toISOString(),
        main: { health: "ok" },
        trust: "asserted",
      },
      at
    );
    // The projection holds acting snapshots only: the read goes to the log.
    expect(await unverifiedFactSettlesHold(snapshot("asserted"))).toBe(true);
    // The hold itself still acts on nothing asserted.
    expect((await handleHoldResume({}, new Date())).resumed).toBe(0);
  });

  it("the hourly sweep decides every dev hold from one read per kind: each hold reads only its own owner's fact of its own ref", async () => {
    const a = await pausedOn(`pr:${BE}#61`);
    const b = await pausedOn(`pr:${BE}#62`);
    const c = await pausedOn(`pr:${BE}#63`);
    const merged = (user: string, number: number) =>
      devFact(user, "dev.pr_merged", {
        repo: BE,
        number,
        url: `https://github.com/${BE}/pull/${number}`,
        intoDefault: true,
      });
    await merged("u1", 61);
    await merged("u1", 62);
    // #63 merged, but the fact is another person's: it never moves u1's hold.
    await merged("u2", 63);
    expect((await handleHoldResume({}, new Date())).resumed).toBe(2);
    expect(await statusOf("focus_sessions", a)).toBe("active");
    expect(await statusOf("focus_sessions", b)).toBe("active");
    expect(await statusOf("focus_sessions", c)).toBe("paused");
  });

  it("the hourly sweep resumes a job hold whose run ended after the pause, and a main hold once main is green", async () => {
    const onJob = await pausedOn("job:dev-feed-h", "failed");
    const onMain = await pausedOn(`main:${BE}`);
    const ci = (status: string, at?: Date) =>
      devFact(
        "u1",
        "ci.finished",
        {
          repo: BE,
          sha: "a".repeat(40),
          status,
          workflow: "devbox dev-feed-h",
        },
        at
      );
    // A run of the same name BEFORE the pause, and a pass after it: the hold
    // waits for a failure.
    await ci("failure", new Date(Date.now() - DAY));
    await ci("success");
    const snapshot = (health: string, observedAt: Date) =>
      devFact(
        "u1",
        "dev.repo_snapshot",
        { repo: BE, observedAt: observedAt.toISOString(), main: { health } },
        observedAt
      );
    await snapshot("red", new Date(Date.now() + 1_000));
    expect((await handleHoldResume({}, new Date())).resumed).toBe(0);

    await ci("failure", new Date(Date.now() + 2_000));
    await snapshot("ok", new Date(Date.now() + 3_000));
    expect((await handleHoldResume({}, new Date())).resumed).toBe(2);
    expect(await statusOf("focus_sessions", onJob)).toBe("active");
    expect(await statusOf("focus_sessions", onMain)).toBe("active");
  });

  it("a host hold resumes on its owner's healthy host.health after the pause; unhealthy, older, another host's or another owner's resume nothing", async () => {
    const onHost = await pausedOn("host:devbox", "healthy");
    const health = (user: string, host: string, healthy: boolean, at?: Date) =>
      devFact(user, "host.health", { host, healthy }, at);
    await health("u1", "devbox", true, new Date(Date.now() - DAY));
    await health("u1", "devbox", false);
    await health("u1", "other", true);
    await health("u2", "devbox", true);
    expect((await handleHoldResume({}, new Date())).resumed).toBe(0);
    expect(await statusOf("focus_sessions", onHost)).toBe("paused");

    await health("u1", "devbox", true, new Date(Date.now() + 2_000));
    // Sick again afterwards: the healthy reading already resumed it.
    await health("u1", "devbox", false, new Date(Date.now() + 3_000));
    expect((await handleHoldResume({}, new Date())).resumed).toBe(1);
    expect(await statusOf("focus_sessions", onHost)).toBe("active");
    expect(await lastOwed(onHost)).toMatchObject({
      from: "paused",
      to: "active",
      actorKind: "system",
    });
  });

  it("a main hold reads its owner's newest snapshot off the projection (repo_state); the log alone resumes nothing", async () => {
    const RELAY = "Synap-core/relay-app";
    const onMain = await pausedOn(`main:${RELAY}`);
    const snapshot = (user: string, health: string, ms: number) => {
      const at = new Date(Date.now() + ms);
      return devFact(
        user,
        "dev.repo_snapshot",
        { repo: RELAY, observedAt: at.toISOString(), main: { health } },
        at
      );
    };
    // The owner's newest is red over an older green; another person's green
    // is newer still: the hold stays paused.
    await snapshot("u1", "ok", 1_000);
    await snapshot("u1", "red", 2_000);
    await snapshot("u2", "ok", 3_000);
    await handleHoldResume({}, new Date());
    expect(await statusOf("focus_sessions", onMain)).toBe("paused");

    // The owner's main is green, but the repo's pointers are gone: the log
    // holds the green snapshot, the projection does not, nothing resumes.
    await snapshot("u1", "ok", 4_000);
    await q(`delete from repo_state where repo = $1`, [RELAY.toLowerCase()]);
    await handleHoldResume({}, new Date());
    expect(await statusOf("focus_sessions", onMain)).toBe("paused");

    // The next green snapshot is projected in its own write: it resumes.
    await snapshot("u1", "ok", 5_000);
    await handleHoldResume({}, new Date());
    expect(await statusOf("focus_sessions", onMain)).toBe("active");
  });

  it("a PR hold on its checks resumes on the owner's CI verdict after the pause; a merge hold never reads the checks", async () => {
    const onRed = await pausedOn(`pr:${BE}#71`, "checks_failed");
    const onGreen = await pausedOn(`pr:${BE}#72`, "checks_green");
    const onMerge = await pausedOn(`pr:${BE}#73`);
    const ci = (
      user: string,
      pr: number,
      status: string,
      verdict: string,
      at?: Date
    ) =>
      devFact(
        user,
        "ci.finished",
        {
          repo: BE,
          sha: "c".repeat(40),
          status,
          pr,
          workflow: "CI",
          requiredChecks: { verdict },
        },
        at
      );
    // A red before the pause, another person's red, and a red on the merge
    // hold's PR: nothing moves.
    await ci("u1", 71, "failure", "red", new Date(Date.now() - DAY));
    await ci("u2", 71, "failure", "red");
    await ci("u1", 73, "failure", "red");
    expect(
      (await handleHoldResume({ devFact: `pr:synap-core/backend#71` })).resumed
    ).toBe(0);

    // The owner's red after the pause: the fact's job resumes it.
    await ci("u1", 71, "failure", "red", new Date(Date.now() + 2_000));
    expect(
      (await handleHoldResume({ devFact: `pr:synap-core/backend#71` })).resumed
    ).toBe(1);
    expect(await statusOf("focus_sessions", onRed)).toBe("active");

    // The hourly sweep finds the green one; the merge hold still waits.
    await ci("u1", 72, "success", "green", new Date(Date.now() + 3_000));
    await ci("u1", 73, "success", "green", new Date(Date.now() + 3_000));
    expect((await handleHoldResume({}, new Date())).resumed).toBe(1);
    expect(await statusOf("focus_sessions", onGreen)).toBe("active");
    expect(await statusOf("focus_sessions", onMerge)).toBe("paused");
  });

  it("a PR hold that settles resumes on the first of red checks, merged or closed; never on a cancelled or a draft's run", async () => {
    const onRed = await pausedOn(`pr:${BE}#81`, "settles");
    const onMerged = await pausedOn(`pr:${BE}#82`, "settles");
    const onClosed = await pausedOn(`pr:${BE}#83`, "settles");
    const prFact = (type: string, number: number, over = {}) =>
      devFact("u1", type, {
        repo: BE,
        number,
        url: `https://github.com/${BE}/pull/${number}`,
        ...over,
      });
    const ci = (pr: number, status: string, over = {}, at?: Date) =>
      devFact(
        "u1",
        "ci.finished",
        {
          repo: BE,
          sha: "d".repeat(40),
          status,
          pr,
          workflow: "CI",
          requiredChecks: { verdict: "red", failing: ["Full suite"] },
          ...over,
        },
        at
      );
    const ref = (n: number) => `pr:synap-core/backend#${n}`;
    // A cancelled run and a draft's run carry no verdict a waiter means.
    await ci(81, "cancelled");
    await ci(81, "failure", { draft: true });
    expect((await handleHoldResume({ devFact: ref(81) })).resumed).toBe(0);
    expect(await statusOf("focus_sessions", onRed)).toBe("paused");

    // A real red: resumed, and the follow-up runs once. (What failed is told
    // to the agent by the hold's wake Wait, which reads the fact itself:
    // api hold-resume-wake.pglite.)
    const failure = {
      steps: [{ job: "Full suite", step: "Run vitest", tail: "FAIL a.test" }],
    };
    const url = `https://github.com/${BE}/actions/runs/7`;
    const before = h.followUps.length;
    await ci(81, "failure", { url, failure }, new Date(Date.now() + 2_000));
    expect((await handleHoldResume({ devFact: ref(81) })).resumed).toBe(1);
    expect(await statusOf("focus_sessions", onRed)).toBe("active");
    expect(h.followUps.slice(before)).toEqual([
      expect.objectContaining({ subjectId: onRed }),
    ]);

    // Merged, and closed without merging: each resumes its own waiter.
    await prFact("dev.pr_merged", 82, { intoDefault: true });
    expect((await handleHoldResume({ devFact: ref(82) })).resumed).toBe(1);
    await prFact("dev.pr_closed", 83);
    expect((await handleHoldResume({}, new Date())).resumed).toBe(1);
    expect(await statusOf("focus_sessions", onMerged)).toBe("active");
    expect(await statusOf("focus_sessions", onClosed)).toBe("active");
    expect(h.followUps.at(-1)).toMatchObject({ subjectId: onClosed });
  });
});

// Plan 07f8a997 "Agents wait on anything", W1 part C: an agent asks, pauses
// with `until: answer:<session>/<slot>` or `proposal:<id>`, and sleeps.
describe("AI available again (until.moves = ai:available)", () => {
  async function pausedOnAi(ref?: string): Promise<string> {
    const id = await session();
    await setSessionStatus(db, {
      sessionId: id,
      from: "active",
      to: "paused",
      actor: HUMAN,
      hold: {
        on: "external",
        ...(ref ? { ref } : {}),
        until: { moves: "ai:available" },
      },
    });
    return id;
  }

  const at = (ms: number) => new Date(Date.now() + ms).toISOString();

  it("resumes a pause on AI while the latest pull reads available, checked after it began", async () => {
    // Available for a while, but the answer was computed before the pause.
    h.latest = { availableSince: at(-3_600_000), checkedAt: at(-60_000) };
    const waiter = await pausedOnAi();
    expect((await handleHoldResume({ devFact: "ai:available" })).resumed).toBe(
      0
    );
    expect(await statusOf("focus_sessions", waiter)).toBe("paused");

    // Not available, checked after the pause: still held.
    h.latest = { availableSince: null, checkedAt: at(1_000) };
    expect((await handleHoldResume({ devFact: "ai:available" })).resumed).toBe(
      0
    );

    // Available since BEFORE the pause, checked after it: met (the recovery
    // may have been seen before the hold could be graded).
    h.latest = { availableSince: at(-3_600_000), checkedAt: at(1_000) };
    expect((await handleHoldResume({ devFact: "ai:available" })).resumed).toBe(
      1
    );
    expect(await statusOf("focus_sessions", waiter)).toBe("active");
    expect(await lastOwed(waiter)).toMatchObject({
      actorKind: "system",
      reason: "What it waited on (ai:available) is in.",
    });
  });

  it("a check gate held on AI is graded again through the api's slot, never un-paused here; still held, it is woken again after the AI service's cache", async () => {
    registerAiHeldGateRegrader(async (held) => {
      h.regraded.push(held);
      return "held";
    });
    h.sent = [];
    const gated = await pausedOnAi("check:review");
    h.latest = { availableSince: at(1_000), checkedAt: at(1_000) };
    // The hourly sweep finds it too, as a dev hold.
    await handleHoldResume({});
    expect(h.regraded).toContainEqual({
      sessionId: gated,
      userId: "u1",
      until: { moves: "ai:available" },
    });
    expect(await statusOf("focus_sessions", gated)).toBe("paused");
    expect(h.sent).toEqual([
      {
        queue: HOLD_RESUME_QUEUE,
        data: { devFact: "ai:available" },
        options: {
          startAfter: AI_HOLD_RETRY_AFTER_S,
          singletonKey: "hold-resume:ai-retry",
          singletonSeconds: AI_HOLD_RETRY_AFTER_S,
        },
      },
    ]);
    expect(AI_HOLD_RETRY_AFTER_S).toBeGreaterThanOrEqual(120);
  });

  it("a check gate on a dated retry is graded again when the date comes, never un-paused here", async () => {
    const regraded: string[] = [];
    registerAiHeldGateRegrader(async (held) => {
      regraded.push(held.sessionId);
      return "held";
    });
    h.sent = [];
    // AI not available: the earlier tests' AI holds stay out of this sweep.
    h.latest = null;
    const id = await session();
    await setSessionStatus(db, {
      sessionId: id,
      from: "active",
      to: "paused",
      actor: HUMAN,
      hold: {
        on: "external",
        ref: "check:review",
        until: { date: at(60_000) },
      },
    });
    await handleHoldResume({}, new Date(Date.now() + 120_000));
    expect(regraded).toContain(id);
    expect(await statusOf("focus_sessions", id)).toBe("paused");
    // A dated retry is retried by the sweep, not by an AI wake.
    expect(h.sent).toEqual([]);
  });

  it("a run held because its AI turn was refused (ref ai, run-turn-end) resumes when its date comes, its wake owed by its wake Wait; it is never graded as a check gate", async () => {
    const regraded: string[] = [];
    registerAiHeldGateRegrader(async (held) => {
      regraded.push(held.sessionId);
      return "held";
    });
    h.latest = null;
    h.followUps.length = 0;
    const id = await session();
    await setSessionStatus(db, {
      sessionId: id,
      from: "active",
      to: "paused",
      actor: { kind: "system", userId: "u1" },
      hold: {
        on: "external",
        ref: "ai",
        reason: "AI is having trouble",
        until: { date: at(60_000) },
        wake: true,
      },
    });
    await handleHoldResume({}, new Date(Date.now() + 120_000));
    expect(regraded).not.toContain(id);
    expect(await statusOf("focus_sessions", id)).toBe("active");
    expect(h.followUps).toContainEqual(
      expect.objectContaining({
        subjectType: "focus_session",
        subjectId: id,
        to: "active",
      })
    );
    // Its wake is the hold's wake Wait (bound with the pause), owed until the
    // Waits evaluator runs it: never the follow-up's.
    const wakes = (await db.select().from(waits)).filter(
      (w) => w.subjectId === id && w.then.kind === "wake_session"
    );
    expect(wakes.map((w) => w.state)).toEqual(["waiting"]);
  });
});

describe("a wait on the person (until.moves = answer: / proposal:)", () => {
  const SLOT = {
    key: "host",
    label: "Founder picks a host",
    kind: "decision",
    owner: "human",
  };
  async function withSlot(user = "u1", answer?: Record<string, unknown>) {
    const id = randomUUID();
    await q(
      `insert into focus_sessions (id, user_id, goal, status, expected_outputs, updated_at)
       values ($1, $2, 'g', 'active', $3::jsonb, now())`,
      [id, user, JSON.stringify([{ ...SLOT, ...(answer ? { answer } : {}) }])]
    );
    return id;
  }
  const answered = (by = "u1") => ({
    text: "Hetzner",
    messageId: null,
    answeredBy: by,
    answeredAt: new Date().toISOString(),
  });
  const answer = (id: string, by: string) =>
    q(`update focus_sessions set expected_outputs = $2::jsonb where id = $1`, [
      id,
      JSON.stringify([{ ...SLOT, answer: answered(by) }]),
    ]);
  async function pauseOn(id: string, moves: string) {
    await setSessionStatus(db, {
      sessionId: id,
      from: "active",
      to: "paused",
      actor: { kind: "agent", userId: "u1", agentUserId: "a1" },
      hold: { on: "person", until: { moves } },
    });
  }
  async function proposal(sessionId: string, status = "pending") {
    const id = randomUUID();
    await q(
      `insert into proposals (id, target_type, proposal_type, data, status, session_id, created_at, updated_at)
       values ($1, 'entity', 'create', '{}'::jsonb, $2, $3, now(), now())`,
      [id, status, sessionId]
    );
    return id;
  }

  it("the answer's trigger resumes the session once its OWNER's answer is on the slot, by key or label", async () => {
    const waiter = await withSlot();
    await pauseOn(waiter, `answer:${waiter}/Founder picks a host`);
    const waits = { sessionId: waiter };
    expect((await handleHoldResume({ waits })).resumed).toBe(0);
    // Words on the slot from someone who is not the session's owner: not an answer.
    await answer(waiter, "u2");
    expect((await handleHoldResume({ waits })).resumed).toBe(0);
    expect(await statusOf("focus_sessions", waiter)).toBe("paused");
    await answer(waiter, "u1");
    // Another session's trigger does not touch it.
    expect(
      (await handleHoldResume({ waits: { sessionId: randomUUID() } })).resumed
    ).toBe(0);
    expect((await handleHoldResume({ waits })).resumed).toBe(1);
    expect(await statusOf("focus_sessions", waiter)).toBe("active");
    expect(await lastOwed(waiter)).toMatchObject({
      from: "paused",
      to: "active",
      actorKind: "system",
      reason: `The person answered what it waited on (answer:${waiter}/Founder picks a host).`,
    });
  });

  it("an answer given BEFORE the pause resumes it at once: the pause's own transition asks for the check (the Inngest trap)", async () => {
    const waiter = await withSlot("u1", answered());
    await pauseOn(waiter, `answer:${waiter}/host`);
    // The reactor sees the pause's transition: it sends the wait check.
    const sent: Array<{ queue: string; data: unknown }> = [];
    const boss = {
      send: async (queue: string, data: unknown) =>
        void sent.push({ queue, data }),
    };
    await holdResumeReactor.handler(
      {
        subjectType: "focus_session",
        subjectId: waiter,
        action: "transition",
        eventId: "e1",
        data: await lastOwed(waiter),
      } as never,
      { boss } as never
    );
    expect(sent).toContainEqual({
      queue: HOLD_RESUME_QUEUE,
      data: { waits: { sessionId: waiter } },
    });
    expect(
      (await handleHoldResume({ waits: { sessionId: waiter } })).resumed
    ).toBe(1);
    expect(await statusOf("focus_sessions", waiter)).toBe("active");
  });

  it("a wait on a slot whose session ENDED without the answer is over: the end asks for the check, the waiter resumes (an orchestrator never strands what it held)", async () => {
    const asker = await withSlot();
    const waiter = await session();
    await pauseOn(waiter, `answer:${asker}/host`);
    const waits = { sessionId: asker };
    // Still open, still unanswered: the wait holds.
    expect((await handleHoldResume({ waits })).resumed).toBe(0);
    expect(await statusOf("focus_sessions", waiter)).toBe("paused");

    await q(`update focus_sessions set status = 'cancelled' where id = $1`, [
      asker,
    ]);
    // The asker's end is a session transition: the reactor sends the check
    // for its slots' waits.
    const sent: Array<{ queue: string; data: unknown; opts: unknown }> = [];
    const boss = {
      send: async (queue: string, data: unknown, opts: unknown) =>
        void sent.push({ queue, data, opts }),
    };
    await holdResumeReactor.handler(
      {
        subjectType: "focus_session",
        subjectId: asker,
        action: "transition",
        eventId: "e-end",
        data: { from: "active", to: "cancelled", category: "lost", hold: null },
      } as never,
      { boss } as never
    );
    expect(sent).toContainEqual({
      queue: HOLD_RESUME_QUEUE,
      data: { waits: { sessionId: asker } },
      opts: {
        singletonKey: "hold-resume:ended:e-end",
        singletonSeconds: HOLD_RESUME_FACT_DEDUP_SECONDS,
      },
    });

    expect((await handleHoldResume({ waits })).resumed).toBe(1);
    expect(await statusOf("focus_sessions", waiter)).toBe("active");
    expect(await lastOwed(waiter)).toMatchObject({
      from: "paused",
      to: "active",
      actorKind: "system",
      reason: `What it waited on (answer:${asker}/host) ended without an answer.`,
    });
  });

  it("a session that ends sends no wait check on any other move, and a closed asker frees its waiters on the hourly sweep too", async () => {
    const sent: Array<{ data: unknown }> = [];
    const boss = {
      send: async (_q: string, data: unknown) => void sent.push({ data }),
    };
    await holdResumeReactor.handler(
      {
        subjectType: "focus_session",
        subjectId: "s-1",
        action: "transition",
        eventId: "e-act",
        data: { from: "paused", to: "active", category: "active", hold: null },
      } as never,
      { boss } as never
    );
    expect(sent.filter((s) => (s.data as { waits?: unknown }).waits)).toEqual(
      []
    );

    const asker = await withSlot();
    const waiter = await session();
    await pauseOn(waiter, `answer:${asker}/host`);
    await q(`update focus_sessions set status = 'closed' where id = $1`, [
      asker,
    ]);
    expect((await handleHoldResume({}, AFTER)).resumed).toBeGreaterThanOrEqual(
      1
    );
    expect(await statusOf("focus_sessions", waiter)).toBe("active");
  });

  it("a proposal wait resumes once the proposal is no longer pending; the hourly sweep finds it too", async () => {
    const waiter = await session();
    const pid = await proposal(waiter);
    await pauseOn(waiter, `proposal:${pid}`);
    expect(
      (await handleHoldResume({ waits: { proposalId: pid } })).resumed
    ).toBe(0);
    await q(`update proposals set status = 'rejected' where id = $1`, [pid]);
    // The sweep (no data) re-checks every wait hold.
    expect((await handleHoldResume({}, AFTER)).resumed).toBeGreaterThanOrEqual(
      1
    );
    expect(await statusOf("focus_sessions", waiter)).toBe("active");
    expect((await lastOwed(waiter)).reason).toBe(
      `What it waited on (proposal:${pid}) was decided.`
    );
  });

  it("a proposal's transition is the ONE trigger of its waits: one check per move, keyed by the move", async () => {
    const sent: Array<{ queue: string; data: unknown; opts: unknown }> = [];
    const boss = {
      send: async (queue: string, data: unknown, opts: unknown) =>
        void sent.push({ queue, data, opts }),
    };
    const moved = (eventId: string, to: string) =>
      holdResumeReactor.handler(
        {
          subjectType: "proposal",
          subjectId: "p-1",
          action: "transition",
          eventId,
          data: { from: "pending", to, category: "done", hold: null },
        } as never,
        { boss } as never
      );
    await moved("e-approve", "approved");
    const waits = sent.filter(
      (s) =>
        (s.data as { waits?: { proposalId?: string } }).waits?.proposalId ===
        "p-1"
    );
    expect(waits).toEqual([
      {
        queue: HOLD_RESUME_QUEUE,
        data: { waits: { proposalId: "p-1" } },
        opts: {
          singletonKey: "hold-resume:proposal:e-approve",
          singletonSeconds: HOLD_RESUME_FACT_DEDUP_SECONDS,
        },
      },
    ]);
  });

  it("a wait on someone else's session, an undeclared slot or someone else's proposal is refused when it is set", async () => {
    const waiter = await session();
    const theirs = await withSlot("u2");
    const mine = await withSlot("u1");
    const theirProposal = await proposal(theirs);
    for (const moves of [
      `answer:${theirs}/host`,
      `answer:${mine}/no such slot`,
      `answer:${randomUUID()}/host`,
      `proposal:${theirProposal}`,
      `proposal:${randomUUID()}`,
    ]) {
      await expect(pauseOn(waiter, moves), moves).rejects.toBeInstanceOf(
        HoldRefusedError
      );
      expect(await statusOf("focus_sessions", waiter)).toBe("active");
    }
  });
});
