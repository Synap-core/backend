/**
 * Failures the pod already judged — the last backup, a TimescaleDB job, the
 * TimescaleDB extension — alert: they raise the pod's level and the bell, and
 * become a pod-care card (`pod-care/notices.ts`), instead of a log line
 * (findings e59b8323: compression failed for three weeks; b5cac3b8: a backup
 * failed and nothing said so).
 *
 * Rows that rule out a wrong rule: a pod with no backup configured (a
 * permanent critical card), a job that has not run yet or whose last run
 * succeeded (a card on no evidence), an unreadable read (an unknown read as
 * a recovery), and the card's words (the job named, the fix commands).
 */
import { describe, expect, it } from "vitest";
import {
  compareVersions,
  emptyAlertState,
  evaluateResources,
  JOB_FAILING_PERIODS,
  planNotifications,
  timescaleJobFailing,
  type PodOwnReadings,
  type ResourceAlertState,
  type TimescaleJobReading,
} from "../evaluate.js";
import { describeResourceAlert } from "../notify.js";
import { timescaleJobsFromRows } from "../timescale-rows.js";
import { DEFAULT_RESOURCE_ALERT_THRESHOLDS } from "../thresholds.js";
import { noticeConditionsOf } from "../../pod-care/notices.js";

const T0 = Date.parse("2026-12-15T10:00:00.000Z");
const HOUR = 3_600_000;
const at = (hours: number) => new Date(T0 + hours * HOUR);

const POD: PodOwnReadings = {
  postgresConnections: { used: 20, max: 200 },
  databaseSizeBytes: 1e9,
  eventLoopP99Ms: 4,
  backup: { status: "ok", lastSuccessAt: at(-2).toISOString() },
  search: { status: "ready" },
};

function evalAt(
  pod: Partial<PodOwnReadings>,
  previous: ResourceAlertState = emptyAlertState(),
  hours = 0
) {
  return evaluateResources({
    now: at(hours),
    host: { read: "absent" },
    pod: { ...POD, ...pod },
    thresholds: DEFAULT_RESOURCE_ALERT_THRESHOLDS,
    previous,
  });
}

const reading = (ev: ReturnType<typeof evalAt>, key: string) =>
  ev.readings.find((r) => r.key === key);

const COMPRESSION: TimescaleJobReading = {
  jobId: 1000,
  proc: "policy_compression",
  hypertable: "events",
  intervalMs: 12 * HOUR,
  lastSuccessAt: at(-21 * 24).toISOString(),
  lastRunFailed: true,
  totalRuns: 40,
  totalFailures: 30,
  lastError: 'cannot drop portal "" while it is being set up',
};

describe("the backup alerts", () => {
  it("failed: critical at once, the level, the bell, an alerting reading", () => {
    const ev = evalAt({
      backup: { status: "failed", lastSuccessAt: at(-30).toISOString() },
    });
    expect(ev.state.metrics.backup).toMatchObject({
      level: "critical",
      since: at(0).toISOString(),
    });
    expect(ev.level).toBe("critical");
    expect(reading(ev, "backup")).toMatchObject({
      mark: "critical",
      alerting: true,
      since: at(0).toISOString(),
    });
    const plan = planNotifications(ev.state);
    expect(plan.raise).toEqual([
      expect.objectContaining({ metric: "backup", level: "critical" }),
    ]);
    expect(describeResourceAlert("backup", "critical")).toBe(
      "Your pod’s backups are failing"
    );
  });

  it("suspect is critical, stale a warning", () => {
    expect(
      evalAt({ backup: { status: "suspect", lastSuccessAt: null } }).level
    ).toBe("critical");
    expect(
      evalAt({
        backup: { status: "stale", lastSuccessAt: at(-30).toISOString() },
      }).level
    ).toBe("warning");
  });

  it("never (no backup configured) is no alert and no card, tick after tick", () => {
    let state = emptyAlertState();
    for (let i = 0; i < 4; i++) {
      const ev = evalAt(
        { backup: { status: "never", lastSuccessAt: null } },
        state,
        i
      );
      expect(ev.level).toBe("ok");
      expect(planNotifications(ev.state).raise).toEqual([]);
      expect(
        noticeConditionsOf(ev, at(i)).filter((n) => n.level !== "ok")
      ).toEqual([]);
      state = ev.state;
    }
  });

  it("an unreadable status keeps the alert (an unknown is not a recovery); ok clears it", () => {
    const failed = evalAt({
      backup: { status: "failed", lastSuccessAt: null },
    });
    // The tick persists the plan's state (who was told).
    const unread = evalAt(
      { backup: null },
      planNotifications(failed.state).state,
      1
    );
    expect(unread.state.metrics.backup!.level).toBe("critical");
    expect(unread.state.metrics.backup!.since).toBe(at(0).toISOString());
    const back = evalAt({}, unread.state, 2);
    expect(back.state.metrics.backup!.level).toBe("ok");
    expect(planNotifications(back.state).clear).toEqual(["backup"]);
  });
});

describe("a TimescaleDB job alerts on evidence only", () => {
  it("failed, no success in 3 periods: a warning naming the job, with its error", () => {
    const ev = evalAt({ timescaleJobs: [COMPRESSION] });
    expect(ev.state.metrics["job:timescaledb:1000"]!.level).toBe("warning");
    expect(ev.level).toBe("warning");
    expect(reading(ev, "job:timescaledb:1000")).toMatchObject({
      kind: "scheduledJob",
      mark: "warning",
      alerting: true,
      detail: { proc: "policy_compression", hypertable: "events" },
    });
    const [n] = noticeConditionsOf(ev, at(0)).filter(
      (c) => c.metric === "job:timescaledb:1000"
    );
    expect(n!.card!.label).toBe("Get TimescaleDB job 1000 running again");
    expect(n!.card!.why).toMatch(
      /^Compression of events has not succeeded since 24 Nov .*Last error: cannot drop portal/
    );
  });

  it("not yet run, last run ok, or failed inside its 3 periods: no alert and no state", () => {
    const notYet: TimescaleJobReading = {
      ...COMPRESSION,
      lastSuccessAt: null,
      lastRunFailed: false,
      totalRuns: 0,
      totalFailures: 0,
      lastError: null,
    };
    const lastOk = { ...COMPRESSION, lastRunFailed: false };
    const recent = {
      ...COMPRESSION,
      lastSuccessAt: at(-(JOB_FAILING_PERIODS * 12 - 1)).toISOString(),
    };
    for (const job of [notYet, lastOk, recent]) {
      expect(timescaleJobFailing(job, at(0))).toBe(false);
      const ev = evalAt({ timescaleJobs: [job] });
      expect(ev.state.metrics["job:timescaledb:1000"]).toBeUndefined();
      expect(ev.level).toBe("ok");
    }
  });

  it("never succeeded: an alert only after 3 runs, the last one failed", () => {
    const never = { ...COMPRESSION, lastSuccessAt: null };
    expect(timescaleJobFailing({ ...never, totalRuns: 2 }, at(0))).toBe(false);
    expect(timescaleJobFailing({ ...never, totalRuns: 3 }, at(0))).toBe(true);
  });

  it("an unreadable read keeps the alert; a success clears it; a job gone is cleared then forgotten", () => {
    const failing = evalAt({ timescaleJobs: [COMPRESSION] });
    const told = planNotifications(failing.state).state;
    const unread = evalAt({ timescaleJobs: null }, told, 1);
    expect(unread.state.metrics["job:timescaledb:1000"]!.level).toBe("warning");
    const ok = evalAt(
      {
        timescaleJobs: [
          {
            ...COMPRESSION,
            lastRunFailed: false,
            lastSuccessAt: at(1.5).toISOString(),
          },
        ],
      },
      unread.state,
      2
    );
    expect(ok.state.metrics["job:timescaledb:1000"]!.level).toBe("ok");
    expect(planNotifications(ok.state).clear).toEqual(["job:timescaledb:1000"]);

    const gone1 = evalAt({ timescaleJobs: [] }, told, 1);
    expect(gone1.state.metrics["job:timescaledb:1000"]!.level).toBe("ok");
    const gone2 = evalAt(
      { timescaleJobs: [] },
      planNotifications(gone1.state).state,
      2
    );
    expect(gone2.state.metrics["job:timescaledb:1000"]).toBeUndefined();
  });
});

describe("the TimescaleDB extension behind its image", () => {
  const behind = { installed: "2.28.3", available: "2.28.5" };

  it("is a warning with one card that gives the fix commands", () => {
    const ev = evalAt({ timescaleExtension: behind });
    expect(ev.state.metrics["extension:timescaledb"]!.level).toBe("warning");
    const [n] = noticeConditionsOf(ev, at(0)).filter(
      (c) => c.metric === "extension:timescaledb"
    );
    expect(n!.card!.why).toMatch(
      /runs TimescaleDB 2\.28\.3; .* ships 2\.28\.5/
    );
    expect(n!.card!.steps.join("\n")).toMatch(
      /synap config set SYNAP_UPDATE_TSDB_EXTENSION=update[\s\S]*synap update --force/
    );
  });

  it("a failing job's card says to update the extension first, while it lags", () => {
    const ev = evalAt({
      timescaleExtension: behind,
      timescaleJobs: [COMPRESSION],
    });
    const [job] = noticeConditionsOf(ev, at(0)).filter(
      (c) => c.metric === "job:timescaledb:1000"
    );
    expect(job!.card!.steps[0]).toMatch(/update the TimescaleDB extension/);
  });

  it("up to date, or no TimescaleDB at all: no alert, no state; unreadable keeps the alert", () => {
    for (const ext of [
      { installed: "2.28.5", available: "2.28.5" },
      { installed: null, available: null },
    ]) {
      const ev = evalAt({ timescaleExtension: ext });
      expect(ev.state.metrics["extension:timescaledb"]).toBeUndefined();
      expect(ev.level).toBe("ok");
    }
    const lag = evalAt({ timescaleExtension: behind });
    const unread = evalAt({ timescaleExtension: null }, lag.state, 1);
    expect(unread.state.metrics["extension:timescaledb"]!.level).toBe(
      "warning"
    );
    const fixed = evalAt(
      { timescaleExtension: { installed: "2.28.5", available: "2.28.5" } },
      unread.state,
      2
    );
    expect(fixed.state.metrics["extension:timescaledb"]!.level).toBe("ok");
  });

  it("compares versions by number, not text", () => {
    expect(compareVersions("2.9.0", "2.28.5")).toBe(-1);
    expect(compareVersions("2.28.5", "2.28.5")).toBe(0);
    expect(compareVersions("2.28.10", "2.28.5")).toBe(1);
  });
});

describe("the jobs read's rows", () => {
  it("turns the driver's rows (bigints as strings) into readings; a row without an id or interval is dropped", () => {
    expect(
      timescaleJobsFromRows([
        {
          job_id: "1001",
          proc: "policy_compression",
          hypertable: "events",
          interval_ms: "43200000",
          last_success_ms: String(T0),
          last_run_status: "Failed",
          total_runs: "4",
          total_failures: "2",
        },
        { job_id: null, proc: "x", interval_ms: "1" },
      ])
    ).toEqual([
      {
        jobId: 1001,
        proc: "policy_compression",
        hypertable: "events",
        intervalMs: 43_200_000,
        lastSuccessAt: new Date(T0).toISOString(),
        lastRunFailed: true,
        totalRuns: 4,
        totalFailures: 2,
        lastError: null,
      },
    ]);
  });
});
