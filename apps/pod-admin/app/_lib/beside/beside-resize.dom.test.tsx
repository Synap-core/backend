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
import type { BesideKind } from "./beside-model";
import { BESIDE_WIDTH_KEY, besideWidthSlot } from "./beside-width-model";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const ID = "44444444-4444-4444-8444-444444444444";
const noop = () => {};
let root: Root | null = null;
let host: HTMLElement;

function mount(overlay = false, kind: BesideKind = "session") {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => {
    root!.render(
      <BesidePanel
        target={{ kind, id: ID }}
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

  // React's pointer props listen to the native event TYPE; a MouseEvent of
  // that type carries clientX and button (jsdom has no PointerEvent).
  const pointer = (type: string, clientX: number, button = 0) =>
    act(() => {
      sep().dispatchEvent(
        new MouseEvent(type, {
          bubbles: true,
          cancelable: true,
          clientX,
          button,
        })
      );
    });

  it("a drag to the left widens the panel and remembers the width", () => {
    mount();
    // Rules out handlers that read the wrong direction or never commit.
    pointer("pointerdown", 1000);
    pointer("pointermove", 900);
    expect(aside().style.width).toBe("470px");
    pointer("pointerup", 900);
    expect(aside().style.width).toBe("470px");
    expect(window.localStorage.getItem(BESIDE_WIDTH_KEY)).toBe("470");
  });

  it("a cancelled drag goes back to its start and remembers nothing", () => {
    mount();
    // Rules out committing a cancel's clientX (often 0: the widest width).
    pointer("pointerdown", 1000);
    pointer("pointermove", 900);
    pointer("pointercancel", 0);
    expect(aside().style.width).toBe("370px");
    expect(window.localStorage.getItem(BESIDE_WIDTH_KEY)).toBeNull();
    // And the drag is over: a later move changes nothing.
    pointer("pointermove", 700);
    expect(aside().style.width).toBe("370px");
  });

  it("a right-click starts no drag", () => {
    mount();
    // Rules out a drag the context menu leaves armed.
    pointer("pointerdown", 1000, 2);
    pointer("pointermove", 800);
    expect(aside().style.width).toBe("370px");
  });

  it("a narrower window shrinks the panel; a wider one gives its width back", () => {
    window.localStorage.setItem(BESIDE_WIDTH_KEY, "800");
    mount();
    expect(aside().style.width).toBe("800px");
    // Rules out a clamp that permanently loses the person's choice.
    const resize = (w: number) =>
      act(() => {
        Object.defineProperty(window, "innerWidth", {
          value: w,
          configurable: true,
        });
        window.dispatchEvent(new Event("resize"));
      });
    resize(1000);
    expect(aside().style.width).toBe("600px");
    resize(1500);
    expect(aside().style.width).toBe("800px");
  });

  it("an overlay panel keeps its fixed width and has no handle", () => {
    window.localStorage.setItem(BESIDE_WIDTH_KEY, "500");
    mount(true);
    // Rules out resizing where the panel floats over the page.
    expect(sep()).toBeNull();
    expect(aside().style.width).toBe("370px");
  });

  it("a document's history is a rail, whatever another panel's width; Widen is remembered", () => {
    window.localStorage.setItem(BESIDE_WIDTH_KEY, "800");
    mount(false, "time");
    expect(aside().style.width).toBe("320px");
    const widen = () =>
      host.querySelector<HTMLButtonElement>("[data-beside-widen]")!;
    const before = widen().getAttribute("aria-label");
    act(() => widen().click());
    expect(aside().style.width).toBe("520px");
    expect(widen().getAttribute("aria-label")).not.toBe(before);
    expect(window.localStorage.getItem(besideWidthSlot("time").key)).toBe(
      "520"
    );
    expect(window.localStorage.getItem(BESIDE_WIDTH_KEY)).toBe("800");
    act(() => widen().click());
    expect(aside().style.width).toBe("320px");
  });

  it("only the history has Widen, and never over the page", () => {
    mount();
    expect(host.querySelector("[data-beside-widen]")).toBeNull();
    act(() => root?.unmount());
    host.remove();
    mount(true, "time");
    expect(host.querySelector("[data-beside-widen]")).toBeNull();
    expect(aside().style.width).toBe("320px");
  });
});
