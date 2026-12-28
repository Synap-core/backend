import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { withPlaces } from "./page-places";

/**
 * The in-frame half, run against a fake frame: jsdom lays nothing out, so each
 * block's place on screen is said here.
 */
const PLACES = [
  { id: "top", title: "Launch" },
  { id: "section-2", title: "Goals" },
  { id: "section-3", title: "Next" },
];

function run(tops: Record<string, number>) {
  const html = withPlaces("<!doctype html>\n<html></html>", PLACES);
  const code = /<script>([\s\S]*)<\/script>/.exec(html)![1]!;
  const told: unknown[] = [];
  const parent = { postMessage: (m: { id: string }) => void told.push(m.id) };
  const on: Record<string, (e?: unknown) => void> = {};
  const shown: string[] = [];
  const blocks = Object.keys(tops).map((id) => ({
    getAttribute: () => id,
    getBoundingClientRect: () => ({ top: tops[id] }),
    scrollIntoView: () => void shown.push(id),
  }));
  const window = {
    parent,
    innerHeight: 900,
    addEventListener: (name: string, f: () => void) => {
      on[name] = f;
    },
    scrollTo: () => void shown.push("top"),
  };
  const document = { readyState: "complete", querySelectorAll: () => blocks };
  new Function("window", "document", code)(window, document);
  return { html, told, shown, on, parent };
}

describe("the script in the preview's frame", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it("goes after the doctype, so the page keeps its rendering mode", () => {
    expect(run({}).html).toMatch(/^<!doctype html>\s*<script>/);
  });

  it("says where the page is, once, and again when the reader scrolls", () => {
    // An id it was not given (the lead) is no place of the list.
    const tops = { "section-1": 10, "section-2": 800, "section-3": 1500 };
    const { told, on } = run(tops);
    expect(told).toEqual(["top"]);
    on.scroll!();
    expect(told).toEqual(["top"]);
    tops["section-2"] = 100;
    on.scroll!();
    expect(told).toEqual(["top", "section-2"]);
  });

  it("shows the place asked for, and its own scroll does not move the mark", () => {
    const { told, shown, on, parent } = run({
      "section-2": 100,
      "section-3": 700,
    });
    const ask = (id: string, source: unknown = parent) =>
      on.message!({ source, data: { type: "synap:preview:show", id } });
    ask("section-3");
    // A short last section stops under the line: still the one asked for.
    on.scroll!();
    expect(told).toEqual(["section-2"]);
    vi.advanceTimersByTime(300);
    on.scroll!();
    expect(told).toEqual(["section-2", "section-2"]);
    ask("top");
    ask("section-9");
    ask("section-2", {});
    expect(shown).toEqual(["section-3", "top"]);
  });

  it("no place, no script", () => {
    expect(withPlaces("<p>x</p>", [])).toBe("<p>x</p>");
  });
});
