/**
 * `health_snapshots` reads and writes on PGlite (the table from migration
 * 0476's own SQL): a reading round-trips exactly; the latest read picks the
 * newest per key and never looks past its constant bound; a trend is the last
 * reading of each UTC day, oldest first, bounded by its days; the prune
 * deletes only what is past retention, at most a batch per call.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import type { db as DatabaseHandle } from "@synap/database";
import type { MetricReading } from "../metrics/types.js";
import {
  LATEST_LOOKBACK_DAYS,
  SNAPSHOT_RETENTION_DAYS,
  THIN_AFTER_DAYS,
  pruneSnapshots,
  readLatestReadings,
  readTrends,
  writeSnapshots,
} from "../snapshots.js";
import { snapshotDb } from "./fakes.js";

const NOW = new Date("2026-12-04T12:00:00.000Z");
const H = 3_600_000;
const D = 24 * H;
const ago = (ms: number) => new Date(NOW.getTime() - ms).toISOString();

let client: PGlite;
let database: typeof DatabaseHandle;
beforeAll(async () => {
  ({ client, database } = await snapshotDb());
}, 60_000);
afterAll(async () => {
  await client.close();
});
beforeEach(async () => {
  await client.exec(`DELETE FROM health_snapshots`);
});

const reading = (over: Partial<MetricReading> = {}): MetricReading => ({
  key: "work.stuck",
  section: "work",
  label: "Sessions stuck",
  unit: "count",
  windowDays: 0,
  at: NOW.toISOString(),
  value: 3,
  exact: true,
  mark: "attention",
  reason: "Three sessions have not moved in a week.",
  ...over,
});

describe("writeSnapshots + readLatestReadings", () => {
  it("round-trips a full reading exactly", async () => {
    const full = reading({
      key: "work.closed",
      unit: "rate",
      windowDays: 14,
      value: 0.75,
      numerator: 3,
      denominator: 4,
      exact: false,
      mark: "degraded",
      reason: "Only 3 of 4 sessions closed properly (100+ scanned).",
      breakdown: { closed: 3, dropped: 1 },
      sample: [
        {
          kind: "session",
          id: "11111111-1111-4111-8111-111111111111",
          label: "Fix the login",
          note: "dropped after 6 days",
        },
      ],
      at: ago(H),
    });
    const failed = reading({
      key: "work.broken",
      value: null,
      mark: "attention",
      reason: "Broken could not be read.",
      error: "relation does not exist",
      at: ago(2 * H),
    });
    expect(await writeSnapshots([full, failed], database)).toBe(2);
    const latest = await readLatestReadings(
      ["work.closed", "work.broken", "work.never"],
      NOW,
      database
    );
    expect(latest.get("work.closed")).toEqual(full);
    expect(latest.get("work.broken")).toEqual(failed);
    expect(latest.has("work.never")).toBe(false);
  });

  it("a reading written without `exact` reads back exact; unset fields stay unset", async () => {
    const minimal: MetricReading = reading();
    delete minimal.exact;
    await writeSnapshots([minimal], database);
    const back = (await readLatestReadings(["work.stuck"], NOW, database)).get(
      "work.stuck"
    )!;
    expect(back).toEqual({ ...minimal, exact: true });
    expect("numerator" in back || "breakdown" in back || "error" in back).toBe(
      false
    );
  });

  it("picks the newest reading per key", async () => {
    await writeSnapshots(
      [
        reading({ at: ago(3 * H), value: 1 }),
        reading({ at: ago(1 * H), value: 2 }),
        reading({ at: ago(2 * H), value: 9 }),
        reading({ key: "work.other", at: ago(5 * H), value: 7 }),
      ],
      database
    );
    const latest = await readLatestReadings(
      ["work.stuck", "work.other"],
      NOW,
      database
    );
    expect(latest.get("work.stuck")!.value).toBe(2);
    expect(latest.get("work.other")!.value).toBe(7);
  });

  it("never looks past its bound: an older reading is no reading", async () => {
    await writeSnapshots(
      [reading({ at: ago(LATEST_LOOKBACK_DAYS * D + H) })],
      database
    );
    expect((await readLatestReadings(["work.stuck"], NOW, database)).size).toBe(
      0
    );
  });
});

describe("readTrends", () => {
  it("is the last reading of each UTC day, oldest first, within its days", async () => {
    await writeSnapshots(
      [
        // 2026-12-04: two readings, the later wins.
        reading({ at: "2026-12-04T01:00:00.000Z", value: 1, mark: "ok" }),
        reading({
          at: "2026-12-04T11:00:00.000Z",
          value: 2,
          mark: "attention",
        }),
        // 2026-12-03: 23:59 UTC is still the 3rd.
        reading({ at: "2026-12-03T08:00:00.000Z", value: 5 }),
        reading({ at: "2026-12-03T23:59:00.000Z", value: 6, mark: "degraded" }),
        // An unmeasured reading on the 2nd (no population): value null.
        reading({ at: "2026-12-02T10:00:00.000Z", value: null }),
        // Outside 3 days.
        reading({ at: "2026-11-30T10:00:00.000Z", value: 99 }),
        reading({
          key: "work.other",
          at: "2026-12-04T10:00:00.000Z",
          value: 4,
        }),
      ],
      database
    );
    const trends = await readTrends(
      ["work.stuck", "work.other", "work.never"],
      NOW,
      3,
      database
    );
    expect(trends.get("work.stuck")).toEqual([
      { day: "2026-12-02", value: null, mark: "attention" },
      { day: "2026-12-03", value: 6, mark: "degraded" },
      { day: "2026-12-04", value: 2, mark: "attention" },
    ]);
    expect(trends.get("work.other")).toEqual([
      { day: "2026-12-04", value: 4, mark: "attention" },
    ]);
    expect(trends.has("work.never")).toBe(false);
  });
});

describe("readTrends ignores failed readings", () => {
  it("a good reading then a failed one keeps the good value; a day of only failures has no point", async () => {
    const failed = { value: null, error: "relation does not exist" };
    await writeSnapshots(
      [
        reading({ at: "2026-12-04T08:00:00.000Z", value: 4, mark: "ok" }),
        reading({ at: "2026-12-04T11:00:00.000Z", ...failed }),
        reading({ at: "2026-12-03T11:00:00.000Z", ...failed }),
      ],
      database
    );
    expect(
      (await readTrends(["work.stuck"], NOW, 3, database)).get("work.stuck")
    ).toEqual([{ day: "2026-12-04", value: 4, mark: "ok" }]);
  });
});

describe("pruneSnapshots", () => {
  it("keeps every row for 14 days; older, only the last of each metric's UTC day", async () => {
    const day = (n: number, hour: number) => {
      const d = new Date(NOW.getTime() - n * D);
      d.setUTCHours(hour, 0, 0, 0);
      return d.toISOString();
    };
    await writeSnapshots(
      [
        // Within 14 days: all kept.
        reading({ at: day(5, 1), value: 1 }),
        reading({ at: day(5, 23), value: 2 }),
        // 20 days ago: three on one UTC day, the 23:00 one stays.
        reading({ at: day(20, 1), value: 3 }),
        reading({ at: day(20, 10), value: 4 }),
        reading({ at: day(20, 23), value: 5 }),
        // 30 days ago: per metric, not per day.
        reading({ at: day(30, 2), value: 6 }),
        reading({ at: day(30, 9), value: 7 }),
        reading({ key: "work.other", at: day(30, 3), value: 8 }),
        // Past retention: gone.
        reading({ at: day(SNAPSHOT_RETENTION_DAYS + 1, 12), value: 9 }),
      ],
      database
    );
    expect(THIN_AFTER_DAYS).toBe(14);
    let gone = 0;
    for (let i = 0; i < 10; i++) {
      const n = await pruneSnapshots(NOW, database, 1);
      expect(n).toBeLessThanOrEqual(1);
      gone += n;
      if (n === 0) break;
    }
    expect(gone).toBe(4);
    const left = await client.query<{ metric_key: string; value: number }>(
      `SELECT metric_key, value FROM health_snapshots ORDER BY value`
    );
    expect(left.rows.map((r) => `${r.metric_key}:${r.value}`)).toEqual([
      "work.stuck:1",
      "work.stuck:2",
      "work.stuck:5",
      "work.stuck:7",
      "work.other:8",
    ]);
  });

  it("deletes only what is past retention, at most a batch per call", async () => {
    const old = SNAPSHOT_RETENTION_DAYS * D + H;
    await writeSnapshots(
      [
        reading({ at: ago(old), value: 1 }),
        reading({ at: ago(old + D), value: 2 }),
        reading({ at: ago(old + 2 * D), value: 3 }),
        reading({ at: ago(SNAPSHOT_RETENTION_DAYS * D - H), value: 4 }),
        reading({ at: ago(H), value: 5 }),
      ],
      database
    );
    expect(await pruneSnapshots(NOW, database, 2)).toBe(2);
    expect(await pruneSnapshots(NOW, database, 2)).toBe(1);
    expect(await pruneSnapshots(NOW, database, 2)).toBe(0);
    const left = await client.query<{ value: number }>(
      `SELECT value FROM health_snapshots ORDER BY value`
    );
    expect(left.rows.map((r) => r.value)).toEqual([4, 5]);
  });
});
