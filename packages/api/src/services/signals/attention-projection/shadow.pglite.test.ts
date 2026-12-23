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
import { NEEDS_YOU_PROJECTION_SETTING } from "./reactor.js";
import { compareNeedsYouShadow, runNeedsYouShadowTick } from "./shadow.js";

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
});
