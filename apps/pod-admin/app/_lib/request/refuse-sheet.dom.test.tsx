// @vitest-environment jsdom
/**
 * The Reject sheet takes the place of the verb that opened it (dogfood, 17
 * Dec 2026: the focus fell to the page when it opened, and Esc did nothing).
 * Opened, it holds the focus; Esc keeps the request open, as "Keep it open"
 * does, but never while the refusal is being sent. Closed, the trigger takes
 * the focus back; and Approve's named confirm holds it on Cancel, as it
 * always said (HeroUI's Button never focused on `autoFocus`).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { setAmbientCatalogLocale } from "@synap-core/types/i18n";
import { AskChangeSheet, RefuseSheet, RefuseTrigger } from "./refuse-sheet";
import { ApproveConfirm } from "../../proposal/[id]/ApproveConfirm";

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

describe("the focus comes back, and an irreversible approve holds it on Cancel", () => {
  it("a trigger drawn with autoFocus takes the focus (Keep it open, Esc)", () => {
    act(() =>
      root!.render(
        <RefuseTrigger kind="proposal" autoFocus onPress={() => {}} />
      )
    );
    expect(document.activeElement?.getAttribute("data-refuse-trigger")).toBe(
      "refuse"
    );
  });

  it("without it, it takes nothing", () => {
    act(() =>
      root!.render(<RefuseTrigger kind="proposal" onPress={() => {}} />)
    );
    expect(document.activeElement).toBe(document.body);
  });

  it("Approve's named confirm: Cancel holds the focus, Enter never confirms by accident", () => {
    act(() =>
      root!.render(
        <ApproveConfirm
          verb="Approve"
          undo={{
            tone: "warning" as never,
            label: "Can't be undone",
            sentence: "It sends an email.",
          }}
          loading={false}
          disabled={false}
          onConfirm={() => {}}
          onCancel={() => {}}
        />
      )
    );
    expect(document.activeElement?.hasAttribute("data-approve-cancel")).toBe(
      true
    );
  });
});

describe("Ask for a change", () => {
  const type = (value: string) => {
    const field = host.querySelector("textarea")!;
    act(() => {
      Object.getOwnPropertyDescriptor(
        HTMLTextAreaElement.prototype,
        "value"
      )!.set!.call(field, value);
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
  };
  const send = () =>
    [...host.querySelectorAll("button")].find(
      (b) => b.textContent === "Send back"
    )!;

  it("sends the person's words, says what it does, and sends nothing without words", () => {
    const onSend = vi.fn();
    const onCancel = vi.fn();
    act(() =>
      root!.render(
        <AskChangeSheet
          busy={false}
          pending={false}
          onSend={onSend}
          onCancel={onCancel}
        />
      )
    );
    expect(document.activeElement).toBe(host.querySelector("textarea"));
    expect(host.textContent).toContain("This request closes");
    expect(send().disabled).toBe(true);
    type("  Keep the old phone number  ");
    act(() => send().click());
    expect(onSend.mock.calls).toEqual([["Keep the old phone number"]]);
    escape(host.querySelector("textarea")!);
    expect(onCancel).toHaveBeenCalledTimes(1);
  });
});
