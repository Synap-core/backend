/**
 * The settle door's table: how every automation run status counts on its
 * rule's counters (`runCounterClass`, automation-breaker.ts). The behaviour of
 * each end path through the real handlers is proved in
 * `automation-run-counters-settle.pglite.test.ts`; this pins the table, over
 * the DERIVED status list, so a status cannot be added without a class (the
 * switch's `never` floor stops the build; this stops a silent reclass).
 */
import { describe, it, expect, vi } from "vitest";

const h = vi.hoisted(() => ({ touched: 0 }));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  // Any read or write on the db counts: a `none` verdict must touch nothing.
  const db = new Proxy(
    {},
    {
      get() {
        h.touched += 1;
        throw new Error("the settle door touched the database");
      },
    }
  );
  return { ...actual, db };
});

import { AUTOMATION_RUN_STATUSES } from "@synap-core/types/units";
import {
  runCounterClass,
  settleAutomationRunCounters,
} from "../automation-breaker.js";

const EXPECTED: Record<string, string> = {
  completed: "success",
  failed: "failure",
  // A deliberate guard (governance, a workflow guard, the owner left): it
  // ended and nothing broke. Never a failure (rule 3640f738).
  blocked_by_policy: "ran",
  skipped: "none",
  // Not an end: the run settles later, by the executor or the reaper.
  waiting_on_you: "none",
  cancelled: "none",
  running: "none",
};

describe("runCounterClass: the one table", () => {
  it("classifies every stored run status (derived list), as the table says", () => {
    expect(AUTOMATION_RUN_STATUSES.length).toBeGreaterThanOrEqual(7);
    for (const status of AUTOMATION_RUN_STATUSES) {
      expect([status, runCounterClass(status)]).toEqual([
        status,
        EXPECTED[status],
      ]);
    }
  });
});

describe("settleAutomationRunCounters", () => {
  it("a verdict that counts nothing touches no counter", async () => {
    for (const status of ["skipped", "waiting_on_you", "running"] as const) {
      await settleAutomationRunCounters({
        automationId: "a",
        status,
        reason: null,
      });
    }
    expect(h.touched).toBe(0);
  });

  it("CONTROL: a failure does reach the database (the probe can see a touch)", async () => {
    // Non-throwing door: the probe's throw is caught and logged.
    await settleAutomationRunCounters({
      automationId: "a",
      status: "failed",
      reason: "boom",
    });
    expect(h.touched).toBeGreaterThan(0);
  });
});
