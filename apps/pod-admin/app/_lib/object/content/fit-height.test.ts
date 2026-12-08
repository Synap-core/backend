import { describe, expect, it, vi } from "vitest";
import {
  FIT_FRAME_MAX_HEIGHT,
  FIT_PAGE,
  FIT_HEIGHT_SCRIPT,
  fitHeightFrom,
  withFitHeight,
} from "./fit-height";

/** Run the in-frame script against a fake document of `height` px. */
function runInFrame(height: { root: number; body: number }) {
  const posted: unknown[] = [];
  const observers: Array<() => void> = [];
  const listeners: Record<string, () => void> = {};
  const doc = {
    documentElement: { getBoundingClientRect: () => ({ height: height.root }) },
    body: {
      get scrollHeight() {
        return height.body;
      },
    },
    addEventListener: (name: string, fn: () => void) => {
      listeners[`doc:${name}`] = fn;
    },
  };
  const win = {
    parent: { postMessage: vi.fn((m: unknown) => posted.push(m)) },
    addEventListener: (name: string, fn: () => void) => {
      listeners[`win:${name}`] = fn;
    },
  };
  class FakeObserver {
    constructor(fn: () => void) {
      observers.push(fn);
    }
    observe() {}
  }
  new Function("window", "document", "ResizeObserver", FIT_HEIGHT_SCRIPT)(
    win,
    doc,
    FakeObserver
  );
  return { posted, observers, listeners };
}

describe("the in-frame half: the page says its own height", () => {
  it("posts the page's height as the frame protocol's synap:resize on load", () => {
    const { posted, listeners } = runInFrame({ root: 118.4, body: 100 });
    listeners["win:load"]!();
    expect(posted).toEqual([{ type: "synap:resize", height: 119 }]);
  });

  it("posts again only when the height moved, on a change of size", () => {
    const height = { root: 120, body: 0 };
    const { posted, observers, listeners } = runInFrame(height);
    listeners["win:load"]!();
    observers[0]!();
    height.root = 300;
    observers[0]!();
    expect(posted.map((m) => (m as { height: number }).height)).toEqual([
      120, 300,
    ]);
  });

  it("goes in front of the page, after a leading doctype", () => {
    const page = "<!DOCTYPE html><html><body>card</body></html>";
    const out = withFitHeight(page);
    expect(out.startsWith("<!DOCTYPE html><script>")).toBe(true);
    expect(out.endsWith("<html><body>card</body></html>")).toBe(true);
    expect(out.match(/<\/script/gi)).toHaveLength(1);
  });
});

describe("the host half: a height only from its own frame, capped", () => {
  const frame = { name: "the card's frame" };
  const resize = (height: unknown) => ({ type: "synap:resize", height });

  it("takes its own frame's height, rounded up", () => {
    expect(
      fitHeightFrom(
        { source: frame, origin: "null", data: resize(121.2) },
        frame
      )
    ).toBe(122);
  });

  it("caps a tall page: the rest scrolls inside the frame", () => {
    expect(
      fitHeightFrom(
        { source: frame, origin: "null", data: resize(5000) },
        frame
      )
    ).toBe(FIT_FRAME_MAX_HEIGHT);
  });

  it("a page a record opens on grows to its whole height, up to the page cap (not a card's)", () => {
    const at = (h: number) =>
      fitHeightFrom(
        { source: frame, origin: "null", data: resize(h) },
        frame,
        FIT_PAGE.max
      );
    expect(at(2400)).toBe(2400);
    expect(at(FIT_PAGE.max + 500)).toBe(FIT_PAGE.max);
    expect(FIT_PAGE.max).toBeGreaterThan(FIT_FRAME_MAX_HEIGHT);
  });

  it("ignores another window, another origin, another message and a bad height", () => {
    const ok = { source: frame, origin: "null", data: resize(200) };
    expect(fitHeightFrom({ ...ok, source: {} }, frame)).toBeNull();
    expect(
      fitHeightFrom({ ...ok, origin: "https://x.test" }, frame)
    ).toBeNull();
    expect(
      fitHeightFrom({ ...ok, data: { type: "synap:query" } }, frame)
    ).toBeNull();
    expect(fitHeightFrom({ ...ok, data: resize(-4) }, frame)).toBeNull();
    expect(fitHeightFrom({ ...ok, data: resize("tall") }, frame)).toBeNull();
    expect(fitHeightFrom(ok, null)).toBeNull();
  });
});
