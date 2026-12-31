/**
 * A Review row's MAIN door (founder, 7 Dec 2026: "the link to an update is a
 * link to the view with, inside of it, the update"). RENDERED
 * (react-dom/server): a row that stands for one request about one object is
 * a link to that object's page with the change named; its decision stays a
 * quick look beside it (the drawer), the batch and inline Approve unchanged.
 * Any other row opens its decision, as before.
 */
import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { ReviewListRow } from "./review-list-row";
import {
  reviewRows,
  type ProposalFacts,
  type ReviewSignal,
} from "./review-rows";

vi.mock("next/navigation", () => ({
  usePathname: () => "/review",
  useRouter: () => ({ replace() {}, push() {} }),
  useSearchParams: () => new URLSearchParams(""),
}));

const DOC = "66666666-6666-4666-8666-666666666666";

function cluster(id: string): ReviewSignal {
  return {
    id,
    kind: "proposal-cluster",
    title: `Title ${id}`,
    count: 1,
    groupKey: null,
    ageBucket: "recent",
    repeatCount: 1,
    occurredAt: "2026-12-07T10:00:00.000Z",
    category: "governance",
    class: "objectWork",
    target: { kind: "proposal", id: `${id}-p` },
    proposalIds: [`${id}-p`],
  };
}

function rowFor(id: string, over: Partial<ProposalFacts>) {
  const facts = new Map<string, ProposalFacts>([
    [
      `${id}-p`,
      {
        id: `${id}-p`,
        proposalType: "update",
        targetType: "document",
        targetId: DOC,
        viewerCanReview: true,
        ...over,
      },
    ],
  ]);
  return reviewRows([cluster(id)], facts)[0]!;
}

const render = (row: ReturnType<typeof rowFor>) =>
  renderToStaticMarkup(
    <ReviewListRow
      row={row}
      active={false}
      selectable
      selected={false}
      onToggle={() => {}}
      onOpen={() => {}}
      onApprove={() => {}}
      approving={false}
    />
  );

describe("a Review row's main door", () => {
  it("one request about one document: the row links to the document with the change, the decision a quick look", () => {
    const html = render(rowFor("doc", {}));
    const link = html.match(/<a\b[^>]*data-row-object=""[^>]*>/)?.[0] ?? "";
    expect(link).toContain(`href="/open/document/${DOC}?change=doc-p"`);
    expect(html).toContain('aria-label="Open Title doc on its page"');
    expect(html).toContain("data-row-quick-look");
    expect(html).toContain(">Quick look<");
    // The row is no longer a button that opens the decision.
    expect(html).not.toContain("Open the decision: Title doc");
  });

  it("a request about no object a page draws: the row opens its decision, as before", () => {
    const html = render(rowFor("pb", { targetType: "playbook" }));
    expect(html).not.toContain("data-row-object");
    expect(html).not.toContain("data-row-quick-look");
    expect(html).toContain('aria-label="Open the decision: Title pb"');
  });
});

/* Review round 2 (8a3cf0d7): a waiting request never said when it ends, and
   a row held out of Approve all never said why (the session page did). */
describe("a Review row says when it ends and why it is held", () => {
  const ordinary = {
    targetName: "Q4 plan",
    revisionHistory: [],
    class: "objectWork",
    revertable: true,
  };

  it('an ending request: "Ends <date> if nobody decides", from the pod\'s end', () => {
    const html = render(
      rowFor("ends", {
        ...ordinary,
        fate: { kind: "until_decided", endsAt: "2026-12-29T10:00:00.000Z" },
      })
    );
    expect(html).toMatch(
      /data-row-notes=""[^>]*>[^<]*Ends [^<]+ if nobody decides/
    );
  });

  it("one that can't be undone says so, as the session page marks it", () => {
    const html = render(rowFor("once", { ...ordinary, revertable: false }));
    expect(html).toMatch(/data-row-notes=""[^>]*>[^<]*Can’t be undone/);
  });

  it("anti-vacuity: an ordinary named one says neither, and offers Approve", () => {
    const html = render(rowFor("plain", ordinary));
    expect(html).not.toContain("data-row-notes");
    expect(html).toContain(">Approve<");
  });
});
