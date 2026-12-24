/**
 * The WORK metrics' SQL reads, on PGlite: each seeds rows that must count
 * and rows that must NOT (outside the window, outside the population: an
 * automation session, a receipt, an intake run), then asserts the value,
 * the counts, the mark and the sample order.
 *
 * Real: every read in `closed-properly.ts`, `on-playbook.ts`,
 * `filed-into-goal.ts`, `time-in-stage.ts`, `link-use.ts`, the population
 * predicate (`population.ts`, over `session-kind.ts`) and the background
 * stamp (`stampClosedSessions`). Stubbed: `loadOpenRequiredWork` (its own
 * suites pin it; here it answers per session id, and the test asserts WHICH
 * sessions it was asked about).
 */
import { describe, it, expect, beforeAll, beforeEach, vi } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
  openFor: new Set<string>(),
  throwFor: new Set<string>(),
  asked: [] as string[],
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  return { ...actual, db: drizzle(client) };
});

vi.mock("../../../../focus-sessions/close-not-done.js", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  loadOpenRequiredWork: async (s: { id: string }) => {
    h.asked.push(s.id);
    if (h.throwFor.has(s.id)) throw new Error("evaluations unreadable");
    return {
      criteria: [],
      outcomes: h.openFor.has(s.id)
        ? [{ key: "pr", label: "Pull request", owner: "agent" }]
        : [],
      owedByPerson: [],
      unreadMessages: [],
      waiting: { criteria: [], outcomes: [] },
    };
  },
}));

import { is } from "drizzle-orm";
import { getTableConfig, PgTable } from "drizzle-orm/pg-core";
import * as schema from "@synap/database/schema";
import {
  CLOSE_CHECK_BATCH,
  readClosedProperly,
  stampClosedSessions,
} from "../closed-properly.js";
import { readOnPlaybook } from "../on-playbook.js";
import { readFiledIntoGoal } from "../filed-into-goal.js";
import { readTimeInStage } from "../time-in-stage.js";
import { readLinkUse } from "../link-use.js";

const USER = "11111111-1111-4111-8111-111111111111";
const BASIC =
  /^(text|uuid|jsonb|json|boolean|integer|bigint|real|numeric|timestamp|date|varchar|double precision|smallint)/;

function ddlFor(table: PgTable): string {
  const cfg = getTableConfig(table);
  const cols = cfg.columns.map((c) => {
    const t = c.getSQLType();
    const type = t.endsWith("[]")
      ? t
      : BASIC.test(t)
        ? t.replace(/\(.*\)/, "")
        : "text";
    return `"${c.name}" ${type}${c.primary ? " primary key" : ""}`;
  });
  return `create table if not exists "${cfg.name}" (${cols.join(", ")});`;
}
const q = <T = unknown>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

const NOW = new Date();
const ctx = { now: NOW };
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const ago = (ms: number) => new Date(NOW.getTime() - ms).toISOString();

interface SessionSeed {
  title?: string;
  status?: string;
  origin?: string | null;
  playbookId?: string | null;
  trackId?: string | null;
  metadata?: Record<string, unknown>;
  startedAgo?: number;
  closedAgo?: number | null;
  updatedAgo?: number;
  stageHistory?: unknown[];
  stages?: unknown[];
  currentStage?: string | null;
  verificationReport?: unknown;
}

async function session(s: SessionSeed = {}): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into focus_sessions (id, user_id, goal, title, status, origin, playbook_id, track_id, metadata,
       started_at, created_at, closed_at, updated_at, stage_history, stages, current_stage, criteria,
       expected_outputs, verification_report)
     values ($1, $2, 'a goal', $3, $4, $5, $6, $7, $8::jsonb, $9, $9, $10, $11, $12::jsonb, $13::jsonb, $14,
       '[]'::jsonb, '[]'::jsonb, $15::jsonb)`,
    [
      id,
      USER,
      s.title ?? null,
      s.status ?? "active",
      s.origin ?? null,
      s.playbookId ?? null,
      s.trackId ?? null,
      JSON.stringify(s.metadata ?? {}),
      ago(s.startedAgo ?? HOUR),
      s.closedAgo == null ? null : ago(s.closedAgo),
      ago(s.updatedAgo ?? s.closedAgo ?? HOUR),
      JSON.stringify(s.stageHistory ?? []),
      JSON.stringify(s.stages ?? []),
      s.currentStage ?? null,
      s.verificationReport === undefined
        ? null
        : JSON.stringify(s.verificationReport),
    ]
  );
  return id;
}

const ended = (status: string, closedAgo: number, more: SessionSeed = {}) =>
  session({ status, closedAgo, startedAgo: closedAgo + DAY, ...more });
const stamp = (open: boolean) => ({
  healthCloseCheck: {
    open,
    criteria: 0,
    outcomes: open ? 1 : 0,
    owedByPerson: 0,
    unreadMessages: 0,
    at: ago(0),
  },
});
const automation = { automationRunId: randomUUID() };
const receipt = { kind: "agent-proposal-package" };

beforeAll(async () => {
  for (const value of Object.values(schema)) {
    if (is(value, PgTable)) await h.client!.exec(ddlFor(value as PgTable));
  }
}, 120_000);

beforeEach(async () => {
  await h.client!.exec(
    "delete from focus_sessions; delete from playbook_runs; delete from links; delete from relations;"
  );
  h.openFor.clear();
  h.throwFor.clear();
  h.asked.length = 0;
});

describe("work.closed_properly read", () => {
  it("counts proper / not done / not yet checked / budget stops over the window and the population", async () => {
    await ended("closed", DAY, { metadata: stamp(false), title: "Proper" });
    const agentAnyway = await ended("closed", 2 * DAY, {
      title: "Closed anyway",
      verificationReport: { closedNotDone: { reason: "r" } },
    });
    const openStamp = await ended("failed", DAY, {
      title: "Failed open",
      metadata: stamp(true),
    });
    await ended("cancelled", DAY); // not checked yet
    await ended("closed", DAY, {
      metadata: { healthCloseCheck: { checkFailed: true, at: ago(0) } },
    }); // its check threw: neither passing nor unchecked
    const budget = await ended("failed", DAY, { metadata: stamp(true) });
    await q(
      "insert into playbook_runs (id, playbook_id, session_id, status, started_at, stop_reason) values ($1, $2, $3, 'failed', now(), 'budget')",
      [randomUUID(), randomUUID(), budget]
    );
    // Must NOT count: ended before the window, an automation session, a
    // receipt, an intake run, a live session.
    await ended("closed", 10 * DAY, { metadata: stamp(true) });
    await ended("closed", DAY, {
      metadata: { ...stamp(true), ...automation },
    });
    await ended("closed", DAY, { metadata: { ...stamp(true), ...receipt } });
    await ended("closed", DAY, {
      metadata: { ...stamp(true), intake: { id: "x" } },
    });
    await session({ status: "active", metadata: stamp(true) });

    const v = await readClosedProperly(ctx);
    expect(v.breakdown).toEqual({
      proper: 1,
      notDone: 2,
      notYetChecked: 1,
      checkFailed: 1,
      budgetStopped: 1,
    });
    expect(v.numerator).toBe(1);
    expect(v.denominator).toBe(3);
    expect(v.value).toBeCloseTo(1 / 3);
    expect(v.mark).toBe("degraded");
    expect(v.reason).toContain("1 could not be checked");
    // Newest end first.
    expect(v.sample?.map((s) => s.id)).toEqual([openStamp, agentAnyway]);
    expect(v.sample?.[0]?.label).toBe("Failed open");
  });

  it("is null (not 0) when nothing checked ended in the window", async () => {
    await ended("closed", DAY); // ended, not checked yet
    const v = await readClosedProperly(ctx);
    expect(v.value).toBeNull();
    expect(v.breakdown?.notYetChecked).toBe(1);
  });
});

describe("work.closed_properly prepare (the background stamp)", () => {
  it("stamps only the unstamped ended work sessions of the window, without moving updated_at", async () => {
    const open = await ended("closed", DAY);
    const clean = await ended("cancelled", 2 * DAY);
    h.openFor.add(open);
    const already = await ended("closed", DAY, { metadata: stamp(false) });
    const agentAnyway = await ended("closed", DAY, {
      verificationReport: { closedNotDone: { reason: "r" } },
    });
    const old = await ended("closed", 9 * DAY);
    const auto = await ended("closed", DAY, { metadata: automation });
    const live = await session({ status: "active" });

    const before = await q<{ id: string; updated_at: string }>(
      "select id, updated_at::text from focus_sessions order by id"
    );
    expect(await stampClosedSessions(ctx)).toEqual({ stamped: 2, failed: 0 });
    // Oldest end first.
    expect(h.asked).toEqual([clean, open]);
    for (const id of [already, agentAnyway, old, auto, live]) {
      expect(h.asked).not.toContain(id);
    }
    const after = await q<{ id: string; updated_at: string }>(
      "select id, updated_at::text from focus_sessions order by id"
    );
    expect(after.rows).toEqual(before.rows);

    const stamps = await q<{
      id: string;
      c: { open: boolean; outcomes: number };
    }>(
      "select id, metadata -> 'healthCloseCheck' as c from focus_sessions where id = any($1)",
      [[open, clean]]
    );
    const byId = new Map(stamps.rows.map((r) => [r.id, r.c]));
    expect(byId.get(open)).toMatchObject({ open: true, outcomes: 1 });
    expect(byId.get(clean)).toMatchObject({ open: false, outcomes: 0 });

    // A second run finds nothing left to stamp.
    expect(await stampClosedSessions(ctx)).toEqual({ stamped: 0, failed: 0 });
    const v = await readClosedProperly(ctx);
    // proper: clean + already; not done: open + agentAnyway.
    expect(v.breakdown).toMatchObject({
      proper: 2,
      notDone: 2,
      notYetChecked: 0,
    });
  });

  it("a check that throws is stamped checkFailed and does not stop the others", async () => {
    const first = await ended("closed", 3 * DAY);
    const broken = await ended("closed", 2 * DAY);
    const last = await ended("closed", DAY);
    h.throwFor.add(broken);

    expect(await stampClosedSessions(ctx)).toEqual({ stamped: 2, failed: 1 });
    expect(h.asked).toEqual([first, broken, last]);
    const v = await readClosedProperly(ctx);
    expect(v.breakdown).toMatchObject({
      proper: 2,
      notDone: 0,
      notYetChecked: 0,
      checkFailed: 1,
    });
    expect(v.value).toBe(1);
    expect(v.reason).toContain("1 could not be checked");

    // The next run tries it again, after any session never checked.
    const fresh = await ended("closed", 4 * DAY);
    h.asked.length = 0;
    h.throwFor.clear();
    expect(await stampClosedSessions(ctx)).toEqual({ stamped: 2, failed: 0 });
    expect(h.asked).toEqual([fresh, broken]);
    expect((await readClosedProperly(ctx)).breakdown).toMatchObject({
      proper: 4,
      checkFailed: 0,
    });
  });

  it("stamps at most CLOSE_CHECK_BATCH sessions per run", async () => {
    await q(
      `insert into focus_sessions (id, user_id, goal, status, metadata, started_at, closed_at, updated_at, criteria, expected_outputs)
       select gen_random_uuid(), $1, 'g', 'closed', '{}'::jsonb, $2::timestamptz, $2::timestamptz, $2::timestamptz, '[]'::jsonb, '[]'::jsonb
       from generate_series(1, $3::int)`,
      [USER, ago(DAY), CLOSE_CHECK_BATCH + 1]
    );
    expect(CLOSE_CHECK_BATCH).toBe(50);
    expect((await stampClosedSessions(ctx)).stamped).toBe(CLOSE_CHECK_BATCH);
    const v = await readClosedProperly(ctx);
    expect(v.breakdown?.notYetChecked).toBe(1);
    expect((await stampClosedSessions(ctx)).stamped).toBe(1);
  });
});

describe("work.on_playbook and work.filed_into_goal", () => {
  it("splits chosen and inherited playbooks over the sessions started in the window", async () => {
    const track = randomUUID();
    await session({ playbookId: randomUUID(), trackId: track }); // chosen, no boundBy
    await session({
      playbookId: randomUUID(),
      trackId: track,
      metadata: { boundBy: { rung: "parent" } },
    }); // inherited
    await session({
      playbookId: randomUUID(),
      metadata: { boundBy: { rung: "explicit" } },
    }); // chosen
    await session({ metadata: { boundBy: { rung: "parent" } } }); // no playbook
    // Must NOT count: started before the window, an automation session, a receipt.
    await session({
      playbookId: randomUUID(),
      trackId: track,
      startedAgo: 10 * DAY,
    });
    await session({ playbookId: randomUUID(), metadata: automation });
    await session({ playbookId: randomUUID(), metadata: receipt });

    const v = await readOnPlaybook(ctx);
    expect(v.breakdown).toEqual({
      started: 4,
      onPlaybook: 3,
      chosen: 2,
      inherited: 1,
    });
    expect(v.value).toBe(0.75);
    expect(v.mark).toBe("neutral");

    const g = await readFiledIntoGoal(ctx);
    expect(g.breakdown).toEqual({ started: 4, filed: 2 });
    expect(g.value).toBe(0.5);
  });

  it("is null when no work session started in the window", async () => {
    await session({ startedAgo: 8 * DAY, playbookId: randomUUID() });
    expect((await readOnPlaybook(ctx)).value).toBeNull();
    expect((await readFiledIntoGoal(ctx)).value).toBeNull();
  });
});

describe("work.time_in_stage", () => {
  const entry = (stageKey: string, agoMs: number) => ({
    stageKey,
    fromStage: null,
    enteredAt: ago(agoMs),
    actor: USER,
    userId: USER,
    via: "advance",
  });

  it("takes p50 / p90 over the stage exits inside the window, and samples the longest sitters", async () => {
    // Exits: at -31d (outside the 30-day window) and at -1d (30 days long).
    const s1 = await session({
      title: "Long one",
      currentStage: "c",
      stages: [{ key: "c", name: "Review" }],
      stageHistory: [
        entry("a", 35 * DAY),
        entry("b", 31 * DAY),
        entry("c", DAY),
      ],
    });
    // Exits of 2 h and 6 h.
    const s2 = await session({
      title: "Quick one",
      currentStage: "z",
      stageHistory: [
        entry("x", 10 * HOUR),
        entry("y", 8 * HOUR),
        entry("z", 2 * HOUR),
      ],
    });
    // Must NOT count: an automation session's moves; a closed session in the sample.
    await session({
      metadata: automation,
      currentStage: "q",
      stageHistory: [entry("p", 50 * DAY), entry("q", 3 * HOUR)],
    });
    await session({
      status: "closed",
      currentStage: "k",
      stageHistory: [entry("k", 20 * DAY)],
    });
    // A session closed before the window is never read: its ledger is not
    // exploded. Its exits here are seeded INSIDE the window on purpose (a
    // real one cannot have them: a reopen clears closed_at) so that only the
    // closed_at bound, not the exit-time bound, keeps them out.
    await session({
      status: "closed",
      closedAgo: 40 * DAY,
      currentStage: "n",
      stageHistory: [entry("m", 50 * DAY), entry("n", 5 * HOUR)],
    });
    // A session closed long ago with its exits before the window.
    await session({
      status: "closed",
      closedAgo: 60 * DAY,
      stageHistory: [entry("u", 90 * DAY), entry("v", 70 * DAY)],
    });

    const v = await readTimeInStage(ctx);
    // Durations 2, 6, 720 hours: p50 6; p90 = 6 + 0.8 * (720 - 6).
    expect(v.breakdown).toEqual({ p50: 6, p90: 577.2, exits: 3 });
    expect(v.value).toBe(6);
    expect(v.sample?.map((s) => s.id)).toEqual([s1, s2]);
    expect(v.sample?.[0]?.note).toBe("in Review for 1 day");
    expect(v.sample?.[1]?.note).toBe("in z for 0 days");
  });

  it("is null when no stage was left in the window", async () => {
    await session({
      currentStage: "b",
      stageHistory: [entry("a", 40 * DAY), entry("b", 35 * DAY)],
    });
    const v = await readTimeInStage(ctx);
    expect(v.value).toBeNull();
    expect(v.breakdown).toEqual({ exits: 0 });
  });
});

describe("work.link_use", () => {
  async function link(type: string, agoMs: number, metadata = {}) {
    await q(
      "insert into links (id, from_type, from_id, to_type, to_id, link_type, metadata, created_at) values ($1, 'session', $2, 'session', $3, $4, $5::jsonb, $6)",
      [
        randomUUID(),
        randomUUID(),
        randomUUID(),
        type,
        JSON.stringify(metadata),
        ago(agoMs),
      ]
    );
  }
  async function relation(agoMs: number) {
    await q(
      "insert into relations (id, user_id, type, created_at) values ($1, $2, 'relates_to', $3)",
      [randomUUID(), USER, ago(agoMs)]
    );
  }

  it("counts the links and relations made in the window, per type", async () => {
    await link("blocked_by", HOUR);
    await link("blocked_by", DAY);
    await link("blocked_by", DAY, { option: "a" }); // a decision arm
    await link("serves", DAY);
    await link("spawned_from", DAY);
    await link("attaches", DAY);
    // A sub-project in its parent project: a link, not a goal link.
    await q(
      "insert into links (id, from_type, from_id, to_type, to_id, link_type, metadata, created_at) values ($1, 'project', $2, 'project', $3, 'serves', '{}'::jsonb, $4)",
      [randomUUID(), randomUUID(), randomUUID(), ago(DAY)]
    );
    await relation(HOUR);
    await relation(2 * DAY);
    // Must NOT count: made before the window.
    await link("blocked_by", 8 * DAY);
    await link("serves", 30 * DAY);
    await relation(9 * DAY);

    const v = await readLinkUse(ctx);
    expect(v.breakdown).toEqual({
      blockedBy: 2,
      decisionArms: 1,
      serves: 1,
      spawnedFrom: 1,
      otherLinks: 2,
      relations: 2,
    });
    expect(v.value).toBe(9);
    expect(v.mark).toBe("neutral");
  });
});
