/**
 * Door 2 of an automation that asks first (founder, 27 Dec 2026, session
 * dacc0961): the run an automation hands `executeCapability`.
 *
 * 1. The run's `asksFirstWrites` (set by the executor from a stamped
 *    automation, `automationAsksFirst`) reaches the capability gate, with or
 *    without a run session (`automationRun` is null for a session-less run).
 * 2. When the gate PROPOSES for such a run, the door FILES the proposal even
 *    though the automation executor suppresses proposals. Before this, the
 *    suppression turned the propose into a `deny` ("approve the skill"), so an
 *    asked-first write never reached its owner and never ran.
 *
 * The skill read and the package gate are stubbed (the API door in front of
 * it, which reads the session rule, runs) (the gate's own rule is pinned in
 * `capability-gate/src/asks-first-owner-bypass.test.ts`); the proposal write
 * is captured at `createPendingProposal`, the row that gets inserted.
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
/** The session row the ONE session read sees (`readSessionGovernanceContext`). */
const sessionRows = vi.hoisted(() => ({
  current: undefined as undefined | { metadata: Record<string, unknown> },
}));
const proposals: Array<Record<string, any>> = [];
let gateDecision: Record<string, unknown> = {
  decision: "deny",
  reason: "stop here",
  reasonCode: "TEST_STOP",
};

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    db: {
      query: {
        focusSessions: {
          findFirst: async () => sessionRows.current,
        },
      },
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

// This verb declares no tool: the fake `db` above serves the skill lookup only.
vi.mock("./file-parameters.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  requiredToolIdsOf: async () => [],
}));
// The PACKAGE gate is stubbed; the API door in front of it
// (`gate-capability-execution.ts`, where the session rule is read) runs.
vi.mock("@synap/capability-gate", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  gateCapabilityExecution: async (input: Record<string, unknown>) => {
    gateInputs.push(input);
    return gateDecision;
  },
}));

vi.mock("../../utils/ai-feedback-events.js", () => ({
  emitAiDecision: async () => undefined,
}));

// PARTIAL — only the proposal insert is captured; its siblings run for real.
vi.mock("../../utils/permission-check.js", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    createPendingProposal: async (input: Record<string, unknown>) => {
      proposals.push(input);
      return { id: `prop-${proposals.length}` };
    },
  };
});

const { executeCapability } = await import("./execute-capability.js");

const run = (opts: {
  automationRun?: Record<string, unknown> | null;
  asksFirstWrites?: boolean;
  suppressProposal?: boolean;
}) =>
  executeCapability({
    verbId: "gh_merge",
    parameters: {},
    workspaceId: WS,
    userId: "owner-1",
    agentUserId: null,
    automationRun: (opts.automationRun ?? null) as never,
    ...(opts.asksFirstWrites !== undefined
      ? { asksFirstWrites: opts.asksFirstWrites }
      : {}),
    ...(opts.suppressProposal ? { suppressProposal: true } : {}),
  });

const PROPOSE = {
  decision: "propose",
  reasonCode: "AUTOMATION_ASKS_FIRST",
  proposalType: "capability.run",
  data: {},
};

beforeEach(() => {
  gateInputs.length = 0;
  proposals.length = 0;
  gateDecision = {
    decision: "deny",
    reason: "stop here",
    reasonCode: "TEST_STOP",
  };
});

describe("executeCapability — a stamped automation's run reaches the gate", () => {
  it("hands the gate asksFirstWrites for a stamped run", async () => {
    await run({
      automationRun: { sessionId: "s-1", agentUserId: null },
      asksFirstWrites: true,
    });
    expect(gateInputs).toHaveLength(1);
    expect(gateInputs[0]).toMatchObject({ asksFirstWrites: true });
  });

  it("…and for a stamped run with NO session of its own", async () => {
    await run({ automationRun: null, asksFirstWrites: true });
    expect(gateInputs[0]).toMatchObject({ asksFirstWrites: true });
  });

  it("control: an unstamped run, and a run with no automation, do not", async () => {
    await run({ automationRun: { sessionId: "s-1", agentUserId: null } });
    await run({ automationRun: null });
    expect(gateInputs).toHaveLength(2);
    for (const input of gateInputs) {
      expect(input.asksFirstWrites).toBe(false);
    }
  });
});

describe("executeCapability — an asked-first write is filed, not refused", () => {
  it("files the proposal despite the executor's suppression, in the run's session", async () => {
    gateDecision = PROPOSE;
    const out = await run({
      automationRun: { sessionId: "run-session-1", agentUserId: null },
      asksFirstWrites: true,
      suppressProposal: true,
    });
    expect(out.kind).toBe("proposed");
    expect(proposals).toHaveLength(1);
    expect(proposals[0]).toMatchObject({
      userId: "owner-1",
      workspaceId: WS,
      targetType: "capability",
      targetId: "skill-a",
      sessionId: "run-session-1",
      governanceReason: "AUTOMATION_ASKS_FIRST",
    });
  });

  it("files it for a session-less run too (no session column)", async () => {
    gateDecision = PROPOSE;
    const out = await run({
      automationRun: null,
      asksFirstWrites: true,
      suppressProposal: true,
    });
    expect(out.kind).toBe("proposed");
    expect(proposals).toHaveLength(1);
    expect(proposals[0].sessionId).toBeNull();
  });

  it("control: an UNSTAMPED unattended run's propose stays a refusal, nothing filed (no floods)", async () => {
    gateDecision = { ...PROPOSE, reasonCode: "CAPABILITY_PROPOSE" };
    const out = await run({
      automationRun: { sessionId: "run-session-1", agentUserId: null },
      suppressProposal: true,
    });
    expect(out.kind).toBe("deny");
    expect(proposals).toHaveLength(0);
  });
});

describe("executeCapability — an agent's run in a session that asks first", () => {
  const agentRun = (sessionId: string) => {
    sessionRows.current =
      sessionId === "s-forced"
        ? { metadata: { governance: { forceProposeWrites: true } } }
        : { metadata: {} };
    return executeCapability({
      verbId: "gh_merge",
      parameters: {},
      workspaceId: WS,
      userId: "owner-1",
      agentUserId: "agent-1",
      sessionId,
    } as never);
  };

  it("hands the gate sessionAsksFirst (the session's rule) for a write verb", async () => {
    await agentRun("s-forced");
    expect(gateInputs[0]).toMatchObject({ sessionAsksFirst: true });
  });

  it("control: in an open session it does not", async () => {
    await agentRun("s-open");
    expect(gateInputs[0]).toMatchObject({ sessionAsksFirst: false });
  });
});
