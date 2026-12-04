/**
 * The health tick on PGlite (`health_snapshots` from migration 0476's SQL),
 * with fake metrics: a live metric is read every tick; a daily one only when
 * its newest reading is 23 h old (or it has none); `prepare` runs before the
 * read, and a failed prepare still reads; a metric whose read throws is
 * STORED as failed and every other metric is still stored; at most 4 reads
 * run at once.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import type { db as DatabaseHandle } from "@synap/database";
import { readLatestReadings } from "../snapshots.js";
import { DAILY_DUE_AFTER_HOURS, runHealthTick } from "../tick.js";
import { fakeMetric, snapshotDb } from "./fakes.js";

const NOW = new Date("2026-12-04T12:00:00.000Z");
const H = 3_600_000;
const later = (ms: number) => new Date(NOW.getTime() + ms);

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

const rows = async () =>
  (
    await client.query<{ metric_key: string; at: Date }>(
      `SELECT metric_key, at FROM health_snapshots ORDER BY at, metric_key`
    )
  ).rows.map((r) => `${r.metric_key}@${r.at.toISOString()}`);

describe("runHealthTick", () => {
  it("a live metric is read every tick; a daily one only once its reading is 23 h old", async () => {
    const live = fakeMetric({ key: "work.live", cadence: "live" });
    const daily = fakeMetric({ key: "work.daily", cadence: "daily" });
    const metrics = [live, daily];

    expect(await runHealthTick({ now: NOW, metrics, database })).toEqual({
      evaluated: 2,
      written: 2,
      failed: 0,
      pruned: 0,
    });
    const t2 = later(15 * 60_000);
    expect(
      (await runHealthTick({ now: t2, metrics, database })).evaluated
    ).toBe(1);
    const justBefore = later(DAILY_DUE_AFTER_HOURS * H - 60_000);
    await runHealthTick({ now: justBefore, metrics, database });
    const due = later(DAILY_DUE_AFTER_HOURS * H);
    await runHealthTick({ now: due, metrics, database });

    expect(live.reads).toEqual([NOW, t2, justBefore, due]);
    expect(daily.reads).toEqual([NOW, due]);
    expect(await rows()).toEqual([
      `work.daily@${NOW.toISOString()}`,
      `work.live@${NOW.toISOString()}`,
      `work.live@${t2.toISOString()}`,
      `work.live@${justBefore.toISOString()}`,
      `work.daily@${due.toISOString()}`,
      `work.live@${due.toISOString()}`,
    ]);
  });

  it("a daily metric whose reading FAILED is read again at the next tick", async () => {
    let fail = true;
    const daily = fakeMetric({
      key: "work.daily-flaky",
      cadence: "daily",
      value: async () => {
        if (fail) throw new Error("connection reset");
        return { value: 3, mark: "ok", reason: "Three." };
      },
    });
    expect(
      await runHealthTick({ now: NOW, metrics: [daily], database })
    ).toMatchObject({ evaluated: 1, failed: 1 });
    fail = false;
    const next = later(15 * 60_000);
    expect(
      await runHealthTick({ now: next, metrics: [daily], database })
    ).toMatchObject({ evaluated: 1, failed: 0 });
    // Good now: not due again before 23 h.
    expect(
      (
        await runHealthTick({
          now: later(30 * 60_000),
          metrics: [daily],
          database,
        })
      ).evaluated
    ).toBe(0);
    expect(daily.reads).toEqual([NOW, next]);
  });

  it("a read that never answers is stored as timed out, and the tick finishes", async () => {
    const hung = fakeMetric({
      key: "reactions.hung",
      value: () => new Promise(() => {}),
    });
    const ok = fakeMetric({ key: "reactions.fine" });
    const r = await runHealthTick({
      now: NOW,
      metrics: [hung, ok],
      database,
      readTimeoutMs: 50,
    });
    expect(r).toMatchObject({ evaluated: 2, written: 2, failed: 1 });
    const latest = await readLatestReadings(
      ["reactions.hung", "reactions.fine"],
      NOW,
      database
    );
    expect(latest.get("reactions.hung")).toMatchObject({
      value: null,
      mark: "attention",
      error: "timed out after 0.05 s",
    });
    expect(latest.get("reactions.fine")).toMatchObject({ value: 1 });
  });

  it("prepare runs before the read; a failed prepare still reads", async () => {
    const order: string[] = [];
    const prepared = fakeMetric({
      key: "work.prepared",
      prepare: async () => {
        order.push("prepare");
      },
      value: async () => {
        order.push("read");
        return { value: 2, mark: "ok", reason: "Two." };
      },
    });
    const badPrepare = fakeMetric({
      key: "work.bad-prepare",
      prepare: async () => {
        throw new Error("stamp failed");
      },
    });
    const r = await runHealthTick({
      now: NOW,
      metrics: [prepared, badPrepare],
      database,
    });
    expect(order).toEqual(["prepare", "read"]);
    expect(badPrepare.reads).toEqual([NOW]);
    expect(r).toMatchObject({ evaluated: 2, written: 2, failed: 0 });
  });

  it("a metric whose read throws is stored as failed; the others are still stored", async () => {
    const ok = fakeMetric({ key: "reactions.ok" });
    const broken = fakeMetric({
      key: "reactions.broken",
      value: async () => {
        throw new Error("column does not exist");
      },
    });
    const r = await runHealthTick({
      now: NOW,
      metrics: [broken, ok],
      database,
    });
    expect(r).toEqual({ evaluated: 2, written: 2, failed: 1, pruned: 0 });
    const latest = await readLatestReadings(
      ["reactions.ok", "reactions.broken"],
      NOW,
      database
    );
    expect(latest.get("reactions.ok")).toMatchObject({ value: 1, mark: "ok" });
    expect(latest.get("reactions.broken")).toMatchObject({
      value: null,
      mark: "attention",
      error: "column does not exist",
    });
  });

  it("runs at most 4 reads at once", async () => {
    let running = 0;
    let peak = 0;
    const slow = (i: number) =>
      fakeMetric({
        key: `work.slow-${i}`,
        value: async () => {
          running++;
          peak = Math.max(peak, running);
          await new Promise((r) => setTimeout(r, 10));
          running--;
          return { value: i, mark: "neutral", reason: "Shown." };
        },
      });
    const r = await runHealthTick({
      now: NOW,
      metrics: Array.from({ length: 9 }, (_, i) => slow(i)),
      database,
    });
    expect(r.written).toBe(9);
    expect(peak).toBe(4);
  });
});
