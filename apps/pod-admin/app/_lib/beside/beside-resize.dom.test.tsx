// @vitest-environment jsdom
/**
 * The beside panel's drag handle, in a real DOM: a key on the separator
 * widens the panel's own width and the width is remembered.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";

vi.mock("next/navigation", () => ({
  usePathname: () => "/home",
  useRouter: () => ({ replace() {}, push() {} }),
  useSearchParams: () => new URLSearchParams(),
}));

import { BesidePanel } from "./beside-panel-view";
import { BESIDE_WIDTH_KEY } from "./beside-width-model";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const ID = "44444444-4444-4444-8444-444444444444";
const noop = () => {};
let root: Root | null = null;
let host: HTMLElement;

function mount(overlay = false) {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => {
    root!.render(
      <BesidePanel
        target={{ kind: "session", id: ID }}
        placement="shell"
        overlay={overlay}
        on
        canSwitchOff
        onClose={noop}
        onOpenPage={noop}
        onCopyLink={noop}
        onToggle={noop}
      >
        <p>BODY</p>
      </BesidePanel>
    );
  });
}

beforeEach(() => {
  window.localStorage.clear();
  Object.defineProperty(window, "innerWidth", {
    value: 1500,
    configurable: true,
  });
});
afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = null;
});

const aside = () => host.querySelector("aside") as HTMLElement;
const sep = () => host.querySelector('[role="separator"]') as HTMLElement;
const press = (key: string) =>
  act(() => {
    sep().dispatchEvent(
      new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true })
    );
  });

describe("the beside panel's resize handle", () => {
  it("starts at the default width, as a labelled vertical separator", () => {
    mount();
    expect(aside().style.width).toBe("370px");
    expect(sep().getAttribute("aria-orientation")).toBe("vertical");
    expect(sep().getAttribute("aria-valuenow")).toBe("370");
    expect(sep().getAttribute("aria-valuemin")).toBe("320");
    expect(sep().getAttribute("aria-valuemax")).toBe("900");
    expect(sep().getAttribute("aria-label")).toBeTruthy();
  });

  it("ArrowLeft widens the aside and stores the width", () => {
    mount();
    press("ArrowLeft");
    // Rules out a handle that changes only its aria value, or never persists.
    expect(aside().style.width).toBe("386px");
    expect(sep().getAttribute("aria-valuenow")).toBe("386");
    expect(window.localStorage.getItem(BESIDE_WIDTH_KEY)).toBe("386");
  });

  it("double-click resets to the default", () => {
    window.localStorage.setItem(BESIDE_WIDTH_KEY, "500");
    mount();
    expect(aside().style.width).toBe("500px");
    act(() => {
      sep().dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    });
    expect(aside().style.width).toBe("370px");
    expect(window.localStorage.getItem(BESIDE_WIDTH_KEY)).toBe("370");
  });

  it("the handle stays on the edge while the content scrolls", () => {
    mount();
    // Rules out a handle inside the scrolling column (it would scroll away
    // with a long body) and an aside that scrolls itself (same, one level up).
    const scroller = host.querySelector("[data-beside-scroll]") as HTMLElement;
    expect(scroller).not.toBeNull();
    expect(scroller.textContent).toContain("BODY");
    expect(scroller.contains(sep())).toBe(false);
    expect(sep().parentElement).toBe(aside());
    expect(aside().className).not.toMatch(/overflow-y-auto/);
    expect(scroller.className).toMatch(/overflow-y-auto/);
  });

  it("an overlay panel keeps its fixed width and has no handle", () => {
    window.localStorage.setItem(BESIDE_WIDTH_KEY, "500");
    mount(true);
    // Rules out resizing where the panel floats over the page.
    expect(sep()).toBeNull();
    expect(aside().style.width).toBe("370px");
  });
});
