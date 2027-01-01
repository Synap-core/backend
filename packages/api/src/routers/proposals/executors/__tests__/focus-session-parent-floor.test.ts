/**
 * APPROVING a `focus_session/create` floors its PARENT edge on the proposal's
 * SUBJECT, never on the approver (E1 open issue, closed here).
 *
 * The parent id in `data` was authored by the proposer. Flooring the
 * `spawned_from` producer on the APPROVING user meant an admin approving a
 * teammate's proposal could link the new session under the ADMIN's own
 * session — the same cross-owner shape the blocker half already refused
 * (`applyApprovedBlockedBy`). Harness mirrors `focus-session-expected-outputs`.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  spawnCalls: [] as Array<Record<string, unknown>>,
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@synap/database")>();
  const session = {
    id: "11111111-2222-4333-8444-555555555555",
    workspaceId: "ws-1",
    channelId: "channel-1",
    status: "active",
    goal: "child",
    progress: 0,
  };
  return {
    ...actual,
    getWorkspaceMembership: async () => ({ role: "editor" }),
    // Nobody here is an agent: each id stands for itself.
    personOfOwner: async (_db: unknown, id: string) => id,
    recordSessionSpawn: async (input: Record<string, unknown>) => {
      h.spawnCalls.push(input);
      return { linked: true, suspendedIntentRecorded: false };
    },
    db: {
      // The proposal door's one statement (`WITH … UPDATE`).
      $with: () => ({ as: () => ({}) }),
      with() {
        return this;
      },
      // X1: the executor's claim runs in a transaction on the same handle.
      transaction: async (fn: (tx: unknown) => unknown) =>
        fn((await import("@synap/database")).db),
      execute: async () => undefined,
      select: () => {
        // Two reads go through this chain: the proposal status (awaited at
        // `.where`) and the executor's open-twin lookup (`.orderBy().limit()`),
        // which finds no twin here so the insert — the subject of this suite —
        // still runs.
        const b: Record<string, unknown> = {
          from: () => b,
          where: () =>
            Object.assign(Promise.resolve([{ status: "pending" }]), {
              orderBy: () => ({ limit: async () => [] }),
              // The claim's "row already at targetId?" read — none here.
              limit: async () => [],
            }),
        };
        return b;
      },
      insert: () => ({
        values: () => ({
          onConflictDoNothing: () => ({ returning: async () => [session] }),
        }),
      }),
      update: () => ({ set: () => ({ where: async () => undefined }) }),
    },
  };
});

vi.mock("../../../../utils/domain-event-bridge.js", () => ({
  emitHubRealtimeEvent: () => {},
}));

import { proposalExecRegistry } from "../../execution-registry.js";
import type { ProposalExecutorArgs } from "../../execution-registry.js";
import { registerFocusSessionExecutors } from "../focus-session.js";

const PARENT = "99999999-2222-4333-8444-555555555555";

function args(subjectUserId: string | null): ProposalExecutorArgs {
  return {
    proposal: {
      id: "p-1",
      targetType: "focus_session",
      targetId: "11111111-2222-4333-8444-555555555555",
      proposalType: "create",
      workspaceId: "ws-1",
      sessionId: null,
      projectId: null,
      agentUserId: "agent-1",
      subjectUserId,
      sourceMessageId: null,
      data: { data: { goal: "child", parentSessionId: PARENT } },
    },
    payload: null,
    // The APPROVER — an admin, not the principal the proposal was filed for.
    userId: "admin-approver",
    input: { proposalId: "p-1" },
    ctx: {} as ProposalExecutorArgs["ctx"],
    deps: {
      db: null,
      emitProposalReviewed: () => {},
      reportProposalOutcome: () => {},
      stampProjectMembership: async () => {},
      resolveMessagingAccountForPlatform: async () => null,
    } as unknown as ProposalExecutorArgs["deps"],
  } as unknown as ProposalExecutorArgs;
}

describe("focus_session/create approval — parent edge floor", () => {
  beforeEach(() => {
    h.spawnCalls.length = 0;
    registerFocusSessionExecutors();
  });

  it("floors the spawned_from producer on the proposal SUBJECT, not the approver", async () => {
    const executor = proposalExecRegistry.resolveExact("focus_session/create");
    expect(
      executor,
      "focus_session/create executor not registered"
    ).toBeDefined();
    await executor!.execute(args("owner-of-the-proposal"));
    expect(h.spawnCalls).toHaveLength(1);
    expect(h.spawnCalls[0]).toEqual(
      expect.objectContaining({
        parentSessionId: PARENT,
        userId: "owner-of-the-proposal",
      })
    );
  });

  it("starts nothing when the proposal records no person", async () => {
    const executor = proposalExecRegistry.resolveExact("focus_session/create");
    await expect(executor!.execute(args(null))).rejects.toThrow(
      /does not say whose it is/
    );
    expect(h.spawnCalls).toHaveLength(0);
  });
});
