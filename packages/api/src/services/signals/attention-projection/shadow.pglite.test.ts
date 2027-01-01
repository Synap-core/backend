/**
 * The needs-you tick through the REAL reads and the REAL router on PGlite: the
 * first tick fills the table, and every later one compares BEFORE it repairs,
 * so a missed event is reported even though the same tick puts it right.
 */
import { describe, it, expect, beforeAll, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  const schema = await import("@synap/database/schema");
  const pg = drizzle(client, { schema });
  return { ...actual, db: pg, getDb: async () => pg };
});

import { pgliteAllTablesDdl } from "../../../__tests__/pglite-ddl.js";
import { writePodSettingsKey } from "../../media-copy/backfill-media-copy.js";
import { projectSession } from "./project-subject.js";
import { NEEDS_YOU_PROJECTION_SETTING } from "./reactor.js";
import {
  checkPerson,
  cleanSettledRows,
  runNeedsYouShadowTick,
} from "./shadow.js";

const ME = "user-me";
const SESSION = randomUUID();

const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);
const items = async () =>
  (
    await q<{ kind: string; settled_at: Date | null }>(
      `select * from needs_you_items`
    )
  ).rows;

const outputs = (slotStatus: string) =>
  JSON.stringify([
    // Still the agent's to do, so the session is not up for review.
    { kind: "code", label: "Build it", status: "pending" },
    {
      kind: "decision",
      label: "Pick the plan",
      owner: "human",
      status: slotStatus,
      blockedReason: "decision",
      owedSince: new Date(Date.now() - 60_000).toISOString(),
    },
  ]);

beforeAll(async () => {
  await h.client!.exec(pgliteAllTablesDdl());
  await q(
    `insert into users (id, name, email, user_type) values ($1, 'Me', 'me@x.io', 'human')`,
    [ME]
  );
  await q(
    `insert into focus_sessions (id, user_id, goal, title, status, origin, expected_outputs, metadata, criteria, started_at, created_at, updated_at)
     values ($1, $2, 'Plan', 'Plan', 'active', 'playbook', $3::jsonb, '{}'::jsonb, '[]'::jsonb, now(), now(), now())`,
    [SESSION, ME, outputs("pending")]
  );
}, 60_000);

describe("needs-you shadow", { timeout: 60_000 }, () => {
  it("does nothing while the setting is off", async () => {
    expect(await runNeedsYouShadowTick()).toBeNull();
    expect(await items()).toEqual([]);
  });

  it("the first tick fills the table and compares nothing", async () => {
    await writePodSettingsKey(NEEDS_YOU_PROJECTION_SETTING, true);
    const state = await runNeedsYouShadowTick();
    expect(state).toMatchObject({ after: null, fillFailed: 0 });
    expect(state!.filledAt).toBeTruthy();
    expect(state!.compared).toBeUndefined();
    expect(await items()).toMatchObject([
      { kind: "owed-slot", settled_at: null },
    ]);
  });

  it("two ticks do the work once", async () => {
    const stamp = () =>
      q<{ projected_at: Date }>(`select projected_at from needs_you_items`);
    const before = await stamp();
    const [one, two] = await Promise.all([
      runNeedsYouShadowTick(),
      runNeedsYouShadowTick(),
    ]);
    // A call while one runs joins it: one comparison, and nothing written.
    expect(two).toBe(one);
    expect(one).toMatchObject({
      history: { comparisons: 1, withDifferences: 0, lastDifferenceAt: null },
      compared: {
        differences: 0,
        wrongBadges: 0,
        live: 1,
        table: 1,
        changed: 0,
        differing: [],
      },
    });
    expect((await stamp()).rows).toEqual(before.rows);
  });

  it("reports a missed event though the same tick repairs it", async () => {
    // Asked, and no event reached the table.
    await q(`delete from needs_you_items`);
    const asked = await runNeedsYouShadowTick();
    expect(asked!.compared).toMatchObject({
      differences: 1,
      missing: 1,
      extra: 0,
      wrongBadges: 1,
      byKind: { "owed-slot": { live: 1, table: 0, missing: 1 } },
      differing: [
        {
          userId: ME,
          differences: 1,
          badge: { live: 1, table: 0 },
          sessionIds: [SESSION],
        },
      ],
    });
    expect(await items()).toMatchObject([{ settled_at: null }]);

    // Answered, and no event reached the table.
    await q(
      `update focus_sessions set expected_outputs = $2::jsonb where id = $1`,
      [SESSION, outputs("done")]
    );
    const answered = await runNeedsYouShadowTick();
    expect(answered!.compared).toMatchObject({
      differences: 1,
      missing: 0,
      extra: 1,
    });
    expect((await items())[0]!.settled_at).not.toBeNull();

    const quiet = await runNeedsYouShadowTick();
    expect(quiet!.compared).toMatchObject({ differences: 0 });
    expect(quiet!.history).toMatchObject({
      comparisons: 4,
      withDifferences: 2,
      lastDifferenceAt: answered!.compared!.at,
    });
  });

  it("reports a row in the wrong fold, and not one with other words", async () => {
    await q(
      `update focus_sessions set expected_outputs = $2::jsonb where id = $1`,
      [SESSION, outputs("pending")]
    );
    await checkPerson(ME);
    await q(`update needs_you_items set title = 'Old words'`);
    expect(await checkPerson(ME)).toMatchObject({
      changed: 1,
      moved: 0,
      badge: { live: 1, table: 1 },
    });
    await q(`update needs_you_items set needs_you_class = 'from_system'`);
    const { compared } = (await runNeedsYouShadowTick())!;
    expect(compared).toMatchObject({
      differences: 1,
      moved: 1,
      missing: 0,
      extra: 0,
      wrongBadges: 1,
      byKind: { "owed-slot": { moved: 1 } },
    });
    expect(await checkPerson(ME)).toMatchObject({ moved: 0 });
  });

  it("a row whose event is still queued is late, not missed", async () => {
    // pg-boss's own tables, as it builds them (as `delivery.pglite.test.ts`).
    const PgBoss = createRequire(
      new URL("../../../../../jobs/package.json", import.meta.url)
    )("pg-boss") as { getConstructionPlans(schema: string): string };
    await h.client!.exec(PgBoss.getConstructionPlans("pgboss"));
    await q(`select pgboss.create_queue($1, '{"policy":"standard"}'::json)`, [
      "needs-you-projection",
    ]);
    const queue = (state: string) =>
      q(
        `insert into pgboss.job (name, state, data) values ('needs-you-projection', $1::pgboss.job_state, $2::jsonb)`,
        [state, JSON.stringify({ sessionId: SESSION, factId: null })]
      );
    // One that already ran explains nothing.
    await queue("completed");
    await q(`delete from needs_you_items`);
    expect(await checkPerson(ME)).toMatchObject({ missing: 1, late: 0 });
    await queue("created");
    await q(`delete from needs_you_items`);
    expect(await checkPerson(ME)).toMatchObject({ missing: 0, late: 1 });
    expect(await items()).toHaveLength(1);
    await h.client!.exec(`drop schema pgboss cascade`);
  });

  it("a fold that time moves is counted apart; the wrong badge still is", async () => {
    await q(`update needs_you_items set needs_you_class = 'stopped'`);
    expect((await runNeedsYouShadowTick())!.compared).toMatchObject({
      differences: 0,
      moved: 0,
      timed: 1,
      wrongBadges: 1,
    });
  });

  it("two asks with one label are two rows, as the badge counts them", async () => {
    const [, ask] = JSON.parse(outputs("pending"));
    await q(
      `update focus_sessions set expected_outputs = $2::jsonb where id = $1`,
      [
        SESSION,
        JSON.stringify([
          { kind: "code", label: "Build it", status: "pending" },
          { ...ask, key: "plan" },
          { ...ask, key: "plan-2" },
        ]),
      ]
    );
    await checkPerson(ME);
    expect(await checkPerson(ME)).toMatchObject({
      live: 2,
      table: 2,
      badge: { live: 2, table: 2 },
    });
  });

  it("deletes a row settled over 30 days ago, and no other", async () => {
    const settled = (key: string, days: number | null) =>
      q(
        `insert into needs_you_items (attention_key, user_id, kind, title, signal, needs_you_class, occurred_at, settled_at)
         values ($1, 'gone', 'notification', 't', '{}'::jsonb, 'needs_you', now(), now() - $2::int * interval '1 day')`,
        [key, days]
      );
    await settled("oldest", 60);
    await settled("old", 31);
    await settled("recent", 29);
    await settled("open", null);
    const left = async () =>
      (
        await q<{ attention_key: string }>(
          `select attention_key from needs_you_items where user_id = 'gone' order by 1`
        )
      ).rows.map((r) => r.attention_key);
    // Bounded, the oldest first.
    expect(await cleanSettledRows(new Date(), 1)).toBe(1);
    expect(await left()).toEqual(["old", "open", "recent"]);
    expect(await cleanSettledRows()).toBe(1);
    expect(await left()).toEqual(["open", "recent"]);
    await q(`delete from needs_you_items where user_id = 'gone'`);
  });

  it("goes on where the last tick stopped", async () => {
    await writePodSettingsKey("needsYouShadow", {
      filledAt: new Date().toISOString(),
      // Everybody sorts before this one: nobody is left in this walk.
      after: "zzzz",
    });
    expect(await runNeedsYouShadowTick()).toMatchObject({
      after: null,
      compared: { users: 0 },
    });
    expect(await runNeedsYouShadowTick()).toMatchObject({
      compared: { users: 1 },
    });
  });
});

describe("needs-you shadow: asks of one cause", { timeout: 60_000 }, () => {
  const CAUSE = "cause:connection:github";
  const ask = (key: string, extra: Record<string, unknown> = {}) => ({
    kind: "decision",
    key,
    label: `Connect the code host (${key})`,
    owner: "human",
    status: "pending",
    blockedReason: "credential",
    owedSince: new Date(Date.now() - 60_000).toISOString(),
    ask: {
      mode: "provide",
      provide: { kind: "connection", service: "github" },
    },
    ...extra,
  });

  /** A user with two sessions, each holding one of the two asks. */
  async function twoSessions(userId: string, merged: boolean) {
    const [first, second] = [randomUUID(), randomUUID()];
    await q(
      `insert into users (id, name, email, user_type) values ($1, 'Me', $2, 'human')`,
      [userId, `${userId}@x.io`]
    );
    const joined = {
      retiredAt: new Date().toISOString(),
      retiredReason: "merged",
      mergedInto: { sessionId: first, key: "a" },
    };
    for (const [id, slot] of [
      [first, ask("a")],
      [second, ask("b", merged ? joined : {})],
    ] as const) {
      await q(
        `insert into focus_sessions (id, user_id, goal, title, status, origin, expected_outputs, metadata, criteria, started_at, created_at, updated_at)
         values ($1, $2, 'Ship', 'Ship', 'active', 'playbook', $3::jsonb, '{}'::jsonb, '[]'::jsonb, now(), now(), now())`,
        [
          id,
          userId,
          JSON.stringify([
            { kind: "code", label: "Build it", status: "pending" },
            slot,
          ]),
        ]
      );
      await projectSession(id, null);
    }
  }

  const open = async (userId: string) =>
    (
      await q<{ cause_key: string | null; count: number }>(
        `select cause_key, (signal->>'count')::int as count from needs_you_items
         where user_id = $1 and settled_at is null`,
        [userId]
      )
    ).rows;

  const matching = {
    missing: 0,
    extra: 0,
    moved: 0,
  };

  it("an ask merged into the first leaves one row that carries the cause", async () => {
    await twoSessions("user-merged", true);
    // The first session's row was filed before the second ask merged into it.
    await checkPerson("user-merged");
    expect(await open("user-merged")).toEqual([{ cause_key: CAUSE, count: 2 }]);
    expect(await checkPerson("user-merged")).toMatchObject({
      live: 1,
      table: 1,
      ...matching,
    });
  });

  it("two live asks of one cause are two rows on both sides", async () => {
    await twoSessions("user-live", false);
    expect(await open("user-live")).toEqual([
      { cause_key: CAUSE, count: 1 },
      { cause_key: CAUSE, count: 1 },
    ]);
    expect(await checkPerson("user-live")).toMatchObject({
      live: 2,
      table: 2,
      ...matching,
    });
  });
});
