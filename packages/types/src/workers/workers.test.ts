import { describe, expect, it } from "vitest";
import { AUTOMATION_SKIP_REASONS } from "../automations/rule-run-policy.js";
import { humanizeToken, resolveStatusLabel } from "../vocabulary/index.js";
import {
  playbookScheduleOf,
  WORKER_SKIP_REASONS,
  WORKER_TARGET_REASONS,
  WORKER_TARGET_RESULTS,
  WORKER_TARGET_ROLE,
  effectiveWorkerSize,
  readWorkerTargetMetadata,
  skippedByOnly,
  skippedByUnless,
} from "./index.js";

describe("skippedByUnless (an activator's unless)", () => {
  const unless = { property: "post-copy-of", present: true as const };
  it("leaves out a thing that carries the property", () => {
    expect(skippedByUnless(unless, { "post-copy-of": "post-0" })).toBe(true);
    expect(skippedByUnless(unless, { "post-copy-of": ["a"] })).toBe(true);
    expect(skippedByUnless(unless, { "post-copy-of": 0 })).toBe(true);
  });
  it("keeps a thing whose value is absent or empty, and every thing when there is no unless", () => {
    expect(skippedByUnless(unless, {})).toBe(false);
    expect(skippedByUnless(unless, { "post-copy-of": null })).toBe(false);
    expect(skippedByUnless(unless, { "post-copy-of": " " })).toBe(false);
    expect(skippedByUnless(unless, { "post-copy-of": [] })).toBe(false);
    expect(skippedByUnless(unless, null)).toBe(false);
    expect(skippedByUnless(undefined, { "post-copy-of": "post-0" })).toBe(
      false
    );
  });
});

describe("skippedByOnly (an activator's only)", () => {
  const only = { property: "post-format", in: ["Short Video", "Long Video"] };
  it("keeps a thing whose value is listed, trimmed and in any case, or a list holding one", () => {
    expect(skippedByOnly(only, { "post-format": "Short Video" })).toBe(false);
    expect(skippedByOnly(only, { "post-format": " long video " })).toBe(false);
    expect(
      skippedByOnly(only, { "post-format": ["Carousel", "Short Video"] })
    ).toBe(false);
  });
  it("leaves out a thing whose value is not listed, empty, absent or not text", () => {
    expect(skippedByOnly(only, { "post-format": "Carousel" })).toBe(true);
    expect(skippedByOnly(only, { "post-format": "" })).toBe(true);
    expect(skippedByOnly(only, { "post-format": [] })).toBe(true);
    expect(skippedByOnly(only, { "post-format": 3 })).toBe(true);
    expect(skippedByOnly(only, {})).toBe(true);
    expect(skippedByOnly(only, null)).toBe(true);
  });
  it("keeps every thing when the activator declares no only", () => {
    expect(skippedByOnly(undefined, { "post-format": "Carousel" })).toBe(false);
    expect(skippedByOnly(undefined, null)).toBe(false);
  });
});

describe("worker skip reasons", () => {
  it("every worker skip reason is an automation skip reason (one run-row vocabulary)", () => {
    const automation = new Set<string>(Object.values(AUTOMATION_SKIP_REASONS));
    const worker = Object.values(WORKER_SKIP_REASONS);
    expect(worker.length).toBe(9);
    for (const r of worker) expect(automation.has(r)).toBe(true);
  });

  it("reads as words, never a raw token", () => {
    expect(humanizeToken(WORKER_SKIP_REASONS.subjectNotUsable)).toBe(
      "Subject not usable"
    );
    expect(humanizeToken(WORKER_SKIP_REASONS.approvalsBacklog)).toBe(
      "Approvals backlog"
    );
    expect(humanizeToken(WORKER_SKIP_REASONS.alreadyFinished)).toBe(
      "Already finished"
    );
    expect(humanizeToken(WORKER_TARGET_REASONS.movedByPerson)).toBe(
      "Moved by person"
    );
  });
});

describe("worker target results", () => {
  it("every result has a status word in the one vocabulary", () => {
    expect(WORKER_TARGET_RESULTS.map(resolveStatusLabel)).toEqual([
      "Done",
      "Failed",
      "Skipped",
      "Created",
    ]);
  });

  it("reads only worker-target edges", () => {
    expect(readWorkerTargetMetadata({ role: "input", via: "x" })).toBeNull();
    expect(readWorkerTargetMetadata(null)).toBeNull();
    expect(readWorkerTargetMetadata({ role: WORKER_TARGET_ROLE })).toEqual({
      role: "worker_target",
    });
  });

  it("an unknown result reads as still being worked, not a leaked token", () => {
    expect(
      readWorkerTargetMetadata({ role: WORKER_TARGET_ROLE, result: "exploded" })
    ).toEqual({ role: "worker_target" });
    expect(
      readWorkerTargetMetadata({
        role: WORKER_TARGET_ROLE,
        result: "skipped",
        reason: "moved_by_person",
        at: "2026-10-12T00:00:00.000Z",
        transitionEventId: "t1",
      })
    ).toEqual({
      role: "worker_target",
      result: "skipped",
      reason: "moved_by_person",
      at: "2026-10-12T00:00:00.000Z",
      transitionEventId: "t1",
    });
  });
});

describe("effectiveWorkerSize", () => {
  it("count is always per_moment; a schedule defaults to it; default per_thing", () => {
    expect(effectiveWorkerSize({ on: "schedule", size: "per_thing" })).toBe(
      "per_thing"
    );
    expect(effectiveWorkerSize({ on: "schedule" })).toBe("per_moment");
    expect(effectiveWorkerSize({ on: "count", size: "per_thing" })).toBe(
      "per_moment"
    );
    expect(effectiveWorkerSize({ on: "enters_status" })).toBe("per_thing");
    expect(effectiveWorkerSize({ on: "schedule", size: "per_moment" })).toBe(
      "per_moment"
    );
  });
});

describe("playbookScheduleOf", () => {
  const clock = (cron: string, timezone?: string) => ({
    on: "schedule" as const,
    cron,
    ...(timezone ? { timezone } : {}),
  });

  it("reads the enabled schedule worker, a running one first", () => {
    expect(
      playbookScheduleOf({
        workers: [
          {
            activator: clock("0 8 * * *"),
            state: "paused",
            automationId: null,
          },
          {
            activator: clock("0 9 * * 1", "Europe/Paris"),
            state: "running",
            automationId: "a-1",
          },
        ],
      })
    ).toEqual({ cron: "0 9 * * 1", timezone: "Europe/Paris", on: true });
  });

  it("a paused worker is a schedule that does not fire", () => {
    expect(
      playbookScheduleOf({
        workers: [
          {
            activator: clock("0 8 * * *"),
            state: "paused",
            automationId: null,
          },
        ],
        retired: { cron: "0 7 * * *", enabled: true },
      })
    ).toEqual({ cron: "0 8 * * *", timezone: null, on: false });
  });

  it("a running worker whose automation does not fire is off", () => {
    expect(
      playbookScheduleOf({
        workers: [
          {
            activator: clock("0 8 * * *"),
            state: "running",
            automationId: null,
          },
        ],
      })
    ).toEqual({ cron: "0 8 * * *", timezone: null, on: false });
  });

  it("an event worker is no schedule; a retired one still firing is", () => {
    const workers = [
      {
        activator: { on: "enters_status" as const },
        state: "running" as const,
        automationId: "a-2",
      },
    ];
    expect(playbookScheduleOf({ workers })).toBeNull();
    expect(
      playbookScheduleOf({
        workers,
        retired: { cron: "*/5 * * * *", enabled: false },
      })
    ).toEqual({ cron: "*/5 * * * *", timezone: "UTC", on: false });
  });
});
