import { describe, it, expect, beforeEach, vi } from "vitest";

/**
 * FILING an asks-first send (`proposeAsksFirstSend`): the proposal an
 * automation stamped `forceProposeWrites` files instead of sending a webhook,
 * a writing fetch or a channel post. What it must hold:
 *   - the PLAN, with a `vault://` reference kept as written (no secret);
 *   - filed in NO space, for the owner (`sourceId`, `subjectUserId`);
 *   - a 24 h expiry on the row (not the ephemeral class, which dies with the
 *     run's own session);
 *   - ONE proposal per place in the run (run, node, loop iteration): a
 *     redelivery returns the one filed, two iterations never share one.
 */

const { insertPendingProposalMock, placeRows } = vi.hoisted(() => ({
  insertPendingProposalMock: vi.fn(async (_input: Record<string, unknown>) => ({
    proposal: { id: "proposal-1" },
    deduped: false,
  })),
  // What the place lookup finds (the first `db.select` of the filing).
  placeRows: { value: [] as Array<{ id: string }> },
}));

vi.mock("@synap/database", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@synap/database")>()),
  db: {
    select: vi.fn(() => {
      const chain: Record<string, unknown> = {
        from: vi.fn(() => chain),
        where: vi.fn(() => chain),
        limit: vi.fn(async () => placeRows.value),
      };
      return chain;
    }),
  },
  eq: vi.fn(),
  and: vi.fn(),
  proposals: {},
  ProposalStatus: { PENDING: "pending" },
  insertPendingProposal: insertPendingProposalMock,
  findExistingPendingDuplicate: vi.fn(async () => null),
}));
vi.mock("@synap/database/agent-governance", () => ({
  resolveAgentGovernanceDecision: vi.fn(),
}));
vi.mock("@synap/events", () => ({}));
vi.mock("../realtime-broadcast.js", () => ({
  broadcastNotification: vi.fn(async () => undefined),
}));
vi.mock("@synap-core/core", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() }),
}));

import {
  ASKS_FIRST_SEND_PROPOSAL_TYPE,
  proposeAsksFirstSend,
} from "../automation-governance.js";
import { deterministicUuidV5 } from "../deterministic-uuid.js";

const webhookPlan = {
  kind: "http" as const,
  step: "webhook" as const,
  method: "POST",
  url: "https://hooks.example.com/in",
  authoredUrl: "https://hooks.example.com/in",
  headers: {
    "Content-Type": "application/json",
    Authorization: "vault://secret-1",
  },
  authoredHeaders: { Authorization: "vault://secret-1" },
  body: '{"hello":"world"}',
};

const file = (placeKey: string) =>
  proposeAsksFirstSend({
    ownerId: "human-owner",
    runWorkspaceId: "ws-1",
    automationId: "auto-1",
    plan: webhookPlan,
    placeKey,
    automationRunId: "run-1",
    correlationId: "run-1",
    sessionId: "session-1",
    stepRunId: "sr-1",
    nodeId: "n-1",
  });

beforeEach(() => {
  insertPendingProposalMock.mockClear();
  placeRows.value = [];
});

describe("filing an asks-first send", () => {
  it("files the plan for the owner, in no space, with no secret and a 24 h expiry", async () => {
    const before = Date.now();
    const filed = await file("webhook:run-1:n-1:-");
    expect(filed).toEqual({ proposalId: "proposal-1", deduped: false });
    expect(insertPendingProposalMock).toHaveBeenCalledTimes(1);
    const row = insertPendingProposalMock.mock.calls[0]![0] as Record<
      string,
      unknown
    > & { data: Record<string, unknown>; expiresAt: Date };
    expect(row).toMatchObject({
      workspaceId: null,
      targetType: "webhook",
      targetId: deterministicUuidV5("asks_first_send:webhook:run-1:n-1:-"),
      proposalType: ASKS_FIRST_SEND_PROPOSAL_TYPE,
      subjectUserId: "human-owner",
      sessionId: "session-1",
    });
    expect(row.data.sourceId).toBe("human-owner");
    // The plan, as the approval will send it; the reference, never a secret.
    expect(row.data.data).toMatchObject({
      kind: "http",
      method: "POST",
      url: "https://hooks.example.com/in",
      headers: { Authorization: "vault://secret-1" },
      automationId: "auto-1",
      runWorkspaceId: "ws-1",
    });
    const hours = (row.expiresAt.getTime() - before) / 3_600_000;
    expect(hours).toBeGreaterThan(23.9);
    expect(hours).toBeLessThan(24.1);
  });

  it("a redelivered step returns the proposal already filed for its place, and files none", async () => {
    placeRows.value = [{ id: "proposal-earlier" }];
    expect(await file("webhook:run-1:n-1:-")).toEqual({
      proposalId: "proposal-earlier",
      deduped: true,
    });
    expect(insertPendingProposalMock).not.toHaveBeenCalled();
  });

  it("two iterations of one loop file two proposals, on two places", async () => {
    await file("webhook:run-1:n-1:0");
    await file("webhook:run-1:n-1:1");
    const targets = insertPendingProposalMock.mock.calls.map(
      (c) => (c[0] as { targetId: string }).targetId
    );
    expect(targets).toHaveLength(2);
    expect(targets[0]).not.toBe(targets[1]);
  });
});
