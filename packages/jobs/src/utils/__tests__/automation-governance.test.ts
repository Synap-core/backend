import { describe, it, expect, beforeEach, vi } from "vitest";
import { databaseMock } from "@synap/database/testing";

// Boundary mocks. checkAutomationWriteOrPropose is thin orchestration over
// RBAC (verifyPermission) + the agent policy decision (decideAgentPolicy) +
// the proposal insert. This test proves proposeAutomationWrite (private,
// reached only via the "propose" verdict branch) stamps `sessionId` onto the
// created proposal row when the caller passes one — the new provenance wiring
// added so every non-playbook automation run's proposals group under the
// run's focus session.
const {
  verifyPermissionMock,
  decideAgentPolicyMock,
  selectQueue,
  insertPendingProposalMock,
  findExistingPendingDuplicateMock,
  broadcastMock,
  emitSideEffectsMock,
} = vi.hoisted(() => {
  // proposeAutomationWrite now delegates the row INSERT to the shared
  // insertPendingProposal (SSOT in @synap/database); assert on its call args.
  const insertPendingProposalMock = vi.fn(
    async (_input: Record<string, unknown>) => ({
      proposal: { id: "proposal-1" },
      deduped: false,
    })
  );
  return {
    verifyPermissionMock: vi.fn(async () => ({ allowed: true })),
    decideAgentPolicyMock: vi.fn(() => ({
      verdict: "propose" as const,
      reason: "default propose",
    })),
    // Queue of rows returned by successive db.select(...).from(...).where(...).limit(1)
    // calls — first the owning-user lookup, then the workspace lookup.
    selectQueue: { rows: [] as Array<Record<string, unknown>>[] },
    insertPendingProposalMock,
    findExistingPendingDuplicateMock: vi.fn(
      async (): Promise<{ id: string } | null> => null
    ),
    broadcastMock: vi.fn(async () => undefined),
    emitSideEffectsMock: vi.fn(),
  };
});

vi.mock("@synap/database", (importOriginal) =>
  databaseMock(importOriginal, {
    db: {
      select: vi.fn(() => ({
        from: vi.fn(() => ({
          where: vi.fn(() => {
            // Chainable AND thenable: `.limit(1)` serves the owning-user /
            // workspace lookups; a bare `await ...where(...)` (no `.limit()`)
            // serves `resolveGovernanceRule`'s governance_rules query (rung
            // 2.8's I/O half) — both consume the SAME queue, in call order.
            const rows = selectQueue.rows.shift() ?? [];
            return {
              limit: vi.fn(async () => rows),
              then: (
                resolve: (v: unknown) => unknown,
                reject: (e: unknown) => unknown
              ) => Promise.resolve(rows).then(resolve, reject),
            };
          }),
        })),
      })),
    },
    eq: vi.fn(),
    users: { id: "users.id" },
    workspaces: { id: "workspaces.id" },
    verifyPermission: verifyPermissionMock,
    ProposalStatus: { PENDING: "pending" },
    insertPendingProposal: insertPendingProposalMock,
    findExistingPendingDuplicate: findExistingPendingDuplicateMock,
  })
);

// The shared ladder is mocked at its own subpath (as the receipt suite does):
// these tests exercise the PROPOSAL this door files, not the policy engine.
vi.mock("@synap/database/agent-governance", () => ({
  resolveAgentGovernanceDecision: vi.fn(async () => {
    const verdict = decideAgentPolicyMock() as {
      verdict: string;
      reason?: string;
    };
    return { decision: verdict.verdict, reason: verdict.reason };
  }),
}));

vi.mock("@synap/events", () => ({
  emitSideEffects: emitSideEffectsMock,
}));

vi.mock("../realtime-broadcast.js", () => ({
  broadcastNotification: broadcastMock,
}));

vi.mock("@synap-core/core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@synap-core/core")>()),
  createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() }),
}));

vi.mock("@synap/governance-policy", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@synap/governance-policy")>()),
  decideAgentPolicy: decideAgentPolicyMock,
  requiredPermissionFor: vi.fn(() => "write"),
  getWorkspaceGovernanceMode: vi.fn(() => "standard"),
}));

import { checkAutomationWriteOrPropose } from "../automation-governance.js";

beforeEach(() => {
  verifyPermissionMock.mockClear();
  verifyPermissionMock.mockResolvedValue({ allowed: true });
  decideAgentPolicyMock.mockClear();
  decideAgentPolicyMock.mockReturnValue({
    verdict: "propose",
    reason: "default propose",
  });
  insertPendingProposalMock.mockClear();
  insertPendingProposalMock.mockResolvedValue({
    proposal: { id: "proposal-1" },
    deduped: false,
  });
  findExistingPendingDuplicateMock.mockReset();
  findExistingPendingDuplicateMock.mockResolvedValue(null);
  broadcastMock.mockClear();
  emitSideEffectsMock.mockClear();
  // Owning-user lookup returns an agent user (so agent governance applies and
  // the propose branch is reachable), then the workspace lookup.
  selectQueue.rows = [
    [{ userType: "agent", agentMetadata: null }],
    [{ settings: {}, workspaceType: "workspace" }],
  ];
});

describe("checkAutomationWriteOrPropose → proposeAutomationWrite", () => {
  it("stamps sessionId onto the created proposal when the caller passes one", async () => {
    const result = await checkAutomationWriteOrPropose({
      ownerId: "agent-1",
      workspaceId: "ws-1",
      subjectType: "entity",
      action: "create",
      data: { profileSlug: "note", title: "Test" },
      automationRunId: "run-1",
      correlationId: "root-run-1",
      sessionId: "session-1",
    });

    expect(result).toEqual({ proposed: true, proposalId: "proposal-1" });
    expect(insertPendingProposalMock).toHaveBeenCalledTimes(1);
    const inserted = insertPendingProposalMock.mock.calls[0][0];
    expect(inserted.sessionId).toBe("session-1");
  });

  it("stamps a null sessionId when the caller doesn't pass one", async () => {
    selectQueue.rows = [
      [{ userType: "agent", agentMetadata: null }],
      [{ settings: {}, workspaceType: "workspace" }],
    ];

    await checkAutomationWriteOrPropose({
      ownerId: "agent-1",
      workspaceId: "ws-1",
      subjectType: "entity",
      action: "create",
      data: { profileSlug: "note", title: "Test" },
      automationRunId: "run-1",
      correlationId: "root-run-1",
    });

    const inserted = insertPendingProposalMock.mock.calls[0][0];
    expect(inserted.sessionId).toBeNull();
  });

  /**
   * ENVELOPE SHAPE. The approve executors (`api` — routers/proposals/
   * approve-executors.ts `entity/create`) read the write payload from
   * `proposal.data.data` — the REQUEST-SHAPED envelope the canonical chat door
   * (`checkPermissionOrPropose` → `createProposal`) stores. This door used to
   * persist the payload FLAT, so approving a proposal-gated automation
   * `entity.create` threw "Entity proposal is missing profileSlug" and the
   * proposal could never be applied.
   */
  it("persists the write payload in the REQUEST-SHAPED envelope the approve path reads", async () => {
    selectQueue.rows = [
      [{ userType: "agent", agentMetadata: null }],
      [{ settings: {}, workspaceType: "workspace" }],
    ];

    await checkAutomationWriteOrPropose({
      ownerId: "agent-1",
      workspaceId: "ws-1",
      subjectType: "entity",
      action: "create",
      data: {
        profileSlug: "note",
        title: "Test",
        properties: { url: "https://x" },
        content: "long body",
      },
      automationRunId: "run-1",
      correlationId: "root-run-1",
    });

    const inserted = insertPendingProposalMock.mock.calls[0][0] as {
      data: Record<string, unknown>;
    };
    const inner = inserted.data.data as Record<string, unknown>;
    // The payload the approve executor reads.
    expect(inner).toEqual({
      profileSlug: "note",
      title: "Test",
      properties: { url: "https://x" },
      content: "long body",
    });
    // The request-shaped siblings.
    expect(inserted.data.targetType).toBe("entity");
    expect(inserted.data.changeType).toBe("create");
    expect(typeof inserted.data.targetId).toBe("string");
    // The automation-specific top-level keys are UNCHANGED (existing readers).
    expect(inserted.data.source).toBe("automation");
    expect(inserted.data.agentUserId).toBe("agent-1");
    expect(inserted.data.authorshipMode).toBe("autonomous");
    expect(inserted.data.automationRunId).toBe("run-1");
    expect(inserted.data.correlationId).toBe("root-run-1");
    // …and the payload keys no longer sit at the TOP level (the old flat shape).
    expect(inserted.data.profileSlug).toBeUndefined();
  });
  /**
   * WHO SAID IT. The pod's own sentences (an output step's "Automation proposed
   * creating an entity.", the engine's propose reason) are stored as
   * `policyReason`; only the automation author's own reason is `reasoning`,
   * which the review draws as the proposer's WHY.
   */
  it("stores the pod's words as policyReason, never as the WHY", async () => {
    await checkAutomationWriteOrPropose({
      ownerId: "agent-1",
      workspaceId: "ws-1",
      subjectType: "entity",
      action: "create",
      data: { profileSlug: "note", title: "Test" },
      policyReason: "Automation proposed creating an entity.",
    });
    const inserted = insertPendingProposalMock.mock.calls[0][0] as {
      data: Record<string, unknown>;
    };
    expect(inserted.data).not.toHaveProperty("reasoning");
    expect(inserted.data.policyReason).toBe(
      "Automation proposed creating an entity."
    );
  });

  it("falls back to the engine's reason as policyReason; the author's reason stays the WHY", async () => {
    await checkAutomationWriteOrPropose({
      ownerId: "agent-1",
      workspaceId: "ws-1",
      subjectType: "entity",
      action: "create",
      data: { profileSlug: "note", title: "Test" },
      reasoning: "New signups need a welcome note",
    });
    const inserted = insertPendingProposalMock.mock.calls[0][0] as {
      data: Record<string, unknown>;
    };
    expect(inserted.data.reasoning).toBe("New signups need a welcome note");
    expect(inserted.data.policyReason).toBe("default propose");
  });
});

/**
 * Founder decision d475fb8c R9: a run opens its session only when a person or
 * agent must work in it. An automation run with no session yet hands the gate
 * its opener; the gate calls it ONLY to file a pending proposal.
 */
describe("checkAutomationWriteOrPropose: openSession (R9)", () => {
  it("a PROPOSED write opens the run's session and the proposal carries it", async () => {
    const openSession = vi.fn(async () => "opened-session");
    const result = await checkAutomationWriteOrPropose({
      ownerId: "agent-1",
      workspaceId: "ws-1",
      subjectType: "entity",
      action: "update",
      data: { entityId: "e-1", properties: {} },
      automationRunId: "run-1",
      openSession,
    });

    expect(result).toEqual({ proposed: true, proposalId: "proposal-1" });
    expect(openSession).toHaveBeenCalledTimes(1);
    const inserted = insertPendingProposalMock.mock.calls[0][0];
    expect(inserted.sessionId).toBe("opened-session");
  });

  it("a write already pending returns that proposal and opens no session", async () => {
    findExistingPendingDuplicateMock.mockResolvedValue({ id: "pending-1" });
    const openSession = vi.fn(async () => "opened-session");
    const result = await checkAutomationWriteOrPropose({
      ownerId: "agent-1",
      workspaceId: "ws-1",
      subjectType: "entity",
      action: "update",
      data: { entityId: "e-1", properties: {} },
      automationRunId: "run-2",
      openSession,
    });

    expect(result).toEqual({
      proposed: true,
      proposalId: "pending-1",
      deduped: true,
    });
    expect(openSession).not.toHaveBeenCalled();
    expect(insertPendingProposalMock).not.toHaveBeenCalled();
  });

  it("a run that already has its session never opens another", async () => {
    const openSession = vi.fn(async () => "opened-session");
    await checkAutomationWriteOrPropose({
      ownerId: "agent-1",
      workspaceId: "ws-1",
      subjectType: "entity",
      action: "update",
      data: { entityId: "e-1", properties: {} },
      automationRunId: "run-1",
      sessionId: "session-1",
      openSession,
    });

    expect(openSession).not.toHaveBeenCalled();
    expect(insertPendingProposalMock.mock.calls[0][0].sessionId).toBe(
      "session-1"
    );
  });

  it("a write that applies directly opens no session", async () => {
    // A person's own automation: granted on their rights, nothing to review.
    decideAgentPolicyMock.mockReturnValue({
      verdict: "not-agent",
      reason: "",
    } as never);
    const openSession = vi.fn(async () => "opened-session");
    const result = await checkAutomationWriteOrPropose({
      ownerId: "person-1",
      workspaceId: "ws-1",
      subjectType: "entity",
      action: "update",
      data: { entityId: "e-1", properties: {} },
      automationRunId: "run-1",
      openSession,
    });

    expect(result).toEqual({ granted: true });
    expect(openSession).not.toHaveBeenCalled();
    expect(insertPendingProposalMock).not.toHaveBeenCalled();
  });
});
