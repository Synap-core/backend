/**
 * A scheduled pg-boss queue that keeps failing becomes an alert and a card,
 * read from the run ledger (0532), on EVIDENCE only (the TimescaleDB job
 * rule, backend#1976).
 *
 * Rows that rule out a wrong rule: a queue that has not run yet, one that
 * stopped running (no failure in its window), one that failed inside its 3
 * periods, one that never succeeded but failed fewer than 3 times (each a
 * card on no evidence); an unreadable ledger (an unknown read as a recovery).
 */
import { describe, expect, it } from "vitest";
import {
  emptyAlertState,
  evaluateResources,
  JOB_FAILING_PERIODS,
  planNotifications,
  scheduledQueueFailing,
  type PodOwnReadings,
  type ResourceAlertState,
  type ScheduledQueueReading,
} from "../evaluate.js";
import { describeResourceAlert } from "../notify.js";
import {
  cronPeriodMs,
  scheduledQueuesFromRows,
} from "../scheduled-queue-rows.js";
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

/** An hourly job failing since 5 h ago, its last failure 10 min ago. */
const SYNC: ScheduledQueueReading = {
  queue: "mail-feed-cron",
  periodMs: HOUR,
  lastSuccessAt: at(-5).toISOString(),
  lastFailureAt: at(-1 / 6).toISOString(),
  consecutiveFailures: 5,
  lastError: "connect ECONNREFUSED 10.0.0.3:993",
};
const KEY = "job:queue:mail-feed-cron";

describe("the evidence rule", () => {
  it("failed in its window, no success in 3 periods: failing", () => {
    expect(scheduledQueueFailing(SYNC, at(0))).toBe(true);
  });

  it("not on evidence: no failure, a success inside 3 periods, a stop (no failure in the window), a never-succeeded queue under 3 runs", () => {
    const cases: ScheduledQueueReading[] = [
      { ...SYNC, consecutiveFailures: 0 },
      {
        ...SYNC,
        lastSuccessAt: at(-(JOB_FAILING_PERIODS - 0.5)).toISOString(),
      },
      { ...SYNC, lastFailureAt: at(-(JOB_FAILING_PERIODS + 1)).toISOString() },
      { ...SYNC, lastSuccessAt: null, consecutiveFailures: 2 },
      { ...SYNC, periodMs: null },
    ];
    for (const q of cases) expect(scheduledQueueFailing(q, at(0))).toBe(false);
    expect(
      scheduledQueueFailing(
        { ...SYNC, lastSuccessAt: null, consecutiveFailures: 3 },
        at(0)
      )
    ).toBe(true);
  });
});

describe("the alert and its card", () => {
  it("a failing queue: a warning, the bell's job words, one card naming it with its error", () => {
    const ev = evalAt({ scheduledQueues: [SYNC] });
    expect(ev.state.metrics[KEY]!.level).toBe("warning");
    expect(ev.level).toBe("warning");
    expect(planNotifications(ev.state).raise).toEqual([
      expect.objectContaining({ metric: KEY, level: "warning" }),
    ]);
    expect(describeResourceAlert(KEY, "warning")).toBe(
      "A background job on your pod keeps failing"
    );
    const [n] = noticeConditionsOf(ev, at(0)).filter((c) => c.metric === KEY);
    expect(n!.card!.label).toBe(
      "Get the scheduled job mail-feed-cron running again"
    );
    expect(n!.card!.why).toMatch(
      /^mail-feed-cron has failed 5 runs in a row and has not succeeded since 15 Dec .*Last error: connect ECONNREFUSED/
    );
    expect(n!.card!.steps.join(" ")).toMatch(/synap logs/);
  });

  it("a queue that has not run (no ledger row): no alert, no state", () => {
    const ev = evalAt({ scheduledQueues: [] });
    expect(
      Object.keys(ev.state.metrics).some((k) => k.startsWith("job:queue:"))
    ).toBe(false);
    expect(ev.level).toBe("ok");
  });

  it("an unreadable ledger keeps the alert; the queue succeeding again clears it, then it is forgotten", () => {
    const failing = evalAt({ scheduledQueues: [SYNC] });
    const told = planNotifications(failing.state).state;
    const unread = evalAt({ scheduledQueues: null }, told, 1);
    expect(unread.state.metrics[KEY]!.level).toBe("warning");
    // Succeeded since: the ledger lists only queues failing since a success.
    const back = evalAt({ scheduledQueues: [] }, unread.state, 2);
    expect(back.state.metrics[KEY]!.level).toBe("ok");
    const plan = planNotifications(back.state);
    expect(plan.clear).toEqual([KEY]);
    const gone = evalAt({ scheduledQueues: [] }, plan.state, 3);
    expect(gone.state.metrics[KEY]).toBeUndefined();
  });
});

describe("the ledger read's rows", () => {
  it("a cron's period is the gap between its next two runs", () => {
    expect(cronPeriodMs("*/2 * * * *", "UTC", at(0))).toBe(2 * 60_000);
    expect(cronPeriodMs("0 4 * * *", "UTC", at(0))).toBe(24 * HOUR);
    expect(cronPeriodMs("10 4 * * 1", "UTC", at(0))).toBe(7 * 24 * HOUR);
    expect(cronPeriodMs("not a cron", "UTC", at(0))).toBeNull();
  });

  it("turns the driver's rows (bigints as strings) into readings", () => {
    expect(
      scheduledQueuesFromRows(
        [
          {
            queue: "mail-feed-cron",
            cron: "0 */2 * * *",
            timezone: "UTC",
            last_success_ms: String(T0 - 5 * HOUR),
            last_failure_ms: String(T0),
            consecutive_failures: 4,
            last_error: "boom",
          },
          { queue: null, cron: "* * * * *" },
        ],
        at(0)
      )
    ).toEqual([
      {
        queue: "mail-feed-cron",
        periodMs: 2 * HOUR,
        lastSuccessAt: at(-5).toISOString(),
        lastFailureAt: at(0).toISOString(),
        consecutiveFailures: 4,
        lastError: "boom",
      },
    ]);
  });
});
