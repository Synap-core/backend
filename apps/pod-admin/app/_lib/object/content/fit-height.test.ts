import { describe, expect, it, vi } from "vitest";
import {
  FIT_FRAME_INITIAL_HEIGHT,
  FIT_FRAME_MAX_HEIGHT,
  FIT_PAGE,
  FIT_HEIGHT_SCRIPT,
  fitHeightFrom,
  fitHeightStart,
  rememberFitHeight,
  withFitHeight,
} from "./fit-height";

/** A fake laid-out node: an element with its box, or a text run. */
type Style = Partial<
  Record<"paddingBottom" | "marginBottom" | "borderBottomWidth", string>
>;
interface FakeEl {
  nodeType: 1;
  tagName: string;
  box: { height: number; bottom: number };
  style: Style;
  childNodes: FakeNode[];
  children: FakeEl[];
  getBoundingClientRect: () => {
    width: number;
    height: number;
    bottom: number;
  };
}
interface FakeText {
  nodeType: 3;
  nodeValue: string;
  bottom: number;
}
type FakeNode = FakeEl | FakeText;

function el(
  tagName: string,
  box: { height: number; bottom: number },
  kids: FakeNode[] = [],
  style: Style = {}
): FakeEl {
  const node: FakeEl = {
    nodeType: 1,
    tagName,
    box,
    style,
    childNodes: kids,
    children: kids.filter((k): k is FakeEl => k.nodeType === 1),
    getBoundingClientRect: () => ({
      width: node.box.height > 0 ? 300 : 0,
      height: node.box.height,
      bottom: node.box.bottom,
    }),
  };
  return node;
}
const text = (nodeValue: string, bottom: number): FakeText => ({
  nodeType: 3,
  nodeValue,
  bottom,
});

/**
 * Run the in-frame script in a frame `viewport` px tall whose body is
 * `body`. The root and the body's scroll height are the frame's own height
 * (`html,body{height:100%}`), as a page styled that way lays out.
 */
function runInFrame(viewport: number, body: FakeEl) {
  const posted: unknown[] = [];
  const observers: Array<() => void> = [];
  const listeners: Record<string, () => void> = {};
  const doc = {
    documentElement: {
      getBoundingClientRect: () => ({ height: viewport }),
    },
    body: Object.assign(body, { scrollHeight: viewport }),
    createRange: () => {
      let node: FakeText | null = null;
      return {
        selectNode: (n: FakeText) => {
          node = n;
        },
        getBoundingClientRect: () => ({ bottom: node?.bottom ?? 0 }),
      };
    },
    addEventListener: (name: string, fn: () => void) => {
      listeners[`doc:${name}`] = fn;
    },
  };
  const win = {
    innerHeight: viewport,
    scrollY: 0,
    getComputedStyle: (node: FakeEl) => node.style,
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
  new Function(
    "window",
    "document",
    "ResizeObserver",
    "MutationObserver",
    FIT_HEIGHT_SCRIPT
  )(win, doc, FakeObserver, FakeObserver);
  const heights = () => posted.map((m) => (m as { height: number }).height);
  return { posted, heights, observers, listeners };
}

describe("the in-frame half: the page says its content's height", () => {
  it("posts the content's height as the frame protocol's synap:resize", () => {
    // A 118.4 px card under the body's 8 px margin, and the margin below it.
    const card = el("DIV", { height: 118.4, bottom: 126.4 });
    const body = el("BODY", { height: 160, bottom: 160 }, [card], {
      marginBottom: "8px",
    });
    const { posted, listeners } = runInFrame(160, body);
    listeners["win:load"]!();
    expect(posted).toEqual([{ type: "synap:resize", height: 135 }]);
  });

  it("a page styled html,body{height:100%} says its card's height, never the frame's own", () => {
    // The founder's 120 px company card in a 626 px frame: the root and the
    // body are 626 px tall, the content 120.
    const card = el("DIV", { height: 120, bottom: 120 });
    const body = el("BODY", { height: 626, bottom: 626 }, [card]);
    const { heights, listeners } = runInFrame(626, body);
    listeners["win:load"]!();
    expect(heights().at(-1)).toBe(120);
  });

  it("a 100vh wrapper: measures what is inside it, with its padding", () => {
    const card = el("DIV", { height: 80, bottom: 90 });
    const wrapper = el("MAIN", { height: 626, bottom: 626 }, [card], {
      paddingBottom: "10px",
    });
    const body = el("BODY", { height: 626, bottom: 626 }, [wrapper]);
    const { heights, listeners } = runInFrame(626, body);
    listeners["win:load"]!();
    expect(heights().at(-1)).toBe(100);
  });

  it("text written straight in the body counts; scripts, styles and blank text do not", () => {
    const body = el("BODY", { height: 626, bottom: 626 }, [
      text("\n  ", 600),
      el("SCRIPT", { height: 500, bottom: 500 }),
      el("STYLE", { height: 500, bottom: 500 }),
      text("Acme Corp", 42),
    ]);
    const { heights, listeners } = runInFrame(626, body);
    listeners["win:load"]!();
    expect(heights().at(-1)).toBe(42);
  });

  it("posts again only when the content moved", () => {
    const card = el("DIV", { height: 120, bottom: 120 });
    const body = el("BODY", { height: 160, bottom: 160 }, [card]);
    const { heights, observers, listeners } = runInFrame(160, body);
    listeners["win:load"]!();
    observers[0]!();
    card.box = { height: 300, bottom: 300 };
    observers[1]!();
    expect(heights()).toEqual([120, 300]);
  });

  it("goes in front of the page, after a leading doctype", () => {
    const page = "<!DOCTYPE html><html><body>card</body></html>";
    const out = withFitHeight(page);
    expect(out.startsWith("<!DOCTYPE html><script>")).toBe(true);
    expect(out.endsWith("<html><body>card</body></html>")).toBe(true);
    expect(out.match(/<\/script/gi)).toHaveLength(1);
  });
});

describe("the host half: a frame starts at the height the same card last took", () => {
  it("starts at the initial height, then at the last height of that card", () => {
    expect(fitHeightStart(null)).toBe(FIT_FRAME_INITIAL_HEIGHT);
    expect(fitHeightStart("cell:acme-card")).toBe(FIT_FRAME_INITIAL_HEIGHT);
    rememberFitHeight("cell:acme-card", 212);
    expect(fitHeightStart("cell:acme-card")).toBe(212);
    // Another card, and a frame drawing nothing named, keep the initial.
    expect(fitHeightStart("cell:deal-card")).toBe(FIT_FRAME_INITIAL_HEIGHT);
    rememberFitHeight(null, 90);
    expect(fitHeightStart(null)).toBe(FIT_FRAME_INITIAL_HEIGHT);
  });

  it("starts a page at the page's initial height, a remembered one at its last", () => {
    expect(fitHeightStart("page:acme", FIT_PAGE.initial)).toBe(
      FIT_PAGE.initial
    );
    rememberFitHeight("page:acme", 900);
    expect(fitHeightStart("page:acme", FIT_PAGE.initial)).toBe(900);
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
