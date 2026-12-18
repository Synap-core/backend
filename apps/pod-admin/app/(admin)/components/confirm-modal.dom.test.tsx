// @vitest-environment jsdom
/**
 * The confirm keeps the keyboard's place (dogfood, 18 Dec 2026, Make
 * release): while the request runs the pressed confirm stays focusable and
 * says it is busy (a disabled button under the focus dropped it to the page,
 * where Esc no longer reached the dialog), a press meanwhile sends nothing,
 * and a refusal that closes the confirm hands the focus to Cancel.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { ConfirmModal } from "./confirm-modal";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
beforeEach(() => {
  const host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = "";
});

function draw(props: { isPending?: boolean; isConfirmDisabled?: boolean }) {
  const onConfirm = vi.fn();
  act(() =>
    root!.render(
      <ConfirmModal
        isOpen
        onClose={() => {}}
        onConfirm={onConfirm}
        title="Make release 3"
        consequence="It stays."
        confirmLabel="Make release"
        confirmColor="primary"
        {...props}
      />
    )
  );
  return onConfirm;
}

const confirm = () =>
  document.querySelector<HTMLButtonElement>("button[data-confirm]")!;
const cancel = () =>
  [...document.querySelectorAll<HTMLButtonElement>("button")].find(
    (b) => b.textContent === "Cancel"
  )!;

describe("the confirm and the keyboard", () => {
  it("while it runs: busy, never disabled, and a second press sends nothing", () => {
    const onConfirm = draw({ isPending: true });
    expect(confirm().hasAttribute("disabled")).toBe(false);
    expect(confirm().getAttribute("aria-busy")).toBe("true");
    act(() => confirm().click());
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it("refused (the confirm closes under the focus): Cancel takes it", () => {
    draw({});
    act(() => confirm().focus());
    draw({ isConfirmDisabled: true });
    expect(document.activeElement).toBe(cancel());
  });
});
