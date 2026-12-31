/**
 * A `playbook_run` step of an automation that ASKS FIRST (founder, 27 Dec
 * 2026, session dacc0961) starts a session that asks first too: the step hands
 * the run spine `forceProposeWrites`, which stamps the session
 * `metadata.governance.forceProposeWrites` like a stamped playbook's
 * (`deriveRunForceProposeWrites`, pinned in api `run-playbook.test.ts`).
 * Drives the real step; asserted on what reaches the registered runner.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { databaseMock } from "@synap/database/testing";

const runnerCalls: Array<Record<string, unknown>> = [];

// The owner's pin on the playbook is not this suite's subject
// (`automations.playbook-pin.pglite.test.ts` runs the real one).
vi.mock("@synap/database", (importOriginal) =>
  databaseMock(importOriginal, { playbookPinHolds: async () => true })
);

vi.mock("../capability-dispatch.js", () => ({
  getPlaybookRunner: () => async (input: Record<string, unknown>) => {
    runnerCalls.push(input);
    return {
      run: { id: "r-1", status: "running" },
      session: { id: "s-1", channelId: null },
    };
  },
  getSessionScheduler: () => null,
}));
vi.mock("../../utils/automation-governance.js", () => ({
  guardProducerEffect: async () => ({ proceed: true }),
  PolicyBlockedError: class extends Error {},
}));

const { executePlaybookRun } = await import("./playbook-run.js");

const step = (automationContext: Record<string, unknown>) =>
  executePlaybookRun(
    { playbookId: "pb-1" },
    { trigger: { payload: {}, subject: null }, steps: {} } as never,
    "ws-1",
    "owner-1",
    automationContext as never
  );

beforeEach(() => {
  runnerCalls.length = 0;
});

describe("executePlaybookRun — the parent automation asks first", () => {
  it("asks the spine for a session whose writes all propose", async () => {
    await step({
      automationId: "auto-1",
      automationRunId: "run-1",
      asksFirstWrites: true,
    });
    expect(runnerCalls).toHaveLength(1);
    expect(runnerCalls[0]!.forceProposeWrites).toBe(true);
  });

  it("control: an unstamped automation's run is unchanged (no flag)", async () => {
    await step({ automationId: "auto-1", automationRunId: "run-1" });
    expect(runnerCalls).toHaveLength(1);
    expect("forceProposeWrites" in runnerCalls[0]!).toBe(false);
  });
});
