/**
 * What the pod forecasts (`pod.forecasts`, frame contract 14), driven from a
 * real evaluation (`evaluateResources` over a host record and a disk history)
 * through `podForecasts`, the real `podHealth.forecasts` procedure and the
 * frame read table (`runFrameReadOp`), with only the pod-admin check and the
 * health read's file and settings inputs stood in.
 *
 * Rows, each ruling out a wrong outcome:
 *  - a disk growing 2 GB a day with 40 GB free: `daysLeft` 20, warning, the
 *    history the fit read, value and limit in used bytes (rules out "the cell
 *    fits a second trend" and "the frame gets the path or the raw state");
 *  - the same disk with one day of history: no days, `gap: "history"` (rules
 *    out "too little history reads as fine");
 *  - a shrinking disk: `gap: "not-growing"`;
 *  - a disk the host did not send: `unavailable`, `gap: "unread"`, no value
 *    (rules out "a missing reading is 0 used");
 *  - a viewer who is not a pod admin: FORBIDDEN, nothing read (rules out "any
 *    member reads the pod's machine");
 *  - a failed health read: the error, never an empty forecast.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { TRPCError } from "@trpc/server";

const h = vi.hoisted(() => ({
  admin: true,
  read: null as null | (() => Promise<unknown>),
}));

vi.mock("../../middleware/read-only-guard.js", async () => {
  const { t } = await import("../../init-trpc.js");
  return { readOnlyGuardMiddleware: t.middleware(({ next }) => next()) };
});
vi.mock("../../middleware/audit-log.js", async () => {
  const { t } = await import("../../init-trpc.js");
  return { auditLogMiddleware: t.middleware(({ next }) => next()) };
});
vi.mock("../../utils/workspace-role.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  isPodAdmin: vi.fn(async () => h.admin),
}));
vi.mock("../pod-health/index.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  readPodHealth: vi.fn(async () => {
    if (!h.read) throw new Error("no read stood in");
    return h.read();
  }),
}));

import {
  emptyAlertState,
  evaluateResources,
  type DiskHistoryPoint,
  type PodOwnReadings,
} from "../pod-health/evaluate.js";
import { parseHostResources } from "../pod-health/host-readings.js";
import { DEFAULT_RESOURCE_ALERT_THRESHOLDS } from "../pod-health/thresholds.js";
import { runFrameReadOp } from "./frame-read-ops.js";
import type { Context } from "../../types/context.js";

const GB = 1024 ** 3;
const HOUR = 3_600_000;
const T0 = Date.parse("2026-12-01T00:00:00.000Z");
const iso = (ms: number) => new Date(T0 + ms).toISOString();

const POD: PodOwnReadings = {
  postgresConnections: { used: 20, max: 200 },
  databaseSizeBytes: 2 * GB,
  eventLoopP99Ms: 4,
  backup: null,
  search: null,
};

function history(days: number, perDay: number, start: number) {
  const points: DiskHistoryPoint[] = [];
  for (let hr = 0; hr <= days * 24; hr += 6)
    points.push({ at: iso(hr * HOUR), usedBytes: start + (perDay * hr) / 24 });
  return points;
}

/** The evaluation of one host sample `days` after T0, over `points`. */
function evaluation(
  days: number,
  disk: { usedBytes: number; availBytes: number } | null,
  points: DiskHistoryPoint[]
) {
  const at = days * 24 * HOUR;
  const resources = parseHostResources({
    version: 1,
    sampledAt: iso(at),
    hostKind: "lxc",
    memory: { totalBytes: 16 * GB, availableBytes: 8 * GB, usedPct: 50 },
    swap: null,
    pressure: {},
    load: null,
    disks: disk
      ? [
          {
            label: "data",
            path: "/opt/synap/deploy",
            totalBytes: disk.usedBytes + disk.availBytes,
            usedPct:
              (disk.usedBytes / (disk.usedBytes + disk.availBytes)) * 100,
            ...disk,
          },
        ]
      : [],
    docker: null,
  });
  if (!resources) throw new Error("fixture is not a resources record");
  return evaluateResources({
    now: new Date(T0 + at + 30_000),
    host: { read: "ok", resources },
    pod: POD,
    thresholds: DEFAULT_RESOURCE_ALERT_THRESHOLDS,
    previous: {
      ...emptyAlertState(),
      diskHistory: { data: points },
      // A disk that was alerting stays listed when the host stops sending it.
      metrics: disk
        ? {}
        : {
            "disk:data": {
              level: "warning",
              since: iso(0),
              overWarn: 3,
              overCritical: 0,
              notified: "warning",
              value: 80,
            },
          },
    },
  });
}

const CTX = {
  authenticated: true,
  userId: "owner-1",
} as unknown as Context;

async function read() {
  return (await runFrameReadOp(CTX, "pod.forecasts", {}, null)) as {
    hostState: string;
    minHistoryDays: number;
    forecasts: Array<Record<string, unknown>>;
  };
}

beforeEach(() => {
  h.admin = true;
  h.read = null;
});

describe("pod.forecasts", () => {
  it("answers each disk's value, limit, growth, days left and the history fitted", async () => {
    const points = history(10, 2 * GB, 100 * GB);
    const used = points[points.length - 1].usedBytes;
    h.read = async () => ({
      evaluation: evaluation(
        10,
        { usedBytes: used, availBytes: 40 * GB },
        points
      ),
    });
    const answer = await read();
    expect(answer.hostState).toBe("fresh");
    expect(answer.minHistoryDays).toBe(3);
    expect(answer.forecasts).toHaveLength(1);
    const [f] = answer.forecasts;
    expect(f).toMatchObject({
      subject: "disk:data",
      kind: "disk",
      label: "data",
      unit: "bytes",
      value: used,
      free: 40 * GB,
      limit: used + 40 * GB,
      growthPerDay: 2 * GB,
      daysLeft: 20,
      gap: null,
    });
    expect(f.level).not.toBe("unavailable");
    expect((f.history as unknown[]).length).toBe(points.length);
    expect((f.history as Array<{ value: number }>)[0].value).toBe(100 * GB);
    expect(JSON.stringify(answer)).not.toContain("/opt/synap");
  });

  // Catches (live, 8 Dec 2026): a one-off cleanup fitted as the trend
  // ("not filling, 13.3 GB less a day"). It reaches the frame as an event and
  // the days left are the growth's.
  it("a one-off drop: an event, and the days left of the growth around it", async () => {
    const points = history(10, 2 * GB, 100 * GB).map((p, i) =>
      i >= 20 ? { ...p, usedBytes: p.usedBytes - 22 * GB } : p
    );
    const used = points[points.length - 1].usedBytes;
    h.read = async () => ({
      evaluation: evaluation(
        10,
        { usedBytes: used, availBytes: 40 * GB },
        points
      ),
    });
    const [f] = (await read()).forecasts;
    expect(f).toMatchObject({ growthPerDay: 2 * GB, daysLeft: 20, gap: null });
    expect(f.events).toEqual([
      { at: points[20].at, change: -22 * GB + 0.5 * GB },
    ]);
  });

  it("a day of history: no days left, the gap says why", async () => {
    const points = history(1, 2 * GB, 100 * GB);
    h.read = async () => ({
      evaluation: evaluation(
        1,
        {
          usedBytes: points[points.length - 1].usedBytes,
          availBytes: 400 * GB,
        },
        points
      ),
    });
    const [f] = (await read()).forecasts;
    expect(f.daysLeft).toBeNull();
    expect(f.gap).toBe("history");
  });

  it("a shrinking disk: no days left, not growing", async () => {
    const points = history(10, -1 * GB, 200 * GB);
    h.read = async () => ({
      evaluation: evaluation(
        10,
        {
          usedBytes: points[points.length - 1].usedBytes,
          availBytes: 400 * GB,
        },
        points
      ),
    });
    const [f] = (await read()).forecasts;
    expect(f.daysLeft).toBeNull();
    expect(f.gap).toBe("not-growing");
  });

  it("a disk the host did not send: unavailable, unread, no value", async () => {
    h.read = async () => ({
      evaluation: evaluation(10, null, history(10, 2 * GB, 100 * GB)),
    });
    const [f] = (await read()).forecasts;
    expect(f).toMatchObject({
      subject: "disk:data",
      level: "unavailable",
      value: null,
      limit: null,
      gap: "unread",
    });
  });

  it("a viewer who is not a pod admin: FORBIDDEN, nothing read", async () => {
    h.admin = false;
    let asked = false;
    h.read = async () => {
      asked = true;
      return { evaluation: evaluation(10, null, []) };
    };
    await expect(read()).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(asked).toBe(false);
  });

  it("a failed health read is the error, never an empty forecast", async () => {
    h.read = async () => {
      throw new TRPCError({
        code: "INTERNAL_SERVER_ERROR",
        message: "settings unreadable",
      });
    };
    await expect(read()).rejects.toThrow(/settings unreadable/);
  });
});
