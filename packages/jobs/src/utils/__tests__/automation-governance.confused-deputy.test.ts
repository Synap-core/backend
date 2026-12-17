import { describe, it, expect, beforeEach, vi } from "vitest";

/**
 * CONFUSED-DEPUTY GUARD — checkAutomationWriteOrPropose
 *
 * When an automation fires, its THEN-actions were governed against the
 * automation OWNER only. If the owner is a HUMAN, the owner path resolves
 * `not-agent` and auto-executes under RBAC — so an AGENT-produced trigger firing
 * a human-owned automation laundered the agent's write into an UNGOVERNED effect
 * (a confused deputy). The fix threads the causal-chain PRODUCER and, when it is
 * an agent, re-resolves the agent ladder against the PRODUCER with forcePropose:
 * at minimum a PROPOSAL, attributed to the producer — never auto-executes.
 *
 * These tests mock `resolveAgentGovernanceDecision` at its module boundary so
 * the OWNER-vs-PRODUCER branch logic is exercised directly, keyed by the
 * `agentUserId` each call is made against.
 */

const {
  verifyPermissionMock,
  resolveDecisionMock,
  insertPendingProposalMock,
  broadcastMock,
  emitSideEffectsMock,
} = vi.hoisted(() => ({
  verifyPermissionMock: vi.fn(async () => ({ allowed: true })),
  // Verdict keyed by the principal the ladder is resolved against.
  resolveDecisionMock: vi.fn(
    async (input: {
      agentUserId: string;
      subjectType: string;
      action: string;
      forcePropose?: boolean;
      setOffAutomation?: boolean;
    }) => {
      switch (input.agentUserId) {
        // The ENGINE's own answer for exactly what the guard passes (the real
        // `decideAgentPolicy`, not a canned reason), so the filed reason is
        // the one a live pod stores.
        case "producer-agent-engine": {
          const { decideAgentPolicy } =
            await import("@synap/governance-policy");
          const v = decideAgentPolicy({
            subjectType: input.subjectType,
            action: input.action,
            forcePropose: input.forcePropose,
            setOffAutomation: input.setOffAutomation,
          });
          return {
            decision: v.verdict,
            reason: "reason" in v ? (v.reason ?? "") : "",
            reasonCode: "reasonCode" in v ? v.reasonCode : undefined,
          };
        }
        case "producer-agent":
          return {
            decision: "propose" as const,
            reason: "forced review",
            reasonCode: "SCOPE_IDENTITY_CHANGE",
          };
        case "producer-agent-denied":
          return { decision: "deny" as const, reason: "capability denied" };
        // The resolver lifted the force (an internal write on an optimistic
        // pod, `setOffFollowsPod`) and the producer's ladder applied it.
        case "producer-agent-optimistic":
          return { decision: "execute" as const };
        case "agent-owner":
          return {
            decision: "execute" as const,
            explicitAutoApproveFor: ["*"],
          };
        // "human-owner" / "human-producer" / anything else = not an agent user.
        default:
          return { decision: "not-agent" as const };
      }
    }
  ),
  insertPendingProposalMock: vi.fn(async (_input: Record<string, unknown>) => ({
    proposal: { id: "proposal-1" },
    deduped: false,
  })),
  broadcastMock: vi.fn(async () => undefined),
  emitSideEffectsMock: vi.fn(),
}));

/**
 * PARTIAL mock (`importOriginal` + spread) — see
 * `packages/api/src/__tripwires__/database-mock-total-ratchet.test.ts` for the
 * class. This was TOTAL and had gone dark: `proposeAutomationWrite` grew a
 * `users` lookup for the agent's declared project focus (rung 3.5), the mock's
 * `users` table did not exist and `db.select` returned `undefined`, so the
 * confused-deputy test died on `Cannot read properties of undefined (reading
 * 'from')` — a message about a mock, for a guard about privilege escalation.
 *
 * `db.select` now returns a chainable stub ending in an empty result, which is
 * the honest answer for these fixtures: no agent has declared a project focus,
 * so the rung resolves to `null` and the assertions are about attribution, not
 * about the lens.
 */
vi.mock("@synap/database", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@synap/database")>()),
  db: {
    select: vi.fn(() => {
      const chain: Record<string, unknown> = {
        from: vi.fn(() => chain),
        where: vi.fn(() => chain),
        limit: vi.fn().mockResolvedValue([]),
      };
      return chain;
    }),
  },
  eq: vi.fn(),
  and: vi.fn(),
  proposals: {},
  verifyPermission: verifyPermissionMock,
  ProposalStatus: { PENDING: "pending" },
  insertPendingProposal: insertPendingProposalMock,
}));

vi.mock("@synap/database/agent-governance", () => ({
  resolveAgentGovernanceDecision: resolveDecisionMock,
}));

vi.mock("@synap/events", () => ({ emitSideEffects: emitSideEffectsMock }));
vi.mock("../realtime-broadcast.js", () => ({
  broadcastNotification: broadcastMock,
}));
// Partial: the real @synap/database (importOriginal below) needs the rest of
// core (e.g. ConflictError); only the logger is silenced.
vi.mock("@synap-core/core", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() }),
}));
vi.mock("@synap/governance-policy", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  requiredPermissionFor: vi.fn(() => "write"),
}));

import { checkAutomationWriteOrPropose } from "../automation-governance.js";

const baseOpts = {
  workspaceId: "ws-1",
  subjectType: "entity",
  action: "create",
  data: { profileSlug: "note", title: "T" },
} as const;

beforeEach(() => {
  verifyPermissionMock.mockClear();
  verifyPermissionMock.mockResolvedValue({ allowed: true });
  resolveDecisionMock.mockClear();
  insertPendingProposalMock.mockClear();
  insertPendingProposalMock.mockResolvedValue({
    proposal: { id: "proposal-1" },
    deduped: false,
  });
  broadcastMock.mockClear();
  emitSideEffectsMock.mockClear();
});

describe("confused-deputy guard", () => {
  // (i) agent-produced trigger → human-owned automation → PROPOSES, attributed
  //     to the PRODUCER agent (not the human owner).
  it("agent producer + human owner → PROPOSES, attributed to the producer agent", async () => {
    const result = await checkAutomationWriteOrPropose({
      ...baseOpts,
      ownerId: "human-owner",
      producerAgentUserId: "producer-agent",
    });

    expect(result).toEqual({ proposed: true, proposalId: "proposal-1" });
    // Owner resolved first (not-agent), then producer with forcePropose.
    expect(resolveDecisionMock).toHaveBeenCalledTimes(2);
    expect(resolveDecisionMock.mock.calls[0][0].agentUserId).toBe(
      "human-owner"
    );
    const producerCall = resolveDecisionMock.mock.calls[1][0];
    expect(producerCall.agentUserId).toBe("producer-agent");
    expect(producerCall.forcePropose).toBe(true);
    // Proposal is attributed to the PRODUCER agent.
    const inserted = insertPendingProposalMock.mock.calls[0][0];
    expect(inserted.agentUserId).toBe("producer-agent");
    expect(inserted.createdBy).toBe("producer-agent");
  });

  // Optimistic pod (founder, 17 Dec 2026): the guard always asks the resolver
  // to let the force follow the pod; when the resolver lifts it, the
  // producer's own ladder applies the write and nothing is filed.
  it("asks the resolver to let the force follow the pod; a lifted force applies the write", async () => {
    const result = await checkAutomationWriteOrPropose({
      ...baseOpts,
      ownerId: "human-owner",
      producerAgentUserId: "producer-agent-optimistic",
    });
    expect(result).toEqual({ granted: true });
    expect(resolveDecisionMock.mock.calls[1][0]).toMatchObject({
      agentUserId: "producer-agent-optimistic",
      forcePropose: true,
      setOffAutomation: true,
      setOffFollowsPod: true,
    });
    expect(insertPendingProposalMock).not.toHaveBeenCalled();
  });

  // (ii) human / non-agent trigger → owner auto-executes exactly as before.
  it("human (non-agent) producer + human owner → auto-executes (granted)", async () => {
    const result = await checkAutomationWriteOrPropose({
      ...baseOpts,
      ownerId: "human-owner",
      producerAgentUserId: "human-producer",
    });

    expect(result).toEqual({ granted: true });
    expect(insertPendingProposalMock).not.toHaveBeenCalled();
  });

  it("no producer at all + human owner → auto-executes (granted), unchanged", async () => {
    const result = await checkAutomationWriteOrPropose({
      ...baseOpts,
      ownerId: "human-owner",
    });

    expect(result).toEqual({ granted: true });
    // Only the owner ladder ran; the producer branch was never entered.
    expect(resolveDecisionMock).toHaveBeenCalledTimes(1);
    expect(insertPendingProposalMock).not.toHaveBeenCalled();
  });

  it("producer === owner (both human) → no extra resolution, granted", async () => {
    const result = await checkAutomationWriteOrPropose({
      ...baseOpts,
      ownerId: "human-owner",
      producerAgentUserId: "human-owner",
    });

    expect(result).toEqual({ granted: true });
    // producerInChain is false when producer === owner → single resolution.
    expect(resolveDecisionMock).toHaveBeenCalledTimes(1);
  });

  // (iii) agent-owned automation path is unchanged: the owner ladder governs and
  //       the producer branch is NEVER entered (only reached on owner not-agent).
  it("agent-owned automation → owner ladder governs, producer branch skipped", async () => {
    const result = await checkAutomationWriteOrPropose({
      ...baseOpts,
      ownerId: "agent-owner",
      producerAgentUserId: "producer-agent",
    });

    // agent-owner resolves "execute" → granted, exactly as before the guard.
    expect(result).toEqual({ granted: true });
    expect(resolveDecisionMock).toHaveBeenCalledTimes(1);
    expect(resolveDecisionMock.mock.calls[0][0].agentUserId).toBe(
      "agent-owner"
    );
  });

  // Finding 1ea9774b: a person's automation set off by an AI's change read
  // "Changes its kind" (the scope/identity fallback) on a plain field patch.
  // It is filed with its own reason, a floor, and keeps the automation as the
  // one that writes: its run on the request, the AI only as the cause.
  it("an AI's change setting off a person's automation files AGENT_SET_OFF_AUTOMATION", async () => {
    const result = await checkAutomationWriteOrPropose({
      ...baseOpts,
      action: "update",
      data: { entityId: "pr-record", properties: { session: "s-1" } },
      ownerId: "human-owner",
      producerAgentUserId: "producer-agent-engine",
      automationRunId: "run-1",
      nodeId: "name-session",
    });

    expect(result).toEqual({ proposed: true, proposalId: "proposal-1" });
    expect(resolveDecisionMock.mock.calls[1][0]).toMatchObject({
      agentUserId: "producer-agent-engine",
      forcePropose: true,
      setOffAutomation: true,
    });
    const inserted = insertPendingProposalMock.mock.calls[0][0] as {
      governanceReason: string;
      subjectUserId: string;
      nodeId: string;
      data: Record<string, unknown>;
    };
    expect(inserted.governanceReason).toBe("AGENT_SET_OFF_AUTOMATION");
    // The automation is the one that writes, for its person.
    expect(inserted.data.source).toBe("automation");
    expect(inserted.data.automationRunId).toBe("run-1");
    expect(inserted.nodeId).toBe("name-session");
    expect(inserted.subjectUserId).toBe("human-owner");
  });

  // A producer agent whose own FLOOR denies must DENY, not silently grant.
  it("producer agent denied by its own governance floor → DENIED", async () => {
    const result = await checkAutomationWriteOrPropose({
      ...baseOpts,
      ownerId: "human-owner",
      producerAgentUserId: "producer-agent-denied",
    });

    expect(result).toEqual({ denied: true, reason: "capability denied" });
    expect(insertPendingProposalMock).not.toHaveBeenCalled();
  });
});
