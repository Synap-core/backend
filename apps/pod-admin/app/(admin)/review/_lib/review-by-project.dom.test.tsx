// @vitest-environment jsdom
/**
 * Review grouped by Project, and the page's "Approve everything", RENDERED
 * and pressed in a real DOM: one section per project (name, count, oldest
 * age, a link to the project), "No project" last, a project the viewer cannot
 * read never named; "Approve everything" shows from two eligible things,
 * stays out of the way below that, and ONE press hands the confirm every row
 * in scope, so it counts what goes and what stays (the confirm itself: `sweep-confirm-model.test.ts`).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { defaultReviewLayout } from "@synap-core/types/proposals/review-package";
import {
  ReviewGroups,
  type ReviewGroupActions,
  type SweepScope,
} from "./review-groups";
import { sweepScopeOf } from "./sweep-scope";
import {
  staysCount,
  sweepConfirmOf,
} from "../../../_lib/object/views/sweep-confirm-model";
import type { SweepRow } from "../../../_lib/object/views/proposed-sweep";
import {
  reviewRows,
  type ProposalFacts,
  type ReviewRow,
  type ReviewSignal,
} from "./review-rows";

vi.mock("next/link", () => ({
  default: ({
    href,
    children,
  }: {
    href: string;
    children: import("react").ReactNode;
  }) => <a href={href}>{children}</a>,
}));
vi.mock("next/navigation", () => ({
  usePathname: () => "/review",
  useRouter: () => ({ replace() {}, push() {} }),
  useSearchParams: () => new URLSearchParams(""),
}));

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

function cluster(id: string, over: Partial<ReviewSignal> = {}): ReviewSignal {
  return {
    id,
    kind: "proposal-cluster",
    title: `Title ${id}`,
    count: 1,
    groupKey: null,
    ageBucket: "recent",
    repeatCount: 1,
    occurredAt: "2026-12-20T10:00:00.000Z",
    category: "governance",
    class: "objectWork",
    package: "data-changes",
    target: { kind: "proposal", id: `${id}-p` },
    proposalIds: [`${id}-p`],
    ...over,
  } as ReviewSignal;
}

function fact(id: string, over: Partial<ProposalFacts> = {}): ProposalFacts {
  return {
    id: `${id}-p`,
    proposalType: "create",
    targetType: "track",
    targetName: `Goal ${id}`,
    viewerCanReview: true,
    revisionHistory: [],
    class: "objectWork",
    revertable: true,
    ...over,
  };
}

const ALPHA = "11111111-1111-4111-8111-111111111111";
const SECRET = "22222222-2222-4222-8222-222222222222";

const FACTS = new Map(
  ["a", "b", "c", "d", "q"].map((id) => [`${id}-p`, fact(id)])
);
FACTS.set(
  "q-p",
  fact("q", {
    proposalType: "capture.graph",
    targetType: "entity",
    data: {
      source: "markdown",
      sourceDocumentIds: ["d1"],
      reimport: { files: 13 },
      operations: [],
    },
  })
);

const ROWS = reviewRows(
  [
    cluster("a", { sessionProjectId: ALPHA }),
    cluster("b", { sessionProjectId: ALPHA }),
    cluster("c", {
      sessionProjectId: SECRET,
      occurredAt: "2026-12-01T10:00:00.000Z",
    }),
    cluster("d"),
    cluster("q", { sessionProjectId: ALPHA }),
  ],
  FACTS
);

const calls: Array<{ rows: ReviewRow[]; scope: SweepScope }> = [];
const actions: ReviewGroupActions = {
  renderRow: (row) => <div key={row.key} data-test-row={row.key} />,
  open: () => {},
  keep: () => {},
  confirmKeep: (rows, scope) => calls.push({ rows, scope }),
  busy: false,
  renderInline: () => null,
  alwaysForAgent: () => {},
};

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  calls.length = 0;
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

function draw(
  rows: ReviewRow[],
  names: ReadonlyMap<string, string> | null = new Map([[ALPHA, "Alpha"]]),
  groupBy: "project" | "package" = "project"
) {
  act(() =>
    root.render(
      <ReviewGroups
        rows={rows}
        groupBy={groupBy}
        layoutOf={defaultReviewLayout}
        onLayout={() => {}}
        actions={actions}
        projectNames={names}
      />
    )
  );
}

/** What the page's confirm reads from the rows a press hands it. */
const confirmOf = (rows: readonly ReviewRow[]) => {
  const c = sweepConfirmOf(
    sweepScopeOf(rows, [...FACTS.values()] as unknown as SweepRow[]),
    null
  );
  return { ids: c.plan.sweep.map((r) => r.id), stays: staysCount(c) };
};

const buttons = () =>
  [...host.querySelectorAll("button")].map((b) => b.textContent ?? "");
const press = (label: string) => {
  const b = [...host.querySelectorAll("button")].find((x) =>
    (x.textContent ?? "").includes(label)
  );
  expect(b, `a button reading "${label}"`).toBeDefined();
  act(() => b!.click());
};

describe("Group by Project", () => {
  it("one section per project, the unnamed-by-viewer one anonymous, No project last", () => {
    draw(ROWS);
    const titles = [...host.querySelectorAll("h2, h3")].map(
      (h) => h.textContent
    );
    expect(titles).toEqual(["Alpha", "Another project", "No project"]);
    // Never the id or a name the viewer's read does not hold.
    expect(host.textContent).not.toContain(SECRET);
    // Count and oldest age.
    expect(host.textContent).toContain("3 waiting");
    expect(host.textContent).toMatch(/1 waiting · oldest /);
  });

  it("links the project it names, and none it cannot", () => {
    draw(ROWS);
    const doors = [...host.querySelectorAll("a")].map((a) =>
      a.getAttribute("href")
    );
    expect(doors.some((h) => h?.includes(ALPHA))).toBe(true);
    expect(doors.some((h) => h?.includes(SECRET))).toBe(false);
  });

  it("each section has its own Approve all, over the rows the sweep takes", () => {
    draw(ROWS);
    // Alpha: a, b taken (q needs an answer), so "Approve 2".
    press("Approve 2");
    expect(calls).toHaveLength(1);
    // The whole section goes to the confirm, so it can say what stays.
    expect(calls[0]!.rows.map((r) => r.key)).toEqual(["a", "b", "q"]);
    const c = confirmOf(calls[0]!.rows);
    expect([...c.ids].sort()).toEqual(["a-p", "b-p"]);
    expect(c.stays).toBe(1);
    expect(calls[0]!.scope).toEqual({
      kind: "project",
      name: "Alpha",
      none: false,
    });
  });

  it("lists what the button takes before what needs an answer", () => {
    // The pod sends the question first (newest); the page still opens on
    // what can be approved, each half in the pod's order.
    const byKey = new Map(ROWS.map((r) => [r.key, r]));
    draw(["q", "b", "a"].map((k) => byKey.get(k)!));
    expect(
      [...host.querySelectorAll("[data-test-row]")].map((e) =>
        e.getAttribute("data-test-row")
      )
    ).toEqual(["b", "a", "q"]);
  });

  it("names nothing while the projects read has not answered", () => {
    draw(ROWS, null);
    expect(host.textContent).not.toContain("Alpha");
    expect(host.textContent).toContain("Another project");
  });
});

describe("Approve everything", () => {
  it("is at the top when two things are eligible, and one press asks ONCE, for every eligible row, saying what stays", () => {
    draw(ROWS, undefined, "package");
    expect(
      buttons().filter((b) => b.includes("Approve everything"))
    ).toHaveLength(1);
    expect(host.querySelector("[data-approve-everything]")).toBe(
      host.firstElementChild
    );
    press("Approve everything (4)");
    expect(calls).toHaveLength(1);
    expect(calls[0]!.scope).toEqual({ kind: "all" });
    expect(calls[0]!.rows.map((r) => r.key).sort()).toEqual([
      "a",
      "b",
      "c",
      "d",
      "q",
    ]);
    const c = confirmOf(calls[0]!.rows);
    expect([...c.ids].sort()).toEqual(["a-p", "b-p", "c-p", "d-p"]);
    expect(c.stays).toBe(1);
  });

  it("is not drawn under two eligible things", () => {
    draw(
      ROWS.filter((r) => r.key === "a" || r.key === "q"),
      undefined,
      "package"
    );
    expect(host.textContent).not.toContain("Approve everything");
  });

  it("covers only the rows it is handed (the filter and the session filter narrow them first)", () => {
    draw(
      ROWS.filter((r) => r.key !== "d"),
      undefined,
      "package"
    );
    press("Approve everything (3)");
    expect([...confirmOf(calls[0]!.rows).ids].sort()).toEqual([
      "a-p",
      "b-p",
      "c-p",
    ]);
  });
});
