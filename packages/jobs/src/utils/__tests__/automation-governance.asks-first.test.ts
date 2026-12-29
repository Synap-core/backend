import { describe, it, expect, beforeEach, vi } from "vitest";

/**
 * An automation STAMPED TO ASK FIRST (`metadata.governance.forceProposeWrites`,
 * run context `asksFirstWrites`) proposes its writes even for its owner
 * (founder, 27 Dec 2026, session dacc0961: the one exception to "a person's own
 * automation is governed by RBAC only"). Controls: unstamped = granted as
 * before; RBAC still runs first and still denies.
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
  ownerId: "human-owner",
} as const;

beforeEach(() => {
  verifyPermissionMock.mockClear();
  verifyPermissionMock.mockResolvedValue({ allowed: true });
  insertPendingProposalMock.mockClear();
  insertPendingProposalMock.mockResolvedValue({
    proposal: { id: "proposal-1" },
    deduped: false,
  });
});

describe("an automation that asks first", () => {
  it("control: an unstamped person's automation write is granted", async () => {
    expect(await checkAutomationWriteOrPropose({ ...baseOpts })).toEqual({
      granted: true,
    });
    expect(insertPendingProposalMock).not.toHaveBeenCalled();
  });

  it("a stamped automation's write is proposed for its owner, nothing written", async () => {
    const result = await checkAutomationWriteOrPropose({
      ...baseOpts,
      asksFirstWrites: true,
    });
    expect(result).toEqual({ proposed: true, proposalId: "proposal-1" });
    expect(insertPendingProposalMock.mock.calls[0][0]).toMatchObject({
      agentUserId: "human-owner",
    });
  });

  it("the owner's RBAC still runs first and still denies", async () => {
    verifyPermissionMock.mockResolvedValue({
      allowed: false,
      reason: "no",
    } as never);
    const result = await checkAutomationWriteOrPropose({
      ...baseOpts,
      asksFirstWrites: true,
    });
    expect(result).toEqual({ denied: true, reason: "no" });
    expect(insertPendingProposalMock).not.toHaveBeenCalled();
  });
});

/**
 * The stamp holds on EVERY grant, whichever branch of the ladder gave it
 * (review finding 2): it used to sit only in the person-owned branch, after
 * the producer guard had already returned, so an agent's automation whose
 * ladder auto-executes, and a run an agent produced whose ladder lifted the
 * force, wrote without asking. Each stamped row below is the input where the
 * old placement and the fixed one disagree; each control shows the grant is
 * the ladder's own when unstamped.
 */
describe("an automation that asks first, on every granted branch", () => {
  it("an agent's automation the ladder auto-executes proposes, filed for that agent", async () => {
    const result = await checkAutomationWriteOrPropose({
      ...baseOpts,
      actorAgentUserId: "agent-owner",
      asksFirstWrites: true,
    });
    expect(result).toEqual({ proposed: true, proposalId: "proposal-1" });
    expect(insertPendingProposalMock).toHaveBeenCalledTimes(1);
    expect(insertPendingProposalMock.mock.calls[0][0]).toMatchObject({
      agentUserId: "agent-owner",
    });
  });

  it("control: unstamped, that agent's write is granted by its ladder", async () => {
    expect(
      await checkAutomationWriteOrPropose({
        ...baseOpts,
        actorAgentUserId: "agent-owner",
      })
    ).toEqual({ granted: true });
  });

  it("a run an agent produced, whose ladder lifted the force, proposes", async () => {
    const result = await checkAutomationWriteOrPropose({
      ...baseOpts,
      producerAgentUserId: "producer-agent-optimistic",
      asksFirstWrites: true,
    });
    expect(result).toEqual({ proposed: true, proposalId: "proposal-1" });
    expect(insertPendingProposalMock.mock.calls[0][0]).toMatchObject({
      agentUserId: "producer-agent-optimistic",
    });
  });

  it("control: unstamped, that produced run is granted by the producer's ladder", async () => {
    expect(
      await checkAutomationWriteOrPropose({
        ...baseOpts,
        producerAgentUserId: "producer-agent-optimistic",
      })
    ).toEqual({ granted: true });
  });

  it("a ladder denial stands under the stamp (never turned into a proposal)", async () => {
    const result = await checkAutomationWriteOrPropose({
      ...baseOpts,
      producerAgentUserId: "producer-agent-denied",
      asksFirstWrites: true,
    });
    expect(result).toEqual({ denied: true, reason: "capability denied" });
    expect(insertPendingProposalMock).not.toHaveBeenCalled();
  });
});
