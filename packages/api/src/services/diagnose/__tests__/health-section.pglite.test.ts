/**
 * diagnose `type: "work"` / `"reactions"` (pod health W1, plan 8e355eba) on
 * PGlite (`health_snapshots` from migration 0476's SQL), fake metrics:
 *  - a pod admin gets the section from the STORED readings with their trend
 *    (`source: "stored"`), its mark and a one-line summary in words;
 *  - a metric with no stored reading is read live, NOT stored, and the
 *    report says `source: "live"`;
 *  - an empty section is "worth a look", never "all good";
 *  - anyone else gets the error, and no metric is read;
 *  - through `diagnoseRouter`: the two types are accepted and routed here,
 *    and a member is told the error.
 * A key the grant fences is refused per mode: `fenced-modes.pglite.test.ts`.
 */
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
    close: () => Promise<void>;
  },
  admins: new Set<string>(),
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { readFileSync } = await import("node:fs");
  const { fileURLToPath } = await import("node:url");
  const { dirname, resolve } = await import("node:path");
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const schema = await import("@synap/database/schema");
  const here = dirname(fileURLToPath(import.meta.url));
  const client = new PGlite();
  await client.exec(
    readFileSync(
      resolve(
        here,
        "../../../../../database/migrations/0476_health_snapshots.sql"
      ),
      "utf8"
    )
  );
  h.client = client as unknown as typeof h.client;
  const pg = drizzle(client, { schema });
  return { ...actual, db: pg, getDb: async () => pg };
});

vi.mock("../../../utils/workspace-role.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  isPodAdmin: async (userId: string) => h.admins.has(userId),
}));

import { db } from "@synap/database";
import { fakeMetric } from "../../health/__tests__/fakes.js";
import type {
  HealthSectionReport,
  MetricReading,
} from "../../health/metrics/types.js";
import { writeSnapshots } from "../../health/snapshots.js";
import {
  diagnoseHealthSection,
  HEALTH_FORBIDDEN_MESSAGE,
} from "../health-section.js";
import { diagnoseRouter } from "../index.js";
import type { ClassReport } from "../types.js";

const ADMIN = "user-admin";
const MEMBER = "user-member";
const NOW = new Date("2026-12-04T12:00:00.000Z");
const H = 3_600_000;
const MIN = 60_000;
const ago = (ms: number) => new Date(NOW.getTime() - ms).toISOString();

beforeAll(() => {
  h.admins.add(ADMIN);
});
afterAll(async () => {
  await h.client!.close();
});
beforeEach(async () => {
  await h.client!.exec(`DELETE FROM health_snapshots`);
});

const stored = (over: Partial<MetricReading>): MetricReading => ({
  key: "work.a",
  section: "work",
  label: "A",
  unit: "count",
  windowDays: 7,
  at: ago(10 * MIN),
  value: 1,
  exact: true,
  mark: "ok",
  reason: "Fine.",
  ...over,
});

const count = async () =>
  (
    await h.client!.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM health_snapshots`
    )
  ).rows[0]!.n;

const detailOf = (r: unknown) =>
  (r as ClassReport).detail as unknown as HealthSectionReport;

describe("diagnoseHealthSection", () => {
  it("a pod admin gets the stored readings with their trend, the mark and a summary in words", async () => {
    const a = fakeMetric({ key: "work.a" });
    const b = fakeMetric({ key: "work.b" });
    const otherSection = fakeMetric({ key: "reactions.c" });
    await writeSnapshots(
      [
        stored({ key: "work.a", at: ago(30 * H), value: 4, mark: "ok" }),
        stored({ key: "work.a", at: ago(10 * MIN), value: 5, mark: "ok" }),
        stored({
          key: "work.b",
          label: "B",
          at: ago(20 * MIN),
          value: 9,
          mark: "attention",
          reason: "Nine sessions have not moved in a week.",
        }),
      ],
      db
    );
    const r = await diagnoseHealthSection(ADMIN, "work", {
      metrics: [a, b, otherSection],
      now: NOW,
    });
    expect(r).toMatchObject({
      mode: "class",
      type: "work",
      summary: "Work: worth a look. Nine sessions have not moved in a week.",
    });
    const d = detailOf(r);
    expect(d).toMatchObject({
      section: "work",
      status: "attention",
      source: "stored",
      checkedAt: ago(10 * MIN),
    });
    expect(d.metrics.map((m) => [m.key, m.value])).toEqual([
      ["work.a", 5],
      ["work.b", 9],
    ]);
    expect(d.metrics[0]!.trend).toEqual([
      { day: "2026-12-03", value: 4, mark: "ok" },
      { day: "2026-12-04", value: 5, mark: "ok" },
    ]);
    // Stored: nothing was read, nothing written.
    expect([a.reads, b.reads, otherSection.reads]).toEqual([[], [], []]);
    expect(await count()).toBe(3);
  });

  it("a metric with no stored reading is read live, not stored, and the source says live", async () => {
    const a = fakeMetric({ key: "work.a" });
    const fresh = fakeMetric({
      key: "work.fresh",
      value: { value: 0, mark: "degraded", reason: "Nothing closed." },
    });
    await writeSnapshots([stored({ key: "work.a" })], db);
    const r = await diagnoseHealthSection(ADMIN, "work", {
      metrics: [a, fresh],
      now: NOW,
    });
    const d = detailOf(r);
    expect(d.source).toBe("live");
    expect(d.status).toBe("degraded");
    expect(d.checkedAt).toBe(NOW.toISOString());
    expect(d.metrics[1]).toMatchObject({
      key: "work.fresh",
      value: 0,
      trend: [],
    });
    expect(fresh.reads).toEqual([NOW]);
    expect((r as ClassReport).summary).toBe("Work: act now. Nothing closed.");
    expect(await count()).toBe(1);
  });

  it("a stale stored reading is read live (the tick stopped); a daily one is fresh for 26 h", async () => {
    const live = fakeMetric({
      key: "work.live",
      value: { value: 7, mark: "attention", reason: "Seven now." },
    });
    const daily = fakeMetric({ key: "work.daily", cadence: "daily" });
    await writeSnapshots(
      [
        stored({ key: "work.live", at: ago(3 * H), value: 1 }),
        stored({ key: "work.daily", at: ago(3 * H), value: 2 }),
      ],
      db
    );
    const r = await diagnoseHealthSection(ADMIN, "work", {
      metrics: [live, daily],
      now: NOW,
    });
    const d = detailOf(r);
    expect(d.source).toBe("live");
    expect(d.metrics.map((m) => [m.key, m.value, m.at])).toEqual([
      ["work.live", 7, NOW.toISOString()],
      ["work.daily", 2, ago(3 * H)],
    ]);
    expect([live.reads, daily.reads]).toEqual([[NOW], []]);
    // The trend still shows the stored day; the live read is not stored.
    expect(d.metrics[0]!.trend).toEqual([
      { day: "2026-12-04", value: 1, mark: "ok" },
    ]);
    expect(await count()).toBe(2);
  });

  it("an empty section is worth a look, never all good", async () => {
    const r = await diagnoseHealthSection(ADMIN, "reactions", {
      metrics: [],
      now: NOW,
    });
    expect((r as ClassReport).summary).toBe(
      "Reactions and automations: worth a look. Nothing is measured here yet."
    );
    expect(detailOf(r)).toMatchObject({
      status: "attention",
      checkedAt: null,
      metrics: [],
    });
  });

  it("anyone else gets the error, and no metric is read", async () => {
    const a = fakeMetric({ key: "work.a" });
    expect(
      await diagnoseHealthSection(MEMBER, "work", { metrics: [a], now: NOW })
    ).toEqual({ error: HEALTH_FORBIDDEN_MESSAGE });
    expect(a.reads).toEqual([]);
  });
});

describe("through diagnoseRouter", () => {
  it.each(["work", "reactions"] as const)(
    "type %s is accepted and answered as its section for an admin",
    async (type) => {
      const r = await diagnoseRouter({ userId: ADMIN, type });
      expect(r).toMatchObject({ mode: "class", type });
      expect(detailOf(r).section).toBe(type);
    }
  );
  it("a member is told it is pod-wide", async () => {
    expect(await diagnoseRouter({ userId: MEMBER, type: "work" })).toEqual({
      error: HEALTH_FORBIDDEN_MESSAGE,
    });
  });
});
