/**
 * How an automation is doing, from its latest runs (`runs-model.ts`): what the
 * Overview's right column leads with, and which failures it lists.
 */
import { describe, expect, it } from "vitest";
import {
  childBudgetStopMessage,
  childFailureMessage,
} from "@synap-core/types/automations";
import {
  ENGINE_FAILS_OFTEN_MIN,
  ENGINE_FAILS_OFTEN_SHARE,
} from "@synap-core/types/cell-bridge";
import {
  FAILURES_SHOWN,
  failureReason,
  runsSummary,
  type RunRow,
} from "./runs-model";

const NOW = new Date("2026-12-18T12:00:00Z");
const at = (hoursAgo: number) => new Date(NOW.getTime() - hoursAgo * 3_600_000);
const run = (
  id: string,
  status: string,
  hoursAgo: number,
  errorMessage?: string
): RunRow => ({
  id,
  status,
  startedAt: at(hoursAgo),
  errorMessage: errorMessage ?? null,
});
const ACTIVE = {
  status: "active",
  errorMessage: null,
  runCount: 10,
  failureCount: 0,
};

describe("runsSummary", () => {
  it("never ran: says so, lists nothing", () => {
    const s = runsSummary(ACTIVE, [], NOW);
    expect(s.focus).toEqual({ kind: "never_ran" });
    expect(s.shown).toBe(0);
    expect(s.failures).toEqual([]);
  });

  it("the newest settled run failed: leads with it and its reason, a running one above it does not hide it", () => {
    const runs = [
      run("r-running", "running", 0.1),
      run("r-failed", "failed", 1, "Webhook answered 500\nstack…"),
      run("r-ok", "completed", 2),
    ];
    const s = runsSummary(ACTIVE, runs, NOW);
    expect(s.focus).toMatchObject({
      kind: "latest_failed",
      reason: { kind: "own", text: "Webhook answered 500" },
    });
    expect(s.focus.kind === "latest_failed" && s.focus.run.id).toBe("r-failed");
    expect(s.latest?.id).toBe("r-running");
    expect([s.shown, s.wentThrough, s.failed]).toEqual([3, 1, 1]);
  });

  it("an older failure does not make the latest read as failed; it is still listed", () => {
    const s = runsSummary(
      ACTIVE,
      [run("a", "completed", 1), run("b", "failed", 3, "Boom")],
      NOW
    );
    expect(s.focus).toEqual({ kind: "clear" });
    expect(s.failures.map((r) => r.id)).toEqual(["b"]);
  });

  it("a skipped run went through; a cancelled one is neither a success nor a failure to fix", () => {
    const s = runsSummary(
      ACTIVE,
      [
        run("a", "skipped", 1),
        run("b", "cancelled", 2),
        run("c", "completed", 3),
      ],
      NOW
    );
    expect([s.wentThrough, s.failed]).toEqual([2, 0]);
    expect(s.focus).toEqual({ kind: "clear" });
  });

  it("turned off by the pod: leads with its own error, whatever the runs say", () => {
    const s = runsSummary(
      { ...ACTIVE, status: "error", errorMessage: "Failed 5 times in a row" },
      [run("a", "completed", 1)],
      NOW
    );
    expect(s.focus).toEqual({
      kind: "stopped",
      reason: { kind: "own", text: "Failed 5 times in a row" },
    });
  });

  it("lists at most the latest failures, newest first, whatever order they come in", () => {
    const runs = [5, 1, 4, 2, 3].map((h) => run(`f${h}`, "failed", h, `E${h}`));
    const s = runsSummary(ACTIVE, runs, NOW);
    // f1 is the lead (named once above); the list holds the next ones.
    expect(s.focus.kind === "latest_failed" && s.focus.run.id).toBe("f1");
    expect(s.failures.map((r) => r.id)).toEqual(
      ["f2", "f3", "f4"].slice(0, FAILURES_SHOWN)
    );
  });

  it("6 failed of the latest 15, the newest went through: fails often, never Running well (cd806df5, 19 Dec 2026)", () => {
    // The newest run first, then 14 older ones; six of them failed.
    const failedAt = new Set([2, 4, 6, 8, 10, 12]);
    const runs = Array.from({ length: 15 }, (_, i) =>
      failedAt.has(i)
        ? run(
            `r${i}`,
            "failed",
            24 * i + 1,
            "1 of 1 playbook run this run started failed."
          )
        : run(`r${i}`, "completed", 24 * i + 1)
    );
    const s = runsSummary(ACTIVE, runs, NOW);
    expect([s.shown, s.wentThrough, s.failed]).toEqual([15, 9, 6]);
    expect(s.focus).toEqual({ kind: "fails_often", failed: 6, shown: 15 });
  });

  it("fails often follows the Engine map's rule: too few failures, or too small a share, is not it; a paused rule never is", () => {
    const withFailures = (failed: number, total: number) =>
      Array.from({ length: total }, (_, i) =>
        i >= total - failed
          ? run(`f${i}`, "failed", i + 1, "Boom")
          : run(`ok${i}`, "completed", i + 1)
      );
    // One failure fewer than the rule's floor, even at a high share.
    expect(
      runsSummary(ACTIVE, withFailures(ENGINE_FAILS_OFTEN_MIN - 1, 4), NOW)
        .focus.kind
    ).toBe("clear");
    // Enough failures, but under the rule's share.
    const total =
      Math.ceil(ENGINE_FAILS_OFTEN_MIN / ENGINE_FAILS_OFTEN_SHARE) + 5;
    expect(
      runsSummary(ACTIVE, withFailures(ENGINE_FAILS_OFTEN_MIN, total), NOW)
        .focus.kind
    ).toBe("clear");
    // At the floor and the share: fails often.
    expect(
      runsSummary(ACTIVE, withFailures(ENGINE_FAILS_OFTEN_MIN, 6), NOW).focus
        .kind
    ).toBe("fails_often");
    expect(
      runsSummary(
        { ...ACTIVE, status: "paused" },
        withFailures(ENGINE_FAILS_OFTEN_MIN, 6),
        NOW
      ).focus.kind
    ).toBe("not_running");
  });

  it("a rule that runs hourly and has been quiet for two days is silent; a paused one never is", () => {
    const hourly = Array.from({ length: 6 }, (_, i) =>
      run(`h${i}`, "completed", 48 + i)
    );
    expect(runsSummary(ACTIVE, hourly, NOW).focus.kind).toBe("silent");
    expect(
      runsSummary({ ...ACTIVE, status: "paused" }, hourly, NOW).focus.kind
    ).toBe("not_running");
  });

  it("a paused, draft or archived automation never reads as running well, with runs or without", () => {
    const ok = [run("a", "completed", 1)];
    for (const status of ["paused", "draft", "archived"]) {
      expect(runsSummary({ ...ACTIVE, status }, ok, NOW).focus).toEqual({
        kind: "not_running",
        status,
      });
      expect(runsSummary({ ...ACTIVE, status }, [], NOW).focus).toEqual({
        kind: "not_running",
        status,
      });
    }
  });

  it("a run waiting on you or blocked by policy is not settled: the failure before it stays the lead", () => {
    for (const waiting of ["waiting_on_you", "blocked_by_policy"]) {
      const s = runsSummary(
        ACTIVE,
        [
          run("w", waiting, 0.5),
          run("f", "failed", 2, "Webhook answered 500"),
          run("ok", "completed", 3),
        ],
        NOW
      );
      expect(s.focus.kind).toBe("latest_failed");
      expect(s.focus.kind === "latest_failed" && s.focus.run.id).toBe("f");
    }
  });

  it("a waiting run on its own is not a settled failure or success", () => {
    const s = runsSummary(
      ACTIVE,
      [run("w", "waiting_on_you", 1), run("ok", "completed", 2)],
      NOW
    );
    expect(s.focus).toEqual({ kind: "clear" });
    expect([s.wentThrough, s.failed]).toEqual([1, 0]);
  });

  it("the run the lead names is not repeated in the failures beneath it", () => {
    const s = runsSummary(
      ACTIVE,
      [
        run("f1", "failed", 1, "Boom"),
        run("f2", "failed", 2, "Older"),
        run("ok", "completed", 3),
      ],
      NOW
    );
    expect(s.failures.map((r) => r.id)).toEqual(["f2"]);
    expect(s.failed).toBe(2);
  });
});

describe("failureReason", () => {
  it("one line, cut long; nothing when the run left none", () => {
    expect(failureReason({ errorMessage: "  \n" })).toBeNull();
    expect(failureReason({ errorMessage: null })).toBeNull();
    const long = failureReason({ errorMessage: "x".repeat(300) });
    expect(long?.kind === "own" && long.text).toHaveLength(200);
  });

  it("a message that is a machine key reads as words, never as the key", () => {
    expect(failureReason({ errorMessage: "run.step_failed" })).toEqual({
      kind: "own",
      text: "Step failed",
    });
    expect(failureReason({ errorMessage: "Webhook answered 500" })).toEqual({
      kind: "own",
      text: "Webhook answered 500",
    });
  });

  it("a process the run started failed: leads with that process's own error, never the count", () => {
    // Written by the parent settle's own rule, read back here.
    expect(
      failureReason({
        errorMessage: childFailureMessage(
          1,
          1,
          `No source answered for Bordeaux tonight\n${"x".repeat(300)}`
        ),
      })
    ).toEqual({
      kind: "child",
      budget: false,
      failed: 1,
      total: 1,
      // The cause in full, never cut: the page wraps it.
      cause: `No source answered for Bordeaux tonight ${"x".repeat(300)}`,
    });
    // It left no error: said as such, not as "1 of 1 … failed."
    expect(
      failureReason({ errorMessage: childFailureMessage(1, 1, null) })
    ).toEqual({
      kind: "child",
      budget: false,
      failed: 1,
      total: 1,
      cause: null,
    });
    expect(
      failureReason({ errorMessage: childBudgetStopMessage(1, 1, "12 turns") })
    ).toMatchObject({ kind: "child", budget: true, cause: "12 turns" });
  });
});
