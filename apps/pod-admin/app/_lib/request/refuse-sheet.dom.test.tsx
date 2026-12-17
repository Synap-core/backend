// @vitest-environment jsdom
/**
 * The Reject sheet takes the place of the verb that opened it (dogfood, 17
 * Dec 2026: the focus fell to the page when it opened, and Esc did nothing).
 * Opened, it holds the focus; Esc keeps the request open, as "Keep it open"
 * does, but never while the refusal is being sent.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { setAmbientCatalogLocale } from "@synap-core/types/i18n";
import { RefuseSheet } from "./refuse-sheet";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let host: HTMLElement;
beforeEach(() => {
  setAmbientCatalogLocale("en");
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = "";
});

function mount(pending: boolean, onCancel: () => void) {
  act(() =>
    root!.render(
      <RefuseSheet
        kind="proposal"
        busy={pending}
        pending={pending}
        onRefuse={() => {}}
        onCancel={onCancel}
      />
    )
  );
  return host.querySelector<HTMLElement>("[data-refuse-sheet]")!;
}

const escape = (el: Element) =>
  act(() => {
    el.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true })
    );
  });

describe("the Reject sheet and the keyboard", () => {
  it("opened, it holds the focus (never the page)", () => {
    const sheet = mount(false, () => {});
    expect(document.activeElement).toBe(sheet);
  });

  it("Esc keeps the request open, from anywhere in the sheet", () => {
    const onCancel = vi.fn();
    const sheet = mount(false, onCancel);
    escape(sheet.querySelector("textarea")!);
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it("Esc does nothing while the refusal is being sent", () => {
    const onCancel = vi.fn();
    const sheet = mount(true, onCancel);
    escape(sheet);
    expect(onCancel).not.toHaveBeenCalled();
  });
});
