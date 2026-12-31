/** Which pages a board does not start by itself (`page-starts.ts`). */
import { describe, expect, it } from "vitest";
import {
  HELD_PAGES_MAX,
  PAGE_STARTS_KEEP_MS,
  heldPagesOf,
  pageStartMeta,
  pageStartsAfter,
  parsePageStart,
  readHeldPages,
  readPageStarts,
  type PageStartMemory,
} from "./index.js";

const id = (n: number) =>
  `${String(n).padStart(8, "0")}-1111-4111-8111-111111111111`;
const NOW = 1_800_000_000_000;

function memory() {
  let held: PageStartMemory = {};
  return {
    say(n: number, state: "starting" | "answered", at = NOW) {
      const note = parsePageStart(pageStartMeta({ page: id(n), state }))!;
      held = pageStartsAfter(held, note, at);
    },
    held: () => heldPagesOf(held),
    all: () => held,
  };
}

describe("a page that keeps not answering is held", () => {
  it("one unanswered start is no freeze (a closed tab), two in a row are", () => {
    const m = memory();
    m.say(1, "starting");
    expect(m.held()).toEqual([]);
    m.say(1, "starting");
    expect(m.held()).toEqual([id(1)]);
  });

  it("an answer in between starts the count again, and one lets a held page go", () => {
    const m = memory();
    m.say(1, "starting");
    m.say(1, "answered");
    m.say(1, "starting");
    expect(m.held()).toEqual([]);
    m.say(1, "starting");
    m.say(1, "answered");
    expect(m.all()).toEqual({});
  });

  it("is forgotten after 30 days", () => {
    const m = memory();
    m.say(1, "starting");
    m.say(1, "starting");
    const kept = JSON.parse(JSON.stringify(m.all()));
    const late = NOW + PAGE_STARTS_KEEP_MS;
    expect(heldPagesOf(readPageStarts(kept, late - 1))).toEqual([id(1)]);
    expect(readPageStarts(kept, late)).toEqual({});
  });

  it("keeps the newest only, so a browser never fills up", () => {
    const m = memory();
    for (let n = 0; n < HELD_PAGES_MAX + 5; n += 1)
      m.say(n, "starting", NOW + n);
    expect(Object.keys(m.all())).toHaveLength(HELD_PAGES_MAX);
    expect(m.all()[id(0)]).toBeUndefined();
    expect(m.all()[id(HELD_PAGES_MAX + 4)]).toBeDefined();
  });

  it("anything that is not a page's id and a known state is no note", () => {
    for (const meta of [
      null,
      {},
      { pageStart: { page: "x", state: "starting" } },
      { pageStart: { page: id(1), state: "gone" } },
      { pageStart: id(1) },
    ])
      expect(parsePageStart(meta)).toBeNull();
    expect(readHeldPages([id(1), 4, "x", null])).toEqual([id(1)]);
    for (const stored of [
      null,
      [id(1)],
      { x: { unanswered: 2, at: NOW } },
      { [id(1)]: null },
      { [id(1)]: { unanswered: "2", at: NOW } },
    ])
      expect(readPageStarts(stored, NOW)).toEqual({});
  });
});
