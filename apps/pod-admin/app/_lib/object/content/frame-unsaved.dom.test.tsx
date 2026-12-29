// @vitest-environment jsdom
/**
 * Leaving a page whose frame holds changes the pod does not have:
 *  - nothing held, a link is the browser's own;
 *  - held, the link waits, and goes on by itself once the frame says saved;
 *  - a save that does not come, or is refused, asks first; Stay stays, Leave
 *    goes;
 *  - Back waits the same way, where the browser lets a page hold it;
 *  - a page opened by code waits the same way;
 *  - closing the page is the browser's question;
 *  - another window cannot hold anybody, nor let anybody go.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { FrameUnsavedGuard, LEAVE_WAIT_MS } from "./frame-unsaved";
import { leaveBy } from "./leave-holds";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const FRAME = { postMessage() {} };
let root: Root;
let link: HTMLAnchorElement;
/** Links the browser was left to follow. */
let followed: string[];

const follow = (e: Event) => {
  if (!e.defaultPrevented)
    followed.push((e.target as Element).closest("a")!.pathname);
  e.preventDefault();
};

let navigation: EventTarget & { traverseTo: ReturnType<typeof vi.fn> };

beforeEach(() => {
  vi.useFakeTimers();
  followed = [];
  navigation = Object.assign(new EventTarget(), { traverseTo: vi.fn() });
  vi.stubGlobal("navigation", navigation);
  document.addEventListener("click", follow);
  link = document.createElement("a");
  link.href = "/goals";
  document.body.append(link);
  const host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  act(() => root.render(<FrameUnsavedGuard frame={() => FRAME as never} />));
});
afterEach(() => {
  act(() => root.unmount());
  document.removeEventListener("click", follow);
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function say(state: string, source: unknown = FRAME) {
  const event = new MessageEvent("message", {
    data: { type: "synap:unsaved", state },
    origin: "null",
  });
  Object.defineProperty(event, "source", { value: source });
  act(() => {
    window.dispatchEvent(event);
  });
}
const click = () => act(() => link.click());
const wait = (ms: number) => act(() => vi.advanceTimersByTime(ms));
const leave = () =>
  document.querySelector<HTMLButtonElement>("button[data-confirm]");

describe("leaving with changes the pod does not have", () => {
  it("nothing held: the link is the browser's own", () => {
    click();
    expect(followed).toEqual(["/goals"]);
  });

  it("a save on its way: the link waits for it, then goes on by itself", () => {
    say("saving");
    click();
    expect(followed).toEqual([]);
    expect(leave()).toBeNull();
    say("saved");
    expect(followed).toEqual(["/goals"]);
  });

  it("a save that does not come is asked about; Leave goes", () => {
    say("saving");
    click();
    wait(LEAVE_WAIT_MS);
    expect(leave()).not.toBeNull();
    expect(followed).toEqual([]);
    act(() => leave()!.click());
    expect(followed).toEqual(["/goals"]);
  });

  it("refused: asked at once; Stay stays, and a later save takes nobody away", () => {
    say("stuck");
    click();
    expect(leave()).not.toBeNull();
    const stay = [...document.querySelectorAll("button")].find(
      (b) => b.textContent === "Stay"
    )!;
    act(() => stay.click());
    say("saved");
    wait(LEAVE_WAIT_MS * 2);
    expect(followed).toEqual([]);
  });

  it("Back waits the same way", () => {
    const back = () => {
      const e = Object.assign(new Event("navigate", { cancelable: true }), {
        navigationType: "traverse",
        destination: { key: "before" },
      });
      act(() => {
        navigation.dispatchEvent(e);
      });
      return e.defaultPrevented;
    };
    expect(back()).toBe(false);
    say("saving");
    expect(back()).toBe(true);
    expect(navigation.traverseTo).not.toHaveBeenCalled();
    say("saved");
    expect(navigation.traverseTo).toHaveBeenCalledWith("before");
  });

  it("a page opened by code waits the same way, and only while the frame is there", () => {
    const go = vi.fn();
    act(() => leaveBy(go));
    expect(go).toHaveBeenCalledTimes(1);
    say("saving");
    act(() => leaveBy(go));
    expect(go).toHaveBeenCalledTimes(1);
    say("saved");
    expect(go).toHaveBeenCalledTimes(2);
    say("stuck");
    act(() => root.render(null));
    act(() => leaveBy(go));
    expect(go).toHaveBeenCalledTimes(3);
  });

  it("closing the page is the browser's question, only while something is held", () => {
    const close = () => {
      const e = new Event("beforeunload", { cancelable: true });
      window.dispatchEvent(e);
      return e.defaultPrevented;
    };
    expect(close()).toBe(false);
    say("saving");
    expect(close()).toBe(true);
  });

  it("another window holds nobody, and lets nobody go", () => {
    say("saving", window);
    click();
    expect(followed).toEqual(["/goals"]);
    say("saving");
    click();
    say("saved", window);
    expect(followed).toEqual(["/goals"]);
  });
});
