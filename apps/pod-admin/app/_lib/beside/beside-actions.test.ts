/**
 * The beside host's wiring, without a browser (`createBesideActions`, the
 * same code `BesideHost` runs with the real window): the address it writes
 * with replaceState, the opener it remembers, and where focus goes back.
 *
 * Not covered here: that `BesideHost` passes the real `window.history`,
 * `document.activeElement` and `requestAnimationFrame` (`BROWSER` in
 * `beside-host.tsx`), and that Next keeps `useSearchParams` in step with
 * replaceState. Those need a browser.
 */
import { describe, expect, it } from "vitest";
import {
  createBesideActions,
  type BesideWindow,
  type FocusTarget,
} from "./beside-actions";

const ID = "44444444-4444-4444-8444-444444444444";
const ID2 = "55555555-5555-4555-8555-555555555555";

function element(name: string) {
  const el = {
    name,
    isConnected: true,
    focused: 0,
    focus() {
      el.focused += 1;
    },
  };
  return el;
}

function fakeWindow(start = "/home?tab=a") {
  let href = start;
  const replaced: string[] = [];
  const page = element("main");
  let active: FocusTarget | null = null;
  let fallbackAsked = 0;
  const pending: Array<() => void> = [];
  const win: BesideWindow = {
    href: () => href,
    replace: (next) => {
      replaced.push(next);
      href = next;
    },
    activeElement: () => active,
    wide: () => true,
    pageFallback: () => {
      fallbackAsked += 1;
      return page;
    },
    later: (run) => void pending.push(run),
  };
  return {
    win,
    replaced,
    page,
    setActive: (el: FocusTarget | null) => {
      active = el;
    },
    flush: () => pending.splice(0).forEach((run) => run()),
    fallbackAsked: () => fallbackAsked,
    href: () => href,
  };
}

describe("open writes the address in place (replaceState), one slot", () => {
  it("an open writes ?beside= and keeps the page's own parameters", () => {
    const w = fakeWindow();
    const actions = createBesideActions(w.win, () => true);
    expect(actions.open("session", ID)).toBe(true);
    expect(w.replaced).toEqual([`/home?tab=a&beside=session%3A${ID}`]);
  });

  it("a second open replaces the first, never stacks", () => {
    const w = fakeWindow();
    const actions = createBesideActions(w.win, () => true);
    actions.open("session", ID);
    actions.open("entity", ID2);
    const params = new URL(w.href(), "http://x").searchParams;
    expect(params.getAll("beside")).toEqual([`entity:${ID2}`]);
  });

  it("switched off, narrow or a kind that opens as a page: nothing is written", () => {
    const off = fakeWindow();
    expect(createBesideActions(off.win, () => false).open("session", ID)).toBe(
      false
    );
    expect(off.replaced).toEqual([]);
    const doc = fakeWindow();
    expect(createBesideActions(doc.win, () => true).open("document", ID)).toBe(
      false
    );
    expect(doc.replaced).toEqual([]);
    const narrow = fakeWindow();
    narrow.win.wide = () => false;
    expect(
      createBesideActions(narrow.win, () => true).open("session", ID)
    ).toBe(false);
    expect(narrow.replaced).toEqual([]);
  });

  it("a document opens beside when asked, and only then", () => {
    const w = fakeWindow();
    const actions = createBesideActions(w.win, () => true);
    expect(actions.open("document", ID)).toBe(false);
    expect(w.replaced).toEqual([]);
    expect(actions.open("document", ID, true)).toBe(true);
    expect(w.replaced).toEqual([`/home?tab=a&beside=document%3A${ID}`]);
  });

  it("the switch is read at the moment of the open: turned back on, the next open goes beside", () => {
    const w = fakeWindow();
    let on = false;
    const actions = createBesideActions(w.win, () => on);
    expect(actions.open("track", ID)).toBe(false);
    on = true;
    expect(actions.open("track", ID)).toBe(true);
  });
});

describe("focus: to the panel when the person opened it, back to the opener on close", () => {
  it("the panel takes focus once per open", () => {
    const w = fakeWindow();
    const actions = createBesideActions(w.win, () => true);
    expect(actions.consumeFocus()).toBe(false);
    actions.open("session", ID);
    expect(actions.consumeFocus()).toBe(true);
    expect(actions.consumeFocus()).toBe(false);
  });

  it("close clears the address and gives focus back to the opener (the frame a page asked from)", () => {
    const w = fakeWindow();
    const frame = element("iframe");
    w.setActive(frame);
    const actions = createBesideActions(w.win, () => true);
    actions.open("session", ID);
    w.setActive(element("panel-heading"));
    actions.close();
    expect(w.href()).toBe("/home?tab=a");
    w.flush();
    expect(frame.focused).toBe(1);
    // The page was not made focusable: the opener was still there.
    expect(w.fallbackAsked()).toBe(0);
  });

  it("an open from inside the panel keeps the FIRST opener", () => {
    const w = fakeWindow();
    const row = element("row");
    w.setActive(row);
    const actions = createBesideActions(w.win, () => true);
    actions.open("session", ID);
    w.setActive(element("frame-in-panel"));
    actions.open("entity", ID2);
    actions.close();
    w.flush();
    expect(row.focused).toBe(1);
  });

  it("an opener that left the page: focus goes to the page itself", () => {
    const w = fakeWindow();
    const gone = element("gone");
    w.setActive(gone);
    const actions = createBesideActions(w.win, () => true);
    actions.open("session", ID);
    gone.isConnected = false;
    actions.close();
    w.flush();
    expect(gone.focused).toBe(0);
    expect(w.fallbackAsked()).toBe(1);
    expect(w.page.focused).toBe(1);
  });
});
