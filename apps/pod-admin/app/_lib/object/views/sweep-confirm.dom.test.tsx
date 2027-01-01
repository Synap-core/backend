// @vitest-environment jsdom
/**
 * The one "Approve all" confirm in a real DOM: it says what is taken, what
 * cannot be undone and what stays with why; it takes the focus on its
 * question; its button sends only when something can be sent.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { SweepRow } from "./proposed-sweep";
import { sweepConfirmOf, type SweepScopeInput } from "./sweep-confirm-model";

vi.mock("../../../../lib/trpc", () => ({
  trpc: { workspaces: { list: { useQuery: () => ({ data: undefined }) } } },
}));

import { SweepConfirmPanel } from "./sweep-confirm";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const row = (id: string, over: Partial<SweepRow> = {}): SweepRow => ({
  id,
  proposalType: "create",
  targetType: "document",
  targetName: `Doc ${id}`,
  data: {},
  createdAt: "2026-12-29T10:00:00.000Z",
  viewerCanReview: true,
  revisionHistory: [],
  class: "objectWork",
  revertable: true,
  ...over,
});

let host: HTMLDivElement;
let root: Root;
const onConfirm = vi.fn();
const onCancel = vi.fn();
beforeEach(() => {
  onConfirm.mockReset();
  onCancel.mockReset();
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

function draw(scope: SweepScopeInput, name: string | null = null) {
  act(() =>
    root.render(
      <SweepConfirmPanel
        confirm={sweepConfirmOf(scope, null)}
        name={name}
        onConfirm={onConfirm}
        onCancel={onCancel}
      />
    )
  );
}
const button = (label: string) =>
  [...host.querySelectorAll("button")].find((b) => b.textContent === label);

describe("SweepConfirmPanel", () => {
  it("says what is taken, what cannot be undone, and what stays with why", () => {
    draw(
      {
        requests: [
          row("a"),
          row("b"),
          row("old", { proposalType: "delete", revertable: false }),
          row("key", { class: "access" }),
        ],
        questions: 1,
        canWait: 3,
      },
      "Clean up the supplier list"
    );
    const heading = host.querySelector("h3")!;
    expect(heading.textContent).toBe(
      "Approve 3 from “Clean up the supplier list”?"
    );
    expect(document.activeElement).toBe(heading);
    expect(host.querySelector("[data-sweep-changes]")!.textContent).toContain(
      "Adds 2 documents"
    );
    expect(
      host.querySelector("[data-sweep-irreversible]")!.textContent
    ).toContain("Doc old");
    const stays = host.querySelector("[data-sweep-stays]")!.textContent!;
    expect(stays).toContain("5 things stay for you");
    expect(stays).toContain("It gives access, so you decide it alone.");
    expect(stays).toContain("1 question stops a job");
    expect(stays).toContain("3 questions can wait");
    act(() => button("Approve 3")!.click());
    expect(onConfirm).toHaveBeenCalledTimes(1);
  });

  it("counts the requests that will be filed in a project, and says nothing when none is", () => {
    const into = (id: string) =>
      ({
        filing: { status: "read", into: [{ id, name: id }], notThere: false },
      }) as Partial<SweepRow>;
    draw({ requests: [row("a", into("p1")), row("b", into("p1")), row("c")] });
    expect(host.querySelector("[data-filing-count]")!.textContent).toBe(
      "2 will be filed in a project: its members will be able to read them."
    );
    draw({ requests: [row("a", into("p1")), row("b", into("p2"))] });
    expect(host.textContent).toContain("2 will be filed in projects: their");
    draw({
      requests: [
        row("a", { filing: { status: "unknown" } } as Partial<SweepRow>),
      ],
    });
    expect(host.textContent).toContain(
      "Couldn’t check whether 1 of them will be filed in a project."
    );
    draw({ requests: [row("a"), row("b")] });
    expect(host.querySelector("[data-filing-count]")).toBeNull();
  });

  it("offers no approve when nothing can be taken, and still says why", () => {
    draw({ requests: [row("key", { class: "access" })] });
    expect(host.textContent).toContain(
      "Nothing here can be approved in one press."
    );
    expect(host.querySelector("[data-sweep-go]")).toBeNull();
    expect(host.textContent).toContain("It gives access");
    act(() => button("Cancel")!.click());
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it("caps a long list of what stays, and opens it whole", () => {
    draw({
      requests: [
        row("a"),
        ...Array.from({ length: 12 }, (_, i) =>
          row(`k${i}`, { class: "access" })
        ),
      ],
    });
    expect(host.textContent).not.toContain("Doc k11");
    act(() => button("Show all 12")!.click());
    expect(host.textContent).toContain("Doc k11");
  });
});
