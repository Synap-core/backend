// @vitest-environment jsdom
/**
 * A board change decided shape by shape, on the board (plan b24e4f1a, Track
 * 1 slice 2): "Choose shapes" is folded until pressed (a keyboard-reachable
 * button that says whether it is open), then lists the request's shapes,
 * each with Leave out / Put back through the pod's per-item doors
 * (`proposals.rejectItem` / `restoreItem`, ref = the shape id). A left-out
 * shape is struck AND says so in words; the count follows.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { setAmbientCatalogLocale } from "@synap-core/types/i18n";

const { calls, mutation } = vi.hoisted(() => ({
  calls: { reject: [] as unknown[], restore: [] as unknown[] },
  /** The per-item doors still answering (the pod has not answered yet). */
  mutation: { pending: false },
}));

const loaded = (data: unknown) => ({
  data,
  isLoading: false,
  isFetching: false,
  error: null,
  isError: false,
});

vi.mock("../../../lib/trpc", () => ({
  trpc: {
    useUtils: () => ({ proposals: { invalidate() {} } }),
    // Not a drawn board here: the page's own words stand in for the frame.
    views: { get: { useQuery: () => loaded({ view: { type: "list" } }) } },
    proposals: {
      list: {
        useQuery: () => loaded({ items: [], pagination: { hasMore: false } }),
      },
      rejectItem: {
        useMutation: () => ({
          mutate: (input: unknown, o?: { onSuccess?: () => void }) => {
            calls.reject.push(input);
            o?.onSuccess?.();
          },
          isPending: mutation.pending,
        }),
      },
      restoreItem: {
        useMutation: () => ({
          mutate: (input: unknown, o?: { onSuccess?: () => void }) => {
            calls.restore.push(input);
            o?.onSuccess?.();
          },
          isPending: mutation.pending,
        }),
      },
    },
  },
}));
vi.mock("../../_lib/object/content/rendered-object", () => ({
  RenderedObject: () => null,
}));

import { ProposedBoardRendered } from "./ProposedBoardRendered";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const VIEW = "77777777-7777-4777-8777-777777777777";

function request(
  update: Array<Record<string, unknown>>,
  dispositions?: Record<string, unknown>
) {
  return {
    id: "req-1",
    proposalType: "update_shapes",
    targetType: "whiteboard",
    targetId: "doc-1",
    data: {
      targetType: "whiteboard",
      changeType: "update_shapes",
      data: { viewId: VIEW, update },
      ...(dispositions ? { dispositions } : {}),
    },
  };
}

const TWO = [
  { shapeId: "shape:a", x: 10, y: 20 },
  { shapeId: "shape:b", w: 300, props: { text: "Launch plan" } },
];

let root: Root | null = null;
let host: HTMLElement;
beforeEach(() => {
  setAmbientCatalogLocale("en");
  calls.reject.length = 0;
  calls.restore.length = 0;
  mutation.pending = false;
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = "";
});

function mount(p: ReturnType<typeof request>, leaveOut = true) {
  act(() =>
    root!.render(
      <ProposedBoardRendered proposal={p} leaveOut={leaveOut}>
        {null}
      </ProposedBoardRendered>
    )
  );
}

const toggle = () =>
  host.querySelector<HTMLButtonElement>("[data-board-shapes-toggle]");
const row = (ref: string) =>
  host.querySelector<HTMLElement>(`[data-board-shape="${ref}"]`);
const verb = (ref: string) =>
  row(ref)?.querySelector<HTMLButtonElement>("[data-verb]") ?? null;

describe("Choose shapes: leave a shape out of a board change", () => {
  it("is folded until pressed, and says how many shapes will change", () => {
    mount(request(TWO));
    expect(toggle()?.textContent).toContain(
      "Choose shapes · 2 of 2 will change"
    );
    expect(toggle()?.getAttribute("aria-expanded")).toBe("false");
    expect(row("shape:a")).toBeNull();
    act(() => toggle()!.click());
    expect(toggle()?.getAttribute("aria-expanded")).toBe("true");
    expect(row("shape:a")?.textContent).toContain("Shape 1: moved");
    expect(row("shape:b")?.textContent).toContain(
      "“Launch plan”: resized, restyled"
    );
  });

  it("Leave out writes the shape's ref through rejectItem; the row says it, in words", () => {
    mount(request(TWO));
    act(() => toggle()!.click());
    expect(verb("shape:b")?.getAttribute("data-verb")).toBe("leave-out");
    act(() => verb("shape:b")!.click());
    expect(calls.reject).toEqual([{ proposalId: "req-1", itemRef: "shape:b" }]);
    expect(row("shape:b")?.hasAttribute("data-left-out")).toBe(true);
    expect(row("shape:b")?.textContent).toContain("Left out, stays as it is");
    expect(verb("shape:b")?.getAttribute("data-verb")).toBe("put-back");
    expect(toggle()?.textContent).toContain("1 of 2 will change");
  });

  it("a shape the pod already holds left out reads so, and Put back restores it", () => {
    mount(request(TWO, { "shape:a": { status: "reject" } }));
    act(() => toggle()!.click());
    expect(row("shape:a")?.hasAttribute("data-left-out")).toBe(true);
    expect(toggle()?.textContent).toContain("1 of 2 will change");
    act(() => verb("shape:a")!.click());
    expect(calls.restore).toEqual([
      { proposalId: "req-1", itemRef: "shape:a" },
    ]);
    expect(row("shape:a")?.hasAttribute("data-left-out")).toBe(false);
  });

  it("every shape left out: says, before the bar, that approving changes nothing", () => {
    mount(request(TWO));
    expect(host.querySelector("[data-board-shapes-none]")).toBeNull();
    mount(
      request(TWO, {
        "shape:a": { status: "reject" },
        "shape:b": { status: "reject" },
      })
    );
    expect(toggle()?.getAttribute("aria-expanded")).toBe("false");
    expect(host.querySelector("[data-board-shapes-none]")?.textContent).toBe(
      "Every shape is left out: approving changes nothing on the board."
    );
  });

  it("while the pod answers, the pressed verb stays focusable: the keyboard keeps its place", () => {
    mount(request(TWO));
    act(() => toggle()!.click());
    verb("shape:b")!.focus();
    act(() => verb("shape:b")!.click());
    // The pod has not answered yet: the row's verb is busy, never disabled
    // (a disabled button under the focus drops it to the page).
    mutation.pending = true;
    mount(request(TWO)); // drawn again, the list still open
    expect(verb("shape:b")?.hasAttribute("disabled")).toBe(false);
    expect(verb("shape:b")?.getAttribute("aria-busy")).toBe("true");
    // A second press while it answers sends nothing.
    act(() => verb("shape:b")!.click());
    expect(calls.reject).toHaveLength(1);
    expect(calls.restore).toHaveLength(0);
  });

  it("not offered: one shape (decide it whole), or a reader who cannot decide", () => {
    mount(request([TWO[0]!]));
    expect(toggle()).toBeNull();
    mount(request(TWO), false);
    expect(toggle()).toBeNull();
  });
});
