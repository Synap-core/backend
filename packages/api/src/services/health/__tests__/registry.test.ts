/**
 * The registry's two pure doors (plan 8e355eba W1): `readMetric` turns a
 * read that throws into a reading that SAYS so (value null, mark attention,
 * error), never 0 or ok; `sectionMark` is the worst JUDGED mark (neutral
 * never counts) and an empty section is attention, never ok.
 */
import { describe, expect, it } from "vitest";
import { readMetric, sectionMark, sectionTrend } from "../metrics/registry.js";
import type { MetricReading } from "../metrics/types.js";
import { fakeMetric } from "./fakes.js";

const NOW = new Date("2026-12-04T12:00:00.000Z");

const reading = (
  over: Partial<MetricReading> & Pick<MetricReading, "mark">
): MetricReading => ({
  key: "work.x",
  section: "work",
  label: "X",
  unit: "count",
  windowDays: 7,
  at: NOW.toISOString(),
  value: 1,
  reason: `It is ${over.mark}.`,
  ...over,
});

describe("readMetric", () => {
  it("a read that returns is the reading, stamped with its definition and time", async () => {
    const def = fakeMetric({
      key: "work.done",
      value: {
        value: 0.5,
        numerator: 1,
        denominator: 2,
        mark: "attention",
        reason: "Half.",
      },
    });
    expect(await readMetric(def, { now: NOW })).toEqual({
      key: "work.done",
      section: "work",
      label: "Metric work.done",
      unit: "count",
      windowDays: 7,
      at: NOW.toISOString(),
      value: 0.5,
      numerator: 1,
      denominator: 2,
      mark: "attention",
      reason: "Half.",
    });
    expect(def.reads).toEqual([NOW]);
  });

  it("a read that throws is a reading that says so: value null, attention, the error", async () => {
    const def = fakeMetric({
      key: "work.broken",
      value: async () => {
        throw new Error("relation does not exist");
      },
    });
    const r = await readMetric(def, { now: NOW });
    expect(r.value).toBeNull();
    expect(r.mark).toBe("attention");
    expect(r.error).toBe("relation does not exist");
    expect(r.reason).toBe("Metric work.broken could not be read.");
  });
});

describe("readMetric with a timeout", () => {
  it("a read that never answers is a reading that says it timed out", async () => {
    const def = fakeMetric({
      key: "work.hung",
      value: () => new Promise(() => {}),
    });
    const r = await readMetric(def, { now: NOW }, { timeoutMs: 20 });
    expect(r).toMatchObject({
      value: null,
      mark: "attention",
      error: "timed out after 0.02 s",
    });
  });
  it("a read that answers in time is unchanged", async () => {
    const def = fakeMetric({ key: "work.quick" });
    expect(
      await readMetric(def, { now: NOW }, { timeoutMs: 1_000 })
    ).toMatchObject({ value: 1, mark: "ok" });
  });
});

describe("sectionMark", () => {
  it("is the worst judged mark, and its reason names the readings that set it", () => {
    expect(
      sectionMark([
        reading({ mark: "ok" }),
        reading({ mark: "degraded", reason: "Too many stuck." }),
        reading({ mark: "attention" }),
      ])
    ).toEqual({ status: "degraded", reason: "Too many stuck." });
  });

  it("neutral never counts", () => {
    expect(
      sectionMark([reading({ mark: "neutral" }), reading({ mark: "ok" })])
        .status
    ).toBe("ok");
    expect(sectionMark([reading({ mark: "neutral" })]).status).toBe("ok");
  });

  it("no reading at all is attention, never ok", () => {
    expect(sectionMark([])).toEqual({
      status: "attention",
      reason: "Nothing is measured here yet.",
    });
  });

  // R7 (pod health W3): an unmeasured metric is `neutral` (work/stuck.ts), so
  // a section where nothing has a value read "All good" before this rule.
  it("readings that all have no value are attention, never ok", () => {
    expect(
      sectionMark([
        reading({ mark: "neutral", value: null }),
        reading({ mark: "neutral", value: null }),
      ])
    ).toEqual({
      status: "attention",
      reason: "Nothing is measured here yet.",
    });
  });

  it("with nothing measured, a failed read keeps its own reason; one value is enough to judge", () => {
    expect(
      sectionMark([
        reading({ mark: "neutral", value: null }),
        reading({
          mark: "attention",
          value: null,
          reason: "X could not be read.",
        }),
      ])
    ).toEqual({ status: "attention", reason: "X could not be read." });
    expect(
      sectionMark([
        reading({ mark: "neutral", value: null }),
        reading({ mark: "neutral", value: 0 }),
      ]).status
    ).toBe("ok");
  });
});

describe("sectionTrend", () => {
  const point = (
    day: string,
    mark: MetricReading["mark"],
    value: number | null = 1
  ) => ({ day, value, mark });

  it("is the last N UTC days ending today, oldest first; a day with no reading is null", () => {
    const trend = sectionTrend([[point("2026-12-03", "ok")]], NOW, 3);
    expect(trend).toEqual([
      { day: "2026-12-02", mark: null },
      { day: "2026-12-03", mark: "ok" },
      { day: "2026-12-04", mark: null },
    ]);
    expect(sectionTrend([], NOW, 14)).toHaveLength(14);
  });

  it("judges each day by the section's own rule: the worst judged mark, and nothing measured is attention", () => {
    const trend = sectionTrend(
      [
        [
          point("2026-12-02", "ok"),
          point("2026-12-03", "degraded"),
          point("2026-12-04", "neutral", null),
        ],
        [
          point("2026-12-02", "neutral"),
          point("2026-12-03", "attention"),
          point("2026-12-04", "neutral", null),
        ],
      ],
      NOW,
      3
    );
    expect(trend.map((d) => d.mark)).toEqual(["ok", "degraded", "attention"]);
  });
});
