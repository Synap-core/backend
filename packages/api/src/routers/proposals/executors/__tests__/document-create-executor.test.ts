/**
 * `document/create` approval returns the id the document was written under
 * (`primaryId`), like the document edit executors, so the review page can
 * name and open what an approval made. The id is the proposal's `targetId`.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const h = vi.hoisted(() => ({
  materialize: vi.fn(),
  updates: [] as unknown[],
}));

vi.mock(
  "../../../../services/proposals/materialize-approved-document.js",
  async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    materializeApprovedDocument: h.materialize,
  })
);
vi.mock("../../../../services/document-scope/document-scope.js", () => ({
  podDocumentScopeFloor: () => ({}),
  resolveDocumentScopeFields: async () => ({}),
}));
vi.mock("../../../../services/document-patch/apply-document-patch.js", () => ({
  applyApprovedDocumentPatch: vi.fn(),
}));
vi.mock("@synap/database", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@synap/database")>()),
  // The re-approval lookup (a page this proposal already wrote): none.
  db: {
    select: () => ({
      from: () => ({ where: () => ({ limit: async () => [] }) }),
    }),
  },
  proposals: { id: "id", status: "status" },
  documents: {
    id: "id",
    userId: "user_id",
    sourceProposalId: "source_proposal_id",
    deletedAt: "deleted_at",
  },
  eq: () => true,
  and: () => true,
  transitionProposal: async (_db: unknown, args: unknown) => {
    h.updates.push(args);
  },
}));
vi.mock("@synap/database/schema", () => ({
  ProposalStatus: { APPROVED: "approved" },
}));
vi.mock("../shared.js", () => ({
  reportApproved: vi.fn(),
  storedProposalFields: (p: { data: { data: Record<string, unknown> } }) =>
    p.data.data,
}));

import { registerDocumentExecutors } from "../document.js";
import { proposalExecRegistry } from "../../execution-registry.js";

registerDocumentExecutors();
const exec = proposalExecRegistry.resolve("document/create", "create")!;

const DOC_ID = "11111111-1111-4111-8111-111111111111";

beforeEach(() => {
  h.materialize.mockReset();
  h.updates = [];
});

describe("document/create executor", () => {
  it("writes the document under targetId and returns it as primaryId", async () => {
    h.materialize.mockResolvedValue({ id: DOC_ID });
    const emit = vi.fn();
    const result = await exec.execute({
      proposal: {
        targetType: "document",
        proposalType: "create",
        targetId: DOC_ID,
        workspaceId: "w1",
        data: { data: { id: DOC_ID, title: "Plan", content: "# Plan" } },
      },
      payload: {},
      userId: "approver",
      input: { proposalId: "p1" },
      deps: { emitProposalReviewed: emit },
    } as never);

    expect(h.materialize).toHaveBeenCalledWith(
      expect.objectContaining({ documentId: DOC_ID, title: "Plan" })
    );
    expect(result).toMatchObject({
      success: true,
      primaryId: DOC_ID,
      effect: { applied: "verified", ids: [DOC_ID], subject: "documents" },
    });
    expect(h.updates).toHaveLength(1);
  });

  // The writer refuses an agent's unfiled question definition only when it
  // knows whose words these are: the executor hands it the proposal's agent.
  // A person's proposal hands none, and neither does a key with no agent
  // identity, which files the PERSON as its "agent" (the Hub door gates as
  // `actingAgent ?? userId`): those are the person's own bytes.
  it("hands the writer the drafting agent, and none for a person's proposal", async () => {
    h.materialize.mockResolvedValue({ id: DOC_ID });
    const run = (agentUserId: string | null) =>
      exec.execute({
        proposal: {
          targetType: "document",
          proposalType: "create",
          targetId: DOC_ID,
          workspaceId: "w1",
          agentUserId,
          data: {
            data: {
              id: DOC_ID,
              title: "Plan",
              content: "# Plan",
              userId: "person-1",
            },
          },
        },
        payload: {},
        userId: "approver",
        input: { proposalId: "p1" },
        deps: { emitProposalReviewed: vi.fn() },
      } as never);
    await run("agent-1");
    await run(null);
    await run("person-1");
    expect(
      h.materialize.mock.calls.map((c) => c[0].draftedByAgentUserId)
    ).toEqual(["agent-1", null, null]);
  });
});
