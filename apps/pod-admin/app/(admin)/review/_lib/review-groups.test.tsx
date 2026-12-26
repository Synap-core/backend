/**
 * Review grouped by the decision each item asks (founder B-1, 27 Oct 2026),
 * RENDERED (react-dom/server; pod-admin's vitest runs in node). Asserts what
 * the reader sees: the packages in their fixed order, each in its own layout
 * with its one action, and the Work grouping naming each row's package.
 */
import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { ReviewLayout } from "@synap-core/types/proposals/review-package";
import {
  defaultReviewLayout,
  type ReviewGroupBy,
} from "@synap-core/types/proposals/review-package";
import { ReviewGroups, type ReviewGroupActions } from "./review-groups";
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

const AGENT = { kind: "agent" as const, id: "agent-1", label: "Claude Code" };

function cluster(
  id: string,
  session: string,
  over: Partial<ReviewSignal> = {}
): ReviewSignal {
  return {
    id,
    kind: "proposal-cluster",
    title: `Title ${id}`,
    count: 1,
    groupKey: `session:${session}`,
    sessionTitle: `Session ${session}`,
    ageBucket: "recent",
    repeatCount: 1,
    occurredAt: "2026-10-27T10:00:00.000Z",
    category: "governance",
    class: "objectWork",
    target: { kind: "proposal", id: `${id}-p` },
    proposalIds: [`${id}-p`],
    by: AGENT,
    ...over,
  };
}

const facts = new Map<string, ProposalFacts>(
  (
    [
      ["book-1", "update", "focus_session"],
      ["book-2", "update", "focus_session"],
      ["hand-1", "assign_agent", "focus_session"],
      ["hand-2", "assign_agent", "focus_session"],
      ["know-1", "import.graph", "entity"],
      ["rule-1", "update", "skill"],
    ] as const
  ).map(([id, proposalType, targetType]) => [
    `${id}-p`,
    {
      id: `${id}-p`,
      proposalType,
      targetType,
      // Named, its revision read, ordinary and undoable: the sweep takes it.
      targetName: `Item ${id}`,
      viewerCanReview: true,
      revisionHistory: [],
      class: "objectWork",
      revertable: true,
    },
  ])
);

const rows = reviewRows(
  [
    cluster("book-1", "s1"),
    cluster("hand-1", "s2"),
    cluster("know-1", "s1"),
    cluster("book-2", "s2"),
    cluster("rule-1", "s1"),
    cluster("hand-2", "s3"),
  ],
  facts
);

const actions: ReviewGroupActions = {
  renderRow: (row, opts) => (
    <div key={row.key} data-test-row={row.key}>
      {opts?.showPackage ? `[${row.package}] ` : ""}
      {row.title}
    </div>
  ),
  open: () => {},
  keep: () => {},
  confirmKeep: () => {},
  busy: false,
  renderInline: (row) => <div data-test-inline={row.key} />,
  alwaysForAgent: () => {},
};

function render(
  groupBy: ReviewGroupBy,
  layoutOf: (
    pkg: Parameters<typeof defaultReviewLayout>[0]
  ) => ReviewLayout = defaultReviewLayout
): string {
  return renderToStaticMarkup(
    <ReviewGroups
      rows={rows}
      groupBy={groupBy}
      layoutOf={layoutOf}
      onLayout={() => {}}
      actions={actions}
    />
  );
}

describe("Group by Package", () => {
  const html = render("package");

  it("draws the packages in the FIXED order, stakes first", () => {
    const order = [
      "How things work",
      "Hand-offs",
      "Knowledge",
      "Bookkeeping",
    ].map((name) => html.indexOf(`>${name}<`));
    expect(order.every((i) => i >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    // No empty package is drawn.
    expect(html).not.toContain(">Questions<");
  });

  it("each package says how many wait", () => {
    expect(html).toContain("2 waiting");
  });

  it("How things work reads the picked change beside its list", () => {
    expect(html).toContain('data-test-inline="rule-1"');
  });

  it("Hand-offs: one block per agent, Allow all and Always for this agent", () => {
    expect(html).toContain("Claude Code takes 2");
    expect(html).toContain("Allow all 2");
    expect(html).toContain("Always for this agent");
    expect(html).toContain("Session s2");
    expect(html).toContain("Session s3");
  });

  it("Knowledge is a gallery and Bookkeeping folds per session, each with Keep all", () => {
    expect(html).toContain('data-row-id="know-1"');
    expect(html).toContain("Keep all 2");
    expect(html).toContain("See them");
    // Folded: the bookkeeping rows themselves are not drawn until opened.
    expect(html).not.toContain('data-test-row="book-1"');
  });

  // Finding cf73140d: at 420 px the folded row cut the session name to one
  // letter: the name was `flex-1 truncate` in a wrapping row, so it shrank to
  // ~0 before the count and two buttons wrapped. The row is now the canonical
  // ResourceRow `wrap`: the name may take two lines and, below `sm`, the
  // actions drop to their own line (`basis-full`). LIMIT: node renders no
  // layout; this pins the anatomy that gives the name its width, and the
  // 420 px rendering itself is a NEEDS-DOGFOOD check.
  it("Bookkeeping keeps the session name's width on a phone: actions drop below it", () => {
    const folded = html.slice(html.indexOf(">Bookkeeping<"));
    const name = /<span class="([^"]*)">Session s1<\/span>/.exec(folded);
    expect(name, "the folded session row names its session").not.toBeNull();
    expect(name![1]).not.toMatch(/\btruncate\b/);
    expect(name![1]).toMatch(/\bline-clamp-2\b/);
    const between = folded.slice(
      folded.indexOf(">Session s1<"),
      folded.indexOf("See them")
    );
    expect(between).toMatch(/class="[^"]*\bbasis-full\b[^"]*\bsm:basis-auto\b/);
  });

  it("a package switched to List draws its rows", () => {
    const list = render("package", () => "list");
    expect(list).toContain('data-test-row="book-1"');
    expect(list).toContain('data-test-row="know-1"');
  });
});

describe("Group by Work", () => {
  it("each session holds its rows, each naming its package", () => {
    const html = render("work");
    expect(html).toContain(">Session s1<");
    expect(html).toMatch(/data-test-row="book-1">\[bookkeeping\] /);
    expect(html).toMatch(/data-test-row="know-1">\[knowledge\] /);
    expect(html).toContain("Open session");
  });
});

/* Review round 2 (8a3cf0d7) must-fix 2: a group's "Approve all" read a rule
   of its own, not the session page's; a group of one said "Approve all 1".
   The one rule (decision d3bf0b7b) takes everything but an answer or a
   change no row names. */
describe("a group's Approve all is the session page's sweep", () => {
  function groupOf(over: Partial<ProposalFacts>, ids = ["w-1", "w-2", "w-3"]) {
    return reviewRows(
      ids.map((id) => cluster(id, "s9")),
      new Map(
        ids.map((id) => [
          `${id}-p`,
          {
            id: `${id}-p`,
            proposalType: "create",
            targetType: "track",
            targetName: `Goal ${id}`,
            viewerCanReview: true,
            revisionHistory: [],
            class: "objectWork",
            revertable: true,
            ...over,
          } satisfies ProposalFacts,
        ])
      )
    );
  }
  const work = (r: ReturnType<typeof groupOf>) =>
    renderToStaticMarkup(
      <ReviewGroups
        rows={r}
        groupBy="work"
        layoutOf={defaultReviewLayout}
        onLayout={() => {}}
        actions={actions}
      />
    );

  it("three ordinary requests: Approve all 3", () => {
    expect(work(groupOf({}))).toContain("Approve all 3");
  });

  it("three that can't be undone: Approve all 3, as the session page takes them", () => {
    expect(work(groupOf({ revertable: false }))).toContain("Approve all 3");
  });

  it("three whose change no row names: no Approve all", () => {
    expect(
      work(
        groupOf({
          proposalType: "update",
          targetType: "entity",
          targetName: null,
          data: { data: { properties: { session: "c70a1d86" } } },
        })
      )
    ).not.toContain("Approve");
  });

  it('a group of one says the verb alone, never "Approve all 1"', () => {
    const html = work(groupOf({}, ["w-1"]));
    expect(html).not.toContain("Approve all 1");
    expect(html).toContain(">Approve<");
  });
});
