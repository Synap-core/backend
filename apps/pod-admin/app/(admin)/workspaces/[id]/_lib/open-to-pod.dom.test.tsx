// @vitest-environment jsdom
/**
 * The "Open to everyone on this pod" control in a real DOM, tRPC stubbed:
 * opening names the space and asks first, closing is direct, the pod's own
 * spaces never show it. Nothing here reaches a pod.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { catalogProblems } from "@synap-core/types/i18n";

const h = vi.hoisted(() => ({
  sent: [] as unknown[],
  invalidated: 0,
  answer: { status: "updated" } as unknown,
}));

vi.mock("../../../../../lib/trpc", () => ({
  trpc: {
    useUtils: () => ({
      workspaces: {
        adminGet: { invalidate: async () => void (h.invalidated += 1) },
      },
    }),
    workspaces: {
      setPodVisibility: {
        useMutation: () => ({
          isPending: false,
          mutateAsync: async (input: unknown) => {
            h.sent.push(input);
            return h.answer;
          },
        }),
      },
    },
  },
}));

import { OpenToPod } from "./open-to-pod";
import { OPEN_TO_POD_CATALOGS } from "./open-to-pod-copy";

const { en } = OPEN_TO_POD_CATALOGS;

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;
window.matchMedia ??= ((query: string) => ({
  matches: false,
  media: query,
  onchange: null,
  addListener() {},
  removeListener() {},
  addEventListener() {},
  removeEventListener() {},
  dispatchEvent: () => false,
})) as unknown as typeof window.matchMedia;
globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
} as unknown as typeof ResizeObserver;

let root: Root | null = null;
function mount(settings: Record<string, unknown>) {
  const host = document.createElement("div");
  document.body.appendChild(host);
  act(() => {
    root = createRoot(host);
    root.render(<OpenToPod ws={{ id: "w1", name: "Studio", settings }} />);
  });
}
afterEach(() => {
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = "";
  h.sent = [];
  h.invalidated = 0;
  h.answer = { status: "updated" };
});

const text = () => document.body.textContent ?? "";
const toggle = () =>
  document.querySelector<HTMLInputElement>('input[role="switch"]')!;
const button = (label: string) =>
  [...document.querySelectorAll<HTMLButtonElement>("button")].find(
    (b) => b.textContent === label
  )!;
const press = (el: HTMLElement) =>
  act(async () => {
    el.click();
  });

describe("open to everyone on this pod", () => {
  it("a closed space: opening asks first, naming it, and sends nothing until confirmed", async () => {
    mount({});
    expect(toggle().checked).toBe(false);
    expect(toggle().getAttribute("aria-label")).toBe(
      "Open Studio to everyone on this pod"
    );
    await press(toggle());
    expect(text()).toContain("Open Studio to everyone on this pod?");
    expect(h.sent).toEqual([]);
    await press(button(en["open.confirm.no"]));
    expect(h.sent).toEqual([]);
    await press(toggle());
    await press(button(en["open.confirm.yes"]));
    expect(h.sent).toEqual([{ workspaceId: "w1", open: true }]);
    expect(h.invalidated).toBe(1);
  });

  it("an open space reads on, and closing is direct", async () => {
    mount({ workspaceVisibility: "pod_visible" });
    expect(toggle().checked).toBe(true);
    await press(toggle());
    expect(h.sent).toEqual([{ workspaceId: "w1", open: false }]);
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  });

  it("says what closing does not do", () => {
    mount({});
    expect(text()).toContain("does not remove anyone already in it");
  });

  it("the pod's own space does not show it", () => {
    mount({ systemSlug: "pod-admin" });
    expect(toggle()).toBeNull();
  });

  it("a private or link-shared space shows why, with no switch", () => {
    mount({ workspaceVisibility: "private" });
    expect(toggle()).toBeNull();
    expect(text()).toContain(en["open.locked"]);
  });

  it("both catalogs are complete", () => {
    expect(catalogProblems(OPEN_TO_POD_CATALOGS)).toEqual([]);
  });
});
