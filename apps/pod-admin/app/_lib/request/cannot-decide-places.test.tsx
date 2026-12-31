/**
 * The places beside the request's own page that offer a decision, for a person
 * the pod says may not decide: a Review row held out of Approve all, and the
 * toast that offers Resume after a stopped approval. Each says the ONE
 * sentence (`cannot-decide.tsx`) and draws no button that can only be refused.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { setAmbientCatalogLocale } from "@synap-core/types/i18n";

const SALES = "99999999-9999-4999-8999-999999999999";
const { read } = vi.hoisted(() => ({
  read: { get: {} as Record<string, unknown> },
}));

vi.mock("next/navigation", () => ({
  usePathname: () => "/review",
  useRouter: () => ({ replace() {}, push() {} }),
  useSearchParams: () => new URLSearchParams(""),
}));
vi.mock("../presence/use-approve", () => ({
  useApproveProposal: () => ({ mutate() {}, isPending: false }),
}));
vi.mock("../../proposal/[id]/use-proposal-decision", () => ({
  useProposalDecision: () => ({
    approve() {},
    reject() {},
    approving: false,
    rejecting: false,
    busy: false,
  }),
}));
vi.mock("../../../lib/trpc", () => ({
  trpc: {
    useUtils: () => ({}),
    proposals: { get: { useQuery: () => ({ refetch() {}, ...read.get }) } },
    workspaces: {
      list: {
        useQuery: () => ({
          data: [{ id: "99999999-9999-4999-8999-999999999999", name: "Sales" }],
        }),
      },
    },
  },
}));

import { ResumeButton } from "../approval-progress/approval-progress-toast";
import { GateCard } from "../object/views/work-section";
import { ReviewListRow } from "../../(admin)/review/_lib/review-list-row";
import {
  reviewRows,
  type ProposalFacts,
  type ReviewSignal,
} from "../../(admin)/review/_lib/review-rows";

const text = (html: string) =>
  html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");

describe("a Review row this person may not decide", () => {
  const row = (over: Partial<ProposalFacts>) => {
    const signal: ReviewSignal = {
      id: "one",
      kind: "proposal-cluster",
      title: "Update Q4 plan",
      count: 1,
      groupKey: null,
      ageBucket: "recent",
      repeatCount: 1,
      occurredAt: "2026-12-07T10:00:00.000Z",
      category: "governance",
      class: "objectWork",
      target: { kind: "proposal", id: "p" },
      proposalIds: ["p"],
    };
    const facts: ProposalFacts = {
      id: "p",
      proposalType: "update",
      targetType: "document",
      targetId: "66666666-6666-4666-8666-666666666666",
      targetName: "Q4 plan",
      revisionHistory: [],
      class: "objectWork",
      revertable: true,
      workspaceId: SALES,
      viewerCanReview: true,
      ...over,
    };
    return renderToStaticMarkup(
      <ReviewListRow
        row={reviewRows([signal], new Map([["p", facts]]))[0]!}
        active={false}
        selectable
        selected={false}
        onToggle={() => {}}
        onOpen={() => {}}
        onApprove={() => {}}
        approving={false}
      />
    );
  };

  it("says who can, and offers no Approve", () => {
    const html = row({
      viewerCanReview: false,
      viewerCanReviewReason: "not-authorized: requires admin",
    });
    expect(text(html)).toContain(
      "You can’t decide this request. An admin of Sales can."
    );
    expect(html).not.toContain(">Approve<");
  });

  it("filed in a session, or about one: the role alone is not promised", () => {
    for (const over of [
      { sessionId: "77777777-7777-4777-8777-777777777777" },
      { targetType: "focus_session" },
    ])
      expect(
        text(
          row({
            viewerCanReview: false,
            viewerCanReviewReason: "not-authorized: requires admin",
            ...over,
          })
        )
      ).toContain("An admin of Sales who is in the job it belongs to can.");
  });

  it("CONTROL: one they may decide keeps Approve and says none of it", () => {
    const html = row({});
    expect(html).toContain(">Approve<");
    expect(text(html)).not.toContain("can’t decide");
  });
});

describe("a process step's gate", () => {
  const gate = (canReview: boolean) =>
    renderToStaticMarkup(
      <GateCard
        stageName="Draft"
        proposalId="66666666-6666-4666-8666-666666666666"
        canReview={canReview}
        onDecided={() => {}}
      />
    );

  it("not theirs: says so, no button, and the step leads to its request", () => {
    const html = gate(false);
    expect(text(html)).toContain("You can’t decide this request.");
    expect(html).not.toContain("<button");
    expect(html).toContain("/proposal/66666666-6666-4666-8666-666666666666");
  });

  it("CONTROL: theirs has Approve and Send back, and says none of it", () => {
    const html = gate(true);
    expect(html.match(/<button/g)).toHaveLength(2);
    expect(text(html)).not.toContain("can’t decide");
  });
});

describe("Resume, on the toast of a stopped approval", () => {
  beforeEach(() => {
    read.get = {};
  });
  const toast = () =>
    renderToStaticMarkup(<ResumeButton proposalId="p" onStarted={() => {}} />);

  it("someone who may decide: Resume", () => {
    read.get = { data: { viewerCanReview: true } };
    expect(text(toast())).toContain("Resume");
  });

  it("someone who may not: why, and no button", () => {
    read.get = {
      data: { viewerCanReview: false, viewerCanReviewReason: "session-only" },
    };
    const html = toast();
    expect(text(html)).toContain(
      "You can’t decide this because you aren’t part of the job it was filed in."
    );
    expect(html).not.toContain("<button");
  });

  it("speaks French, though a toast is outside the language provider", () => {
    setAmbientCatalogLocale("fr");
    try {
      read.get = {
        data: { viewerCanReview: false, viewerCanReviewReason: "session-only" },
      };
      expect(text(toast())).toContain(
        "Vous ne pouvez pas décider de cela, car vous ne participez pas au travail dans lequel la demande a été déposée."
      );
      read.get = { isError: true };
      expect(text(toast())).toContain("Synap n’a pas pu vérifier");
    } finally {
      setAmbientCatalogLocale("en");
    }
  });

  it("a read that failed says that, never that they may not", () => {
    read.get = { isError: true };
    const html = toast();
    expect(text(html)).toContain("could not check whether you can decide this");
    expect(text(html)).not.toContain("can’t decide");
    expect(text(html)).not.toContain("Resume");
  });
});
