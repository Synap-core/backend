// @vitest-environment jsdom
/**
 * Review 0d30741a: after Approve on the object, the pressed button
 * unmounted and keyboard focus was lost. Decided here, the decided line
 * takes it, the LINE itself, never its Undo (review 8a3cf0d7: a second
 * Enter would undo the decision at once); Undo is the next Tab stop.
 * Reached by a link, it takes nothing (the reader did not just act).
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";

vi.mock("next/link", () => ({
  default: ({ children }: { children: unknown }) => children,
}));
vi.mock("../../../lib/trpc", () => ({ trpc: {} }));
vi.mock("../../(admin)/components/side-nav-role", () => ({
  useConsoleRole: () => "admin",
}));
vi.mock("../../_lib/receipt/decision-receipt-toast", () => ({
  showReceipt: () => undefined,
  useUndoDecision: () => ({ undo: async () => undefined, pending: false }),
}));

import { DecidedLine } from "./ProposedFrame";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
afterEach(() => {
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = "";
});

function mount(takeFocus: boolean, undo: boolean) {
  const host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  act(() =>
    root!.render(
      <DecidedLine
        view={{ mark: "approved", words: "Approved by you", undo, rule: null }}
        proposalId="p-1"
        decidedAt={new Date()}
        open={null}
        takeFocus={takeFocus}
        onUndone={() => undefined}
      />
    )
  );
}

describe("the decided line after a decision made here", () => {
  it("takes the focus on the line, never on its Undo", () => {
    mount(true, true);
    const focused = document.activeElement as HTMLElement | null;
    expect(focused?.hasAttribute("data-decided-line")).toBe(true);
    expect(focused?.getAttribute("data-verb")).not.toBe("undo");
    // Undo is still there, one Tab away.
    expect(focused?.querySelector('[data-verb="undo"]')).not.toBeNull();
    // Focused, it is not a live region too (said once).
    expect(focused?.getAttribute("aria-live")).toBeNull();
  });

  it("with no Undo, the line itself takes it", () => {
    mount(true, false);
    expect(
      (document.activeElement as HTMLElement | null)?.hasAttribute(
        "data-decided-line"
      )
    ).toBe(true);
  });

  it("reached by a link, it takes nothing", () => {
    mount(false, true);
    expect(document.activeElement).toBe(document.body);
  });
});
