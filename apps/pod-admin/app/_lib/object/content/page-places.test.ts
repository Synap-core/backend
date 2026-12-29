import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { frameSaid, withPlaces } from "./page-places";

/**
 * The in-frame half, run against a fake frame: jsdom lays nothing out, so each
 * block's place in the page is said here, and the frame is 900 high.
 */
const PLACES = [
  { id: "top", title: "Launch" },
  { id: "section-2", title: "Goals" },
  { id: "section-3", title: "Next" },
  { id: "section-4", title: "End" },
];
const HEIGHT = 900;

function run(at: Record<string, { y: number; x?: number }>, pageHeight = 5000) {
  const html = withPlaces("<!doctype html>\n<html></html>", PLACES);
  const code = /<script>([\s\S]*)<\/script>/.exec(html)![1]!;
  const posted: { type: string; id?: string; first?: boolean }[] = [];
  const parent = { postMessage: (m: { type: string }) => void posted.push(m) };
  const on: Record<string, (e?: unknown) => void> = {};
  const shown: string[] = [];
  let asked = 0;
  const window = {
    parent,
    innerHeight: HEIGHT,
    scrollY: 0,
    addEventListener: (name: string, f: () => void) => {
      on[name] = f;
    },
    scrollTo: () => void shown.push("top"),
  };
  const blocks = Object.entries(at).map(([id, { y, x = 0 }]) => ({
    getAttribute: () => id,
    getBoundingClientRect: () => ({ top: y - window.scrollY, left: x }),
    scrollIntoView: () => void shown.push(id),
  }));
  const document = {
    readyState: "complete",
    documentElement: { scrollHeight: pageHeight },
    querySelectorAll: () => {
      asked += 1;
      return blocks;
    },
  };
  new Function("window", "document", code)(window, document);
  const scroll = (y: number) => {
    window.scrollY = y;
    on.scroll!();
    return posted.filter((m) => m.id).at(-1)?.id;
  };
  const ask = (id: string, source: unknown = parent) =>
    on.message!({ source, data: { type: "synap:preview:show", id } });
  return { html, posted, shown, on, scroll, ask, asked: () => asked };
}

describe("the script in the preview's frame", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  const COLUMN = {
    // The lead: a block the list does not name.
    "section-1": { y: 100 },
    "section-2": { y: 700 },
    "section-3": { y: 1500 },
    "section-4": { y: 4800 },
  };

  it("goes after the doctype, so the page keeps its rendering mode", () => {
    expect(run({}).html).toMatch(/^<!doctype html>\s*<script>/);
  });

  it("says where the page is, once a place, and which is the first word", () => {
    const { posted, scroll } = run(COLUMN);
    expect(posted).toEqual([
      { type: "synap:preview:at", id: "top", first: true },
    ]);
    scroll(100);
    expect(posted).toHaveLength(1);
    expect(scroll(600)).toBe("section-2");
    scroll(610);
    expect(posted).toHaveLength(2);
    expect(posted[1]).toMatchObject({ first: false });
    expect(scroll(1400)).toBe("section-3");
  });

  it("at the very top the first, at the very end the last, however short", () => {
    const { posted, scroll } = run({
      "section-2": { y: 120 },
      "section-3": { y: 1500 },
      "section-4": { y: 4800 },
    });
    // Its first section already stands above the line.
    expect(posted[0]).toMatchObject({ id: "top" });
    expect(scroll(5000 - HEIGHT)).toBe("section-4");
    expect(scroll(0)).toBe("top");
  });

  it("sections side by side: by where they are drawn, the leftmost of a row", () => {
    // Two columns, read down: the third starts beside the first.
    const brief = run({
      "section-2": { y: 700, x: 0 },
      "section-3": { y: 1500, x: 0 },
      "section-4": { y: 700, x: 600 },
    });
    expect(brief.scroll(600)).toBe("section-2");
    expect(brief.scroll(1400)).toBe("section-3");
  });

  it("looks for the blocks once, not on every scroll", () => {
    const { scroll, asked } = run(COLUMN);
    for (let y = 1; y < 2000; y += 100) scroll(y);
    expect(asked()).toBe(1);
  });

  it("shows the place asked for, and its own scroll does not move the mark", () => {
    const { posted, shown, scroll, ask } = run(COLUMN);
    ask("section-3");
    // It stopped short of the line: still the one asked for.
    scroll(600);
    expect(posted).toHaveLength(1);
    vi.advanceTimersByTime(300);
    expect(scroll(601)).toBe("section-2");
    ask("top");
    ask("section-9");
    ask("section-2", {});
    expect(shown).toEqual(["section-3", "top"]);
  });

  it("hands Esc to the console, and no other key", () => {
    const { posted, on } = run(COLUMN);
    posted.length = 0;
    on.keydown!({ key: "a" });
    on.keydown!({ key: "Enter" });
    expect(posted).toEqual([]);
    on.keydown!({ key: "Escape" });
    expect(posted).toEqual([{ type: "synap:preview:leave" }]);
  });
});

describe("what the console hears", () => {
  const frame = {};
  const says = (data: unknown, over = {}) =>
    frameSaid({ source: frame, origin: "null", data, ...over }, frame, PLACES);

  it("only its own frame, at the sandbox's origin, in the words it knows", () => {
    const at = { type: "synap:preview:at", id: "section-2", first: true };
    expect(says(at)).toEqual({ said: "at", id: "section-2", first: true });
    expect(says({ type: "synap:preview:leave" })).toEqual({ said: "leave" });
    for (const other of [
      says(at, { source: {} }),
      says(at, { origin: "https://evil.example" }),
      says({ ...at, id: "section-9" }),
      says({ type: "synap:hotkey" }),
      says("synap:preview:leave"),
      says(null),
      frameSaid({ source: null, origin: "null", data: at }, null, PLACES),
    ])
      expect(other).toBeNull();
  });
});
