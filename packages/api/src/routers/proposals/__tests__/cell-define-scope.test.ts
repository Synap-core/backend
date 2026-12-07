/**
 * `cell/define` approval materializes at the REVIEWED scope, not the payload's.
 *
 * The executor used to read
 *   `innerData.workspaceId ?? proposal.workspaceId ?? null`
 * so the caller-supplied gate `data` chose the cell's scope — and `null` there
 * means POD-GLOBAL (the definition becomes visible in every workspace),
 * regardless of the workspace the proposal was reviewed under. `view/create`
 * (executors/view.ts) already reads only `proposal.workspaceId`.
 *
 * EXECUTABLE: `defineCell` and the two db calls are mocked, so this test drives
 * the real executor body and fails on the old `??` chain.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";

const defineCell = vi.fn(
  async (_args: { workspaceId: string | null; reads?: unknown }) => ({
    id: "cell-1",
  })
);
// Partial, like the database mocks below: the executor also imports
// `storedCellContentForPayload` from this module (fingerprint check).
vi.mock("../../../services/cells/define-cell.js", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("../../../services/cells/define-cell.js")
  >()),
  defineCell: (args: { workspaceId: string | null; reads?: unknown }) =>
    defineCell(args),
}));
vi.mock("../executors/shared.js", () => ({ reportApproved: () => undefined }));
// Who may make a cell live (founder, 7 Dec 2026): the approver's standing in
// the reviewed space, switched per test.
const notLive = { value: null as null | { error: string; code: string } };
vi.mock("../../../services/cells/cell-live-authority.js", () => ({
  cellLiveRefusal: async () =>
    notLive.value ? { ok: false, status: 403, ...notLive.value } : null,
}));
// A pod-wide cell is approved only by a pod admin (surfaces review M1): the
// approver's standing is the one read this test switches.
const podAdmin = { value: true };
vi.mock("../../../utils/workspace-role.js", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("../../../utils/workspace-role.js")
  >()),
  isPodAdmin: async () => podAdmin.value,
}));

// The executor only does: select(status).from(proposals).where(...)  [no limit]
// and update(proposals).set(...).where(...).
vi.mock("@synap/database", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@synap/database")>()),
  db: {
    // The proposal door's one statement (`WITH … UPDATE`).
    $with: () => ({ as: () => ({}) }),
    with() {
      return this;
    },
    select: () => ({ from: () => ({ where: async () => [] }) }),
    update: () => ({ set: () => ({ where: async () => undefined }) }),
  },
  proposals: { __table: "proposals" },
  eq: () => ({}),
}));
// PARTIAL mock, deliberately. A total `() => ({...})` replacement is the
// documented trap here: `executors/cell.ts` later imported `CONTENT_KINDS`
// from this module and all three tests died with "No CONTENT_KINDS export is
// defined on the mock" — the test broke on a NEW SOURCE IMPORT it had no
// opinion about. `importOriginal` keeps every real export and overrides only
// what this test actually needs.
vi.mock("@synap/database/schema", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@synap/database/schema")>()),
  ProposalStatus: { APPROVED: "approved" },
}));

const { registerCellExecutors } = await import("../executors/cell.js");
const { proposalExecRegistry } = await import("../execution-registry.js");

registerCellExecutors();
const executor = proposalExecRegistry.resolveExact("cell/define");

const run = async (args: {
  proposalWorkspaceId: string | null;
  payloadWorkspaceId?: string | null;
  /** Extra payload fields (e.g. `reads`). */
  payload?: Record<string, unknown>;
}) => {
  if (!executor) throw new Error("cell/define executor not registered");
  await executor.execute({
    proposal: {
      id: "p1",
      targetType: "cell",
      targetId: "c1",
      proposalType: "define",
      workspaceId: args.proposalWorkspaceId,
      sessionId: null,
      projectId: null,
      agentUserId: "agent-1",
      sourceMessageId: null,
      data: {
        data: {
          name: "MyCell",
          rendererSource: "export default () => null",
          ...("payloadWorkspaceId" in args
            ? { workspaceId: args.payloadWorkspaceId }
            : {}),
          ...args.payload,
        },
      },
    },
    payload: null,
    userId: "reviewer",
    input: { proposalId: "p1" },
    ctx: {} as never,
    deps: { db: {}, emitProposalReviewed: () => undefined } as never,
  });
  const call = defineCell.mock.calls[0];
  if (!call) throw new Error("defineCell was never called");
  return call[0];
};

beforeEach(() => {
  defineCell.mockClear();
  podAdmin.value = true;
  notLive.value = null;
});

describe("cell/define approval: only an owner or admin makes it live", () => {
  it("an approver who may not make the cell live is refused before any write", async () => {
    notLive.value = {
      code: "CELL_LIVE_REQUIRES_ADMIN",
      error:
        "Only an owner or admin of this space can make a cell version live.",
    };
    await expect(run({ proposalWorkspaceId: "ws-reviewed" })).rejects.toThrow(
      /owner or admin/
    );
    expect(defineCell).not.toHaveBeenCalled();
  });
});

describe("cell/define approval scope", () => {
  // NOTE (bite-check, measured): this first case passes under the OLD `??`
  // chain too — `null ?? proposal.workspaceId` falls through, so a payload
  // `null` could never force pod-global. It is kept as a REGRESSION pin on the
  // fall-through, not as proof of the fix. The two cases below are the ones
  // that go red on the old code, and they are the reachable defect: the
  // payload REDIRECTING the cell to a scope no reviewer approved.
  it("does not let a payload `workspaceId: null` widen the reviewed scope", async () => {
    const call = await run({
      proposalWorkspaceId: "ws-reviewed",
      payloadWorkspaceId: null,
    });
    expect(call.workspaceId).toBe("ws-reviewed");
  });

  it("IGNORES a payload naming a DIFFERENT workspace", async () => {
    const call = await run({
      proposalWorkspaceId: "ws-reviewed",
      payloadWorkspaceId: "ws-somewhere-else",
    });
    expect(call.workspaceId).toBe("ws-reviewed");
  });

  it("still materializes pod-wide when the PROPOSAL itself is pod-wide", async () => {
    const call = await run({
      proposalWorkspaceId: null,
      payloadWorkspaceId: "ws-payload",
    });
    expect(call.workspaceId).toBeNull();
  });

  it("refuses a pod-wide proposal approved by someone who is not a pod admin: nothing defined", async () => {
    podAdmin.value = false;
    await expect(
      run({ proposalWorkspaceId: null, payloadWorkspaceId: null })
    ).rejects.toThrow(/pod admin/);
    expect(defineCell).not.toHaveBeenCalled();
  });
});

// FX-5 (side-effects review 7201a122, R-C2): what approval installs reads no
// more than what review ran. Review runs a candidate with the reads its
// payload declares, and NOTHING when it declares none (frame-read.pglite
// "a candidate that declares NO reads reads nothing"); approval used to store
// NULL there, which a stored cell reads as "undeclared: every ceiling op".
describe("cell/define approval reads: what review showed", () => {
  it("a payload that declares no reads (absent or null) is stored as [] (reads nothing), never null", async () => {
    for (const payload of [{}, { reads: null }]) {
      defineCell.mockClear();
      const call = await run({ proposalWorkspaceId: "ws-reviewed", payload });
      expect(call.reads, JSON.stringify(payload)).toEqual([]);
    }
  });

  it("a payload that declares reads is stored as declared", async () => {
    const reads = [{ op: "entities.list", params: { profileSlug: "deal" } }];
    const call = await run({
      proposalWorkspaceId: "ws-reviewed",
      payload: { reads },
    });
    expect(call.reads).toEqual(reads);
  });
});
