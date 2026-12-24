/**
 * Disk headroom (finding 6af16beb: the pod host at 83% with ~2 months left
 * and nothing saying WHEN it fills): a fixed free-space floor, and a days-left
 * forecast from a small growth history kept in the alert's durable state.
 * One more label of the same filesystem clears instead of hanging for ever
 * (live 5 Dec 2026: `disk:docker` "warning" with no value since 11 Nov).
 * Pure: no DB, no file.
 */
import { describe, expect, it } from "vitest";
import {
  appendDiskHistory,
  diskForecast,
  diskSteps,
  emptyAlertState,
  evaluateResources,
  parseAlertState,
  planNotifications,
  type DiskHistoryPoint,
  type PodOwnReadings,
  type ResourceAlertState,
} from "../evaluate.js";
import { parseHostResources } from "../host-readings.js";
import { DEFAULT_RESOURCE_ALERT_THRESHOLDS } from "../thresholds.js";

const GB = 1024 ** 3;
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const T0 = Date.parse("2026-12-01T00:00:00.000Z");
const iso = (ms: number) => new Date(T0 + ms).toISOString();

const POD: PodOwnReadings = {
  postgresConnections: { used: 20, max: 200 },
  databaseSizeBytes: 2 * GB,
  eventLoopP99Ms: 4,
  backup: null,
  search: null,
};

interface Disk {
  label?: string;
  path?: string;
  totalBytes?: number;
  usedBytes: number;
  availBytes: number;
  usedPct: number;
}

function hostAt(ms: number, disks: Disk[]) {
  const raw = {
    version: 1,
    sampledAt: iso(ms),
    hostKind: "lxc",
    memory: { totalBytes: 16 * GB, availableBytes: 8 * GB, usedPct: 50 },
    swap: null,
    pressure: {},
    load: null,
    disks: disks.map((d) => ({
      label: d.label ?? "data",
      path: d.path ?? "/opt/synap/deploy",
      totalBytes: d.totalBytes ?? 1000 * GB,
      ...d,
    })),
    docker: null,
  };
  const resources = parseHostResources(raw);
  if (!resources) throw new Error("fixture is not a resources record");
  return { read: "ok" as const, resources };
}

function evalAt(ms: number, disks: Disk[], previous: ResourceAlertState) {
  return evaluateResources({
    now: new Date(T0 + ms + 30_000),
    host: hostAt(ms, disks),
    pod: POD,
    thresholds: DEFAULT_RESOURCE_ALERT_THRESHOLDS,
    previous,
  });
}

/** A history growing `perDay` bytes a day for `days` days, a point every 6 h. */
function history(days: number, perDay: number, start = 500 * GB) {
  const points: DiskHistoryPoint[] = [];
  for (let h = 0; h <= days * 24; h += 6)
    points.push({ at: iso(h * HOUR), usedBytes: start + (perDay * h) / 24 });
  return points;
}

/** Three new host samples, 2 min apart, after `fromMs` (the 3-sample hold). */
function threeSamples(fromMs: number, disk: Disk, start: ResourceAlertState) {
  let state = start;
  let ev = evalAt(fromMs, [disk], state);
  for (const k of [1, 2]) {
    state = ev.state;
    ev = evalAt(fromMs + k * 120_000, [disk], state);
  }
  return ev;
}

const withHistory = (points: DiskHistoryPoint[]): ResourceAlertState => ({
  ...emptyAlertState(),
  diskHistory: { data: points },
});

describe("the free-space floor", () => {
  // Catches: a large disk at a calm percentage with 8 GB left saying nothing.
  it("under 10 GB free warns whatever the percentage (and 5 GB stays critical)", () => {
    const ev = threeSamples(
      0,
      { usedBytes: 992 * GB, availBytes: 8 * GB, usedPct: 40 },
      emptyAlertState()
    );
    expect(ev.state.metrics["disk:data"].level).toBe("warning");
    const crit = threeSamples(
      0,
      { usedBytes: 996 * GB, availBytes: 4 * GB, usedPct: 40 },
      emptyAlertState()
    );
    expect(crit.state.metrics["disk:data"].level).toBe("critical");
  });

  it("clears only 1 GB above the floor", () => {
    const warned = threeSamples(
      0,
      { usedBytes: 991 * GB, availBytes: 9 * GB, usedPct: 40 },
      emptyAlertState()
    ).state;
    const held = evalAt(
      10 * 60_000,
      [{ usedBytes: 989.5 * GB, availBytes: 10.5 * GB, usedPct: 40 }],
      warned
    );
    expect(held.state.metrics["disk:data"].level).toBe("warning");
    const cleared = evalAt(
      12 * 60_000,
      [{ usedBytes: 988 * GB, availBytes: 12 * GB, usedPct: 40 }],
      held.state
    );
    expect(cleared.state.metrics["disk:data"].level).toBe("ok");
  });
});

describe("the growth history", () => {
  it("keeps one point per 6 h and drops what is older than 14 days", () => {
    let h: DiskHistoryPoint[] = [];
    h = appendDiskHistory(h, iso(0), 1);
    h = appendDiskHistory(h, iso(2 * HOUR), 2); // under 6 h: not kept
    h = appendDiskHistory(h, iso(6 * HOUR), 3);
    expect(h).toEqual([
      { at: iso(0), usedBytes: 1 },
      { at: iso(6 * HOUR), usedBytes: 3 },
    ]);
    h = appendDiskHistory(h, iso(14 * DAY + 3 * HOUR), 4);
    expect(h.map((p) => p.usedBytes)).toEqual([3, 4]);
  });

  it("a missing used figure adds nothing but still ages the history", () => {
    const h = appendDiskHistory(history(1, GB), iso(16 * DAY), null);
    expect(h).toEqual([]);
  });

  it("is built by the evaluator from host samples and survives the state's round trip", () => {
    let state = emptyAlertState();
    for (let h = 0; h <= 96; h += 2) {
      state = evalAt(
        h * HOUR,
        [
          {
            usedBytes: 500 * GB + h * GB,
            availBytes: 500 * GB - h * GB,
            usedPct: 50,
          },
        ],
        state
      ).state;
    }
    expect(state.diskHistory.data).toHaveLength(17); // 0, 6, … 96 h
    expect(parseAlertState(JSON.parse(JSON.stringify(state)))).toEqual(state);
    // A blob written before the history existed reads as no history.
    const { diskHistory: _gone, ...old } = state;
    expect(parseAlertState(old).diskHistory).toEqual({});
  });
});

describe("the days-left forecast", () => {
  it("is free space over the fitted growth", () => {
    const f = diskForecast(history(10, 2 * GB), 40 * GB);
    expect(f?.daysLeft).toBeCloseTo(20, 5);
    expect(f?.growthBytesPerDay).toBeCloseTo(2 * GB, -4);
    expect(f?.historyDays).toBe(10);
  });

  // Catches: a deploy's one-off spike read as a trend on day one.
  it("says nothing before the history spans 3 days, nor for a shrinking disk", () => {
    expect(diskForecast(history(2, 2 * GB), 40 * GB)).toBeNull();
    expect(diskForecast(history(10, 2 * GB), null)).toBeNull();
    const shrinking = diskForecast(history(10, -GB), 40 * GB);
    expect(shrinking?.daysLeft).toBeNull();
    expect(shrinking?.growthBytesPerDay).toBeCloseTo(-GB, -4);
  });

  // Catches (live, pod a6efaaf1, 8 Dec 2026): the 5 Dec cleanup (archive and
  // backups moved to the HDD volume) fitted as a trend read "Not filling,
  // 13.3 GB less a day" for two weeks. A one-off step is an event; the
  // growth around it is the trend, and the days left do not stretch.
  it("a one-off drop is a step, never the slope: the days left stay what the growth says", () => {
    const steady = history(14, 0.5 * GB);
    const dropAt = 5 * 4; // day 5, at 6 h a point
    const dropped = steady.map((p, i) =>
      i >= dropAt ? { ...p, usedBytes: p.usedBytes - 22 * GB } : p
    );
    const plain = diskForecast(steady, 40 * GB);
    const f = diskForecast(dropped, 40 * GB);
    expect(plain?.daysLeft).toBeCloseTo(80, 5);
    expect(f?.growthBytesPerDay).toBeCloseTo(0.5 * GB, -4);
    expect(f?.daysLeft).toBeCloseTo(plain?.daysLeft ?? NaN, 5);
    expect(diskSteps(dropped).steps).toEqual([
      { at: dropped[dropAt].at, bytes: -22 * GB + 0.125 * GB },
    ]);
    // And a one-off rise (a restore) does not shorten them either.
    const risen = steady.map((p, i) =>
      i >= dropAt ? { ...p, usedBytes: p.usedBytes + 22 * GB } : p
    );
    expect(diskForecast(risen, 40 * GB)?.daysLeft).toBeCloseTo(80, 5);
    // Ordinary growth, even fast, is never cut into steps.
    expect(diskSteps(history(10, 6 * GB)).steps).toEqual([]);
  });

  // Catches: the founder's case — a calm percentage, weeks left, no word.
  it("full within 30 days warns at a calm percentage; within 7 is critical", () => {
    const start = withHistory(history(10, 2 * GB));
    const now = 10 * DAY + HOUR;
    const warn = threeSamples(
      now,
      { usedBytes: 959 * GB, availBytes: 41 * GB, usedPct: 60 },
      start
    );
    expect(warn.state.metrics["disk:data"].level).toBe("warning");
    expect(warn.readings.find((r) => r.key === "disk:data")).toMatchObject({
      mark: "warning",
      detail: {
        availBytes: 41 * GB,
        daysLeft: 20,
        growthBytesPerDay: expect.closeTo(2 * GB, -4),
        historyDays: 10,
      },
    });
    const crit = threeSamples(
      now,
      { usedBytes: 988 * GB, availBytes: 12 * GB, usedPct: 60 },
      start
    );
    expect(crit.state.metrics["disk:data"].level).toBe("critical");
  });

  it("two months left stays ok, and still shows its days left", () => {
    const ev = threeSamples(
      10 * DAY + HOUR,
      { usedBytes: 879 * GB, availBytes: 121 * GB, usedPct: 60 },
      withHistory(history(10, 2 * GB))
    );
    expect(ev.state.metrics["disk:data"].level).toBe("ok");
    expect(
      ev.readings.find((r) => r.key === "disk:data")?.detail.daysLeft
    ).toBe(60);
  });
});

describe("one filesystem under two labels", () => {
  // Catches: the live pod's `disk:docker` warning, open since 11 Nov with no
  // value, because the host's second label of one disk was dropped as a
  // duplicate and a dropped disk keeps its level for ever.
  it("an old alert under the merged label clears once, then is gone", () => {
    const same = { usedBytes: 600 * GB, availBytes: 400 * GB, usedPct: 60 };
    const start: ResourceAlertState = {
      ...emptyAlertState(),
      metrics: {
        "disk:docker": {
          level: "warning",
          since: iso(-20 * DAY),
          overWarn: 0,
          overCritical: 0,
          notified: "critical",
          value: null,
        },
      },
    };
    const disks = [
      { label: "data", path: "/opt/synap/deploy", ...same },
      { label: "docker", path: "/var/lib/docker", ...same },
    ];
    const ev = evalAt(0, disks, start);
    expect(ev.state.metrics["disk:docker"].level).toBe("ok");
    expect(ev.readings.some((r) => r.key === "disk:docker")).toBe(false);
    const plan = planNotifications(ev.state);
    expect(plan.clear).toEqual(["disk:docker"]);
    const next = evalAt(2 * 60_000, disks, plan.state);
    expect(next.state.metrics["disk:docker"]).toBeUndefined();
  });
});
