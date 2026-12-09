/**
 * Seam test: a FRAMED VIEW's capability run (frame contract 23, a command
 * bar's `run_capability`). The door hands `executeCapability` the view's
 * identity (`viewContext`); its trust is resolved here from the pod's own rows
 * (`resolveViewTrust`) and reaches the capability gate as `untrustedView`,
 * whose floor proposes (`@synap/capability-gate`, untrusted-view-floor.test).
 *
 * Rows, each ruling out a wrong outcome:
 *  - an untrusted view: the gate is told `untrustedView: true`, and the trust
 *    was resolved for THAT view, for the caller, in the run's space (rules out
 *    "the view's run is gated as the person's own");
 *  - a trusted view: `untrustedView: false`;
 *  - no view: the trust is never read, `untrustedView: false` (rules out "a
 *    person's own run now proposes").
 *
 * The DB read and the gate are stubbed, as in `execute-capability.session.test.ts`.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";

const WS = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const h = vi.hoisted(() => ({
  gateInputs: [] as Array<Record<string, unknown>>,
  trusted: false,
  trustCalls: [] as unknown[][],
}));

const SKILL_ROW = {
  id: "skill-1",
  name: "summarize",
  approved: true,
  userId: "user-1",
  kind: "code",
  providerSpec: null,
};

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    db: {
      select: () => ({
        from: () => ({
          where: () => ({
            orderBy: () => ({ limit: async () => [SKILL_ROW] }),
          }),
        }),
      }),
    },
  };
});

vi.mock("./gate-capability-execution.js", () => ({
  gateCapabilityExecution: async (input: Record<string, unknown>) => {
    h.gateInputs.push(input);
    return { decision: "deny", reason: "stopped here" };
  },
  CAPABILITY_RUN_PROPOSAL: {
    targetType: "capability",
    proposalType: "capability.run",
  },
}));

vi.mock("../view-trust-service.js", () => ({
  resolveViewTrust: async (...args: unknown[]) => {
    h.trustCalls.push(args);
    return { kind: "view", trusted: h.trusted };
  },
}));

const { executeCapability } = await import("./execute-capability.js");

const BASE = {
  verbId: "summarize",
  parameters: {},
  workspaceId: WS,
  userId: "user-1",
};
const VIEW = { typeKey: "cell:acme:bar" };

describe("executeCapability: a framed view's run is gated as that view", () => {
  beforeEach(() => {
    h.gateInputs.length = 0;
    h.trustCalls.length = 0;
    h.trusted = false;
  });

  it("an untrusted view: the gate is told so", async () => {
    await executeCapability({ ...BASE, viewContext: VIEW });
    expect(h.trustCalls).toEqual([[VIEW, "user-1", WS]]);
    expect(h.gateInputs[0]).toMatchObject({ untrustedView: true });
  });

  it("a trusted view: not untrusted", async () => {
    h.trusted = true;
    await executeCapability({ ...BASE, viewContext: VIEW });
    expect(h.gateInputs[0]).toMatchObject({ untrustedView: false });
  });

  it("no view: the trust is never read", async () => {
    await executeCapability(BASE);
    expect(h.trustCalls).toEqual([]);
    expect(h.gateInputs[0]).toMatchObject({ untrustedView: false });
  });
});
