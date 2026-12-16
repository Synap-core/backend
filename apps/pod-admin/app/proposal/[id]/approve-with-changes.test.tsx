/**
 * Review 0d30741a: "Approve with your changes" returned silently when the
 * page had not read the revision it drew: a press that did nothing. It is
 * refused, and said.
 */
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  receipts: [] as unknown[],
  revised: [] as unknown[],
}));

vi.mock("../../../lib/trpc", () => ({
  trpc: {
    useUtils: () => ({ proposals: { approvalProgress: { invalidate() {} } } }),
    proposals: {
      reject: { useMutation: () => ({ mutate() {}, isPending: false }) },
      revise: {
        useMutation: () => ({
          mutate: (input: unknown) => h.revised.push(input),
          isPending: false,
        }),
      },
    },
  },
}));
vi.mock("../../_lib/presence/use-approve", () => ({
  useApproveProposal: () => ({ mutate() {}, isPending: false }),
}));
vi.mock("../../_lib/approval-progress/approval-progress-toast", () => ({
  showApprovalProgressToast: () => undefined,
}));
vi.mock("../../_lib/receipt/decision-receipt-toast", () => ({
  showDecisionReceipt: (receipt: unknown) => h.receipts.push(receipt),
}));

import { useProposalDecision } from "./use-proposal-decision";

function Probe({ revision }: { revision: number | undefined }) {
  const decision = useProposalDecision("p-1", () => undefined, {
    expectedRevision: revision,
  });
  decision.approveWithChanges({ query: "edited" });
  return null;
}

describe("Approve with your changes", () => {
  it("without the revision the page drew: refused and said, never silent", () => {
    h.receipts.length = 0;
    h.revised.length = 0;
    renderToStaticMarkup(<Probe revision={undefined} />);
    expect(h.revised).toEqual([]);
    expect(h.receipts).toHaveLength(1);
    expect(h.receipts[0]).toMatchObject({ tone: "danger" });
  });

  it("with it: the change goes onto that revision first", () => {
    h.receipts.length = 0;
    h.revised.length = 0;
    renderToStaticMarkup(<Probe revision={3} />);
    expect(h.revised).toEqual([
      {
        proposalId: "p-1",
        data: { parameterEdits: { query: "edited" } },
        expectedRevision: 3,
      },
    ]);
    expect(h.receipts).toEqual([]);
  });
});
