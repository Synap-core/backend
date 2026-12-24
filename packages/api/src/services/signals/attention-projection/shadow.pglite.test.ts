/**
 * The needs-you shadow through the REAL reads and the REAL router on PGlite:
 * the first tick backfills and finds no difference, a missing row is a
 * difference, and the sweep settles a row whose state changed with no fact.
 */
import { describe, it, expect, beforeAll, vi } from "vitest";
import { randomUUID } from "node:crypto";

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
  compareNeedsYouShadow,
  runNeedsYouShadowTick,
  sweepNeedsYouItems,
  SWEEP_OPEN_LIMIT,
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

  it("backfills on switch-on and matches today's read", async () => {
    await writePodSettingsKey(NEEDS_YOU_PROJECTION_SETTING, true);
    const state = await runNeedsYouShadowTick();
    expect(state!.backfill).toMatchObject({ sessions: 1, failed: 0 });
    expect(await items()).toMatchObject([
      { kind: "owed-slot", settled_at: null },
    ]);
    expect(state!.shadow).toMatchObject({
      failedUsers: 0,
      liveRows: 1,
      tableRows: 1,
      onlyLive: 0,
      onlyTable: 0,
      distinctOnlyLive: 0,
      distinctOnlyTable: 0,
    });
  });

  it("reports a missing row", async () => {
    await q(`delete from needs_you_items`);
    expect(await compareNeedsYouShadow(ME)).toMatchObject({
      liveRows: 1,
      tableRows: 0,
      onlyLive: 1,
      onlyTable: 0,
      distinctOnlyLive: 1,
      sampleSessionIds: [SESSION],
    });
  });

  it("sweeps: restores the row, then settles it with no fact", async () => {
    const restored = await runNeedsYouShadowTick();
    expect(restored!.sweep).toMatchObject({ sessions: 1, failed: 0 });
    expect(await items()).toHaveLength(1);

    await q(
      `update focus_sessions set expected_outputs = $2::jsonb where id = $1`,
      [SESSION, outputs("done")]
    );
    const state = await runNeedsYouShadowTick();
    const [row] = await items();
    expect(row!.settled_at).not.toBeNull();
    expect(state!.shadow).toMatchObject({ onlyLive: 0, onlyTable: 0 });
  });

  it("caps the open-row sessions a sweep takes, stalest first", async () => {
    expect(SWEEP_OPEN_LIMIT).toBe(500);
    // Rows of sessions that no longer exist: a swept one settles.
    for (const [key, age] of [
      ["new", "1 day"],
      ["old", "3 days"],
      ["mid", "2 days"],
    ]) {
      await q(
        `insert into needs_you_items (attention_key, user_id, kind, session_id, title, signal, needs_you_class, occurred_at, projected_at)
         values ($1, $2, 'owed-slot', gen_random_uuid(), 't', '{}'::jsonb, 'needs_you', now(), now() - $3::interval)`,
        [key, ME, age]
      );
    }
    expect((await sweepNeedsYouItems(new Date(), 2)).openCapped).toBe(true);
    const open = await q<{ attention_key: string }>(
      `select attention_key from needs_you_items where settled_at is null`
    );
    expect(open.rows).toEqual([{ attention_key: "new" }]);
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
    onlyLive: 0,
    onlyTable: 0,
    liveDistinct: 1,
    tableDistinct: 1,
    distinctOnlyLive: 0,
    distinctOnlyTable: 0,
  };

  it("an ask merged into the first leaves one row that carries the cause", async () => {
    await twoSessions("user-merged", true);
    // The first session's row was filed before the second ask merged into it.
    await sweepNeedsYouItems();
    expect(await open("user-merged")).toEqual([{ cause_key: CAUSE, count: 2 }]);
    expect(await compareNeedsYouShadow("user-merged")).toMatchObject({
      liveRows: 1,
      tableRows: 1,
      ...matching,
    });
  });

  it("two live asks of one cause are two rows and one item on both sides", async () => {
    await twoSessions("user-live", false);
    expect(await open("user-live")).toEqual([
      { cause_key: CAUSE, count: 1 },
      { cause_key: CAUSE, count: 1 },
    ]);
    expect(await compareNeedsYouShadow("user-live")).toMatchObject({
      liveRows: 2,
      tableRows: 2,
      ...matching,
    });
  });
});
