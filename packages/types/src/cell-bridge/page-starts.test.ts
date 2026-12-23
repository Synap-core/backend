/** Which pages a board does not start by itself (`page-starts.ts`). */
import { describe, expect, it } from "vitest";
import {
  HELD_PAGES_MAX,
  heldPagesAfter,
  pageStartMeta,
  parsePageStart,
  readHeldPages,
} from "./index.js";

const id = (n: number) =>
  `${String(n).padStart(8, "0")}-1111-4111-8111-111111111111`;

describe("a page that never answered is held", () => {
  it("starting holds it, answering lets it go: one clean run is enough", () => {
    let held: string[] = [];
    const say = (n: number, state: "starting" | "answered") => {
      held = heldPagesAfter(
        held,
        parsePageStart(pageStartMeta({ page: id(n), state }))!
      );
    };
    say(1, "starting");
    say(1, "answered");
    say(2, "starting");
    expect(held).toEqual([id(2)]);
    say(2, "starting");
    expect(held).toEqual([id(2)]);
    say(2, "answered");
    expect(held).toEqual([]);
  });

  it("keeps the newest only, so a browser never fills up", () => {
    let held: string[] = [];
    for (let n = 0; n < HELD_PAGES_MAX + 5; n += 1)
      held = heldPagesAfter(held, { page: id(n), state: "starting" });
    expect(held).toHaveLength(HELD_PAGES_MAX);
    expect(held.at(-1)).toBe(id(HELD_PAGES_MAX + 4));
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
    expect(readHeldPages({ 0: id(1) })).toEqual([]);
  });
});
