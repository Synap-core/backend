// @vitest-environment jsdom
/**
 * Home's pill in a real DOM: it opens the SAME ⌘K bar (`useCommandBar().open`)
 * and holds no results of its own.
 *
 * Rows, each ruling out a wrong outcome:
 *  - the first character typed opens the bar WITH those words and the pill
 *    keeps none (rules out "the words are typed twice, in the pill and in the
 *    panel");
 *  - Enter and the send button open the bar (rules out "Enter does nothing
 *    now that the inline rows are gone");
 *  - a click on the empty pill opens it empty (rules out "only typing opens");
 *  - nothing is drawn under the pill whatever is typed (rules out "the inline
 *    results are still there beside the panel");
 *  - a key that confirms a composition (accents, CJK) opens nothing.
 *
 * Stood in: the bar's controls (its own open, focus return and chord are
 * `command-bar/*.test.tsx`), the language.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";

import { en } from "./copy";

const bar = vi.hoisted(() => ({
  opened: [] as Array<string | undefined>,
  present: true,
}));

vi.mock("../command-bar/command-bar", () => ({
  useCommandBar: () =>
    bar.present
      ? {
          open: (q?: string) => void bar.opened.push(q),
          close() {},
          toggle() {},
        }
      : null,
}));
// The transcription door needs a pod and a query client; the pill only asks
// whether it may draw a microphone (the rule is `voice-door.dom.test.tsx`'s).
const door = vi.hoisted(() => ({ shown: false }));
vi.mock("../command-bar/voice-door", () => ({
  useVoiceDoor: () => ({ shown: door.shown, setup: false }),
}));
vi.mock("../../../lib/i18n/locale-provider", async () => {
  const { createT } = await import("@synap-core/types/i18n");
  return {
    useConsoleLocale: () => "en",
    useT: (catalogs: Parameters<typeof createT>[1]) => createT("en", catalogs),
  };
});

import { HomePill } from "./home-pill";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  door.shown = false;
  bar.opened.length = 0;
  bar.present = true;
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root.render(<HomePill />));
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

const pill = () => host.querySelector<HTMLInputElement>("input")!;
function type(words: string) {
  return act(async () => {
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value"
    )!.set!.call(pill(), words);
    pill().dispatchEvent(new Event("input", { bubbles: true }));
  });
}
function key(name: string, init: KeyboardEventInit = {}) {
  return act(async () => {
    pill().dispatchEvent(
      new KeyboardEvent("keydown", {
        key: name,
        bubbles: true,
        cancelable: true,
        ...init,
      })
    );
  });
}

describe("the pill opens the bar", () => {
  it("the first character opens it with the words, and the pill keeps none", async () => {
    await type("b");
    expect(bar.opened).toEqual(["b"]);
    expect(pill().value).toBe("");
  });

  it("Enter opens it", async () => {
    await key("Enter");
    expect(bar.opened).toEqual([undefined]);
  });

  it("the send button opens it", async () => {
    const send = host.querySelector<HTMLButtonElement>(
      `button[aria-label="${en["pill.send.search"]}"]`
    )!;
    await act(async () => send.click());
    expect(bar.opened).toEqual([undefined]);
  });

  it("a click on the empty pill opens it empty", async () => {
    await act(async () => pill().click());
    expect(bar.opened).toEqual([undefined]);
  });

  it("a key that confirms a composition opens nothing", async () => {
    await act(async () => {
      pill().dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "Enter",
          isComposing: true,
          bubbles: true,
          cancelable: true,
        })
      );
    });
    expect(bar.opened).toEqual([]);
  });

  it("draws no results of its own, whatever is typed", async () => {
    await type("build");
    expect(host.querySelector('[role="listbox"]')).toBeNull();
    expect(host.querySelector('[role="option"]')).toBeNull();
  });

  it("with no bar on the page (signed out) nothing throws", async () => {
    bar.present = false;
    await act(async () => root.render(<HomePill />));
    await type("b");
    await key("Enter");
    expect(bar.opened).toEqual([]);
  });
});

describe("the pill's microphone", () => {
  const mic = () =>
    host.querySelector<HTMLButtonElement>('[data-voice-control="start"]');

  it("is not drawn while the pod cannot write speech down", () => {
    expect(mic()).toBeNull();
  });

  it("is drawn beside send, labelled, once it can; send stays the only filled button", () => {
    door.shown = true;
    act(() => root.render(<HomePill />));
    expect(mic()).not.toBeNull();
    expect(mic()!.getAttribute("aria-label")).toBe("Dictate");
    const filled = Array.from(host.querySelectorAll("button")).filter((b) =>
      /\bbg-primary\b/.test(b.className)
    );
    expect(filled).toHaveLength(1);
    expect(filled[0]!.getAttribute("aria-label")).toBe(en["pill.send.search"]);
  });
});
