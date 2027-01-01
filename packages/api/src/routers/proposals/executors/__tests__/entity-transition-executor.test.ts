/**
 * `entity/transition` approval: replays the agent's move with its ORIGINAL
 * belief and governance skipped; a person's move in between makes the
 * approval fail as STALE (CONFLICT) and the proposal is NOT marked approved.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const h = vi.hoisted(() => ({
  move: vi.fn(),
  mayWrite: vi.fn(async () => ({ space: null }) as { space: null } | null),
  updates: [] as unknown[],
}));

vi.mock("../../../../services/lifecycle/move-status.js", () => ({
  moveStatus: h.move,
}));
// Who may move what is proven on PGlite (`status-write-floor.pglite.test.ts`,
// `lead-or-client-worked-on.pglite.test.ts`); here only whom the door asks about.
vi.mock("../../../../services/lifecycle/status-write-floor.js", () => ({
  statusWriteFrom: h.mayWrite,
}));
// Nobody here is a pod admin.
vi.mock("../../../../utils/workspace-role.js", () => ({
  isPodAdmin: async () => false,
}));
vi.mock("@synap/database", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@synap/database")>()),
  db: {
    // The proposal door's one statement (`WITH … UPDATE`).
    $with: () => ({ as: () => ({}) }),
    with() {
      return this;
    },
    select: () => ({
      from: () => ({ where: async () => [{ status: "pending" }] }),
    }),
    update: () => ({
      set: (v: unknown) => ({
        where: async () => {
          h.updates.push(v);
        },
      }),
    }),
  },
  proposals: { id: "id", status: "status" },
  eq: () => true,
  // Where the thing stands now (the forward-move check reads it): as filed.
  resolveStatusMoveTarget: async () => ({
    ok: true,
    target: {
      entityId: "e1",
      entityType: "deal",
      workspaceId: "w1",
      facetId: null,
      role: null,
      current: "negotiating",
      lifecycle: {
        propertySlug: "stage",
        options: [
          { key: "negotiating", category: "active" },
          { key: "won", category: "done" },
          { key: "lost", category: "lost" },
        ],
      },
    },
  }),
}));
vi.mock("@synap/database/schema", () => ({
  ProposalStatus: { APPROVED: "approved" },
}));
vi.mock("../shared.js", () => ({ reportApproved: vi.fn() }));

import { registerEntityTransitionExecutors } from "../entity-transition.js";
import { proposalExecRegistry } from "../../execution-registry.js";

registerEntityTransitionExecutors();
const exec = proposalExecRegistry.resolve("entity/transition", "transition")!;

const args = () =>
  ({
    proposal: {
      targetType: "entity",
      proposalType: "transition",
      workspaceId: "w1",
      agentUserId: "a1",
      subjectUserId: "u1",
      data: {
        data: { entityId: "e1", to: "lost", expectedFrom: "negotiating" },
      },
    },
    userId: "approver",
    input: { proposalId: "p1" },
    deps: { emitProposalReviewed: vi.fn() },
  }) as never;

beforeEach(() => {
  h.move.mockReset();
  h.updates = [];
});

describe("entity/transition executor", () => {
  it("replays the agent's belief with governance skipped, then approves", async () => {
    h.move.mockResolvedValue({ status: "moved", transition: {} });
    const r = await exec.execute(args());
    expect(r).toMatchObject({ success: true, primaryId: "e1" });
    expect(h.move.mock.calls[0][0]).toMatchObject({
      entityId: "e1",
      to: "lost",
      expectedFrom: "negotiating",
      approvedProposalId: "p1",
      // The agent stays the proposer; the approver acts (17 Nov 2026).
      actor: { kind: "agent", agentUserId: "a1", userId: "u1" },
      approvedBy: "approver",
    });
    expect(h.updates).toEqual([
      expect.objectContaining({ status: "approved" }),
    ]);
  });

  it("asked from another space, its approver has their own right on the thing", async () => {
    h.move.mockResolvedValue({ status: "moved", transition: {} });
    const elsewhere = () => {
      const base = args() as { proposal: object };
      return {
        ...base,
        proposal: { ...base.proposal, workspaceId: "w2" },
      } as never;
    };
    h.mayWrite.mockResolvedValueOnce(null);
    await expect(exec.execute(elsewhere())).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    expect(h.move).not.toHaveBeenCalled();
    expect(h.updates).toEqual([]);
    await exec.execute(elsewhere());
    expect(h.mayWrite).toHaveBeenLastCalledWith(
      expect.anything(),
      "approver",
      "w2"
    );
    expect(h.move).toHaveBeenCalledTimes(1);
  });

  /** The request as filed: who the gate says asked, who wrote the row. */
  const filed = (over: {
    sourceId?: string;
    createdBy?: string;
    subjectUserId?: null;
    cause?: unknown;
  }) => {
    const base = args() as {
      proposal: { data: { data: Record<string, unknown> } };
    };
    return {
      ...base,
      proposal: {
        ...base.proposal,
        createdBy: over.createdBy ?? "a1",
        subjectUserId: over.subjectUserId === undefined ? "asker" : null,
        data: {
          ...(over.sourceId ? { sourceId: over.sourceId } : {}),
          data: {
            ...base.proposal.data.data,
            ...(over.cause ? { cause: over.cause } : {}),
          },
        },
      },
    } as never;
  };
  const cause = { transitionId: "t1", chainId: "c1", depth: 1 };

  it.each([
    ["a request", {}],
    ["one sent from a step", { cause }],
  ])(
    "%s: asks about who asked, not the approver, and refuses once they may not",
    async (_what, over) => {
      h.mayWrite.mockClear();
      h.mayWrite.mockResolvedValueOnce(null);
      await expect(
        exec.execute(filed({ sourceId: "somebody else", ...over }))
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
      expect(h.mayWrite).toHaveBeenCalledWith(
        expect.objectContaining({ entityId: "e1" }),
        "asker",
        "w1"
      );
      expect(h.move).not.toHaveBeenCalled();
      expect(h.updates).toEqual([]);
    }
  );

  it("one that does not say for whom is refused, with a sentence", async () => {
    h.mayWrite.mockClear();
    h.move.mockClear();
    await expect(
      exec.execute(filed({ sourceId: "somebody", subjectUserId: null }))
    ).rejects.toThrow(/does not say who asked/);
    expect(h.mayWrite).not.toHaveBeenCalled();
    expect(h.move).not.toHaveBeenCalled();
    expect(h.updates).toEqual([]);
  });

  it.each([
    ["an automation's, which names nobody who asked", {}],
    [
      "a reaction's, asked for by nobody",
      { sourceId: "asker", createdBy: "system:reactions", cause },
    ],
  ])("%s: moves on the yes", async (_what, over) => {
    h.mayWrite.mockReset();
    h.mayWrite.mockResolvedValue(null);
    h.move.mockResolvedValue({ status: "moved", transition: {} });
    await expect(exec.execute(filed(over))).resolves.toMatchObject({
      success: true,
    });
    expect(h.mayWrite).not.toHaveBeenCalled();
    h.mayWrite.mockResolvedValue({ space: null });
  });

  it("a person moved it meanwhile → CONFLICT, nothing approved", async () => {
    h.move.mockResolvedValue({
      status: "conflict",
      expectedFrom: "negotiating",
      actual: "won",
    });
    await expect(exec.execute(args())).rejects.toMatchObject({
      code: "CONFLICT",
    });
    expect(h.updates).toEqual([]);
  });
});
