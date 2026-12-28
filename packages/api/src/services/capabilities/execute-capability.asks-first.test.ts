/**
 * Chain test, door 2: the run an automation hands `executeCapability`
 * (`automationRun.asksFirst`, set by the executor from a stamped automation,
 * `automationAsksFirst`) reaches the capability gate as `asksFirstWrites`
 * (founder, 27 Dec 2026, session dacc0961). Dropping the flag anywhere between
 * the run and the gate turns this red; the gate's own rule is pinned in
 * `capability-gate/src/asks-first-owner-bypass.test.ts`.
 *
 * The skill read and the gate are stubbed; the gate refuses so nothing runs.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const WS = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const SKILL = {
  id: "skill-a",
  name: "gh_merge",
  approved: true,
  userId: "owner-1",
  kind: "instruction",
  providerSpec: null,
};

const gateInputs: Array<Record<string, unknown>> = [];

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    db: {
      select: () => ({
        from: () => ({
          where: () => ({
            orderBy: () => ({ limit: async () => [SKILL] }),
          }),
        }),
      }),
    },
  };
});

vi.mock("./gate-capability-execution.js", () => ({
  gateCapabilityExecution: async (input: Record<string, unknown>) => {
    gateInputs.push(input);
    return { decision: "deny", reason: "stop here", reasonCode: "TEST_STOP" };
  },
}));

vi.mock("../../utils/ai-feedback-events.js", () => ({
  emitAiDecision: async () => undefined,
}));

const { executeCapability } = await import("./execute-capability.js");

const run = (automationRun: Record<string, unknown> | null) =>
  executeCapability({
    verbId: "gh_merge",
    parameters: {},
    workspaceId: WS,
    userId: "owner-1",
    agentUserId: null,
    automationRun: automationRun as never,
  });

describe("executeCapability — a stamped automation's run reaches the gate", () => {
  beforeEach(() => {
    gateInputs.length = 0;
  });

  it("hands the gate asksFirstWrites for a stamped run", async () => {
    await run({ sessionId: "s-1", agentUserId: null, asksFirst: true });
    expect(gateInputs).toHaveLength(1);
    expect(gateInputs[0]).toMatchObject({ asksFirstWrites: true });
  });

  it("control: an unstamped run, and a run with no automation, do not", async () => {
    await run({ sessionId: "s-1", agentUserId: null });
    await run(null);
    expect(gateInputs).toHaveLength(2);
    for (const input of gateInputs) {
      expect(input.asksFirstWrites).toBe(false);
    }
  });
});
