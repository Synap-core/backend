/**
 * The one input's Enter rule (maps wave, decision proposal 3f134399), ported
 * unchanged from the palette brain (app-bases `palette-brain/enter.ts`).
 *
 * Rows, each ruling out a wrong outcome:
 *  - a strong match is the whole typed text as the title, its start, or the
 *    start of one of its words; case and spacing ignored (rules out "a match
 *    inside a word opens it", "a question opens a record" and "one character
 *    opens the first row");
 *  - the routes, by section (rules out "the make section is a door");
 *  - Enter rests on the first strong door, else the answer row, never on an
 *    act, and with nothing typed on the top row (rules out "Enter writes").
 */
import { describe, expect, it } from "vitest";
import {
  PALETTE_STRONG_MATCH_MIN_CHARS,
  isStrongMatch,
  paletteEnterIndex,
  paletteRouteOf,
} from "./index.js";

describe("the one input's Enter rule (maps wave, decision proposal 3f134399)", () => {
  it("a strong match is the whole typed text as the title, its start, or the start of one of its words; case and spacing ignored", () => {
    expect(isStrongMatch("Acme renewal", "acme  renewal")).toBe(true);
    expect(isStrongMatch("acme", "Acme renewal")).toBe(true);
    expect(isStrongMatch("contract", "Signed contract")).toBe(true);
    expect(isStrongMatch("couldn", "Couldn’t load playbooks")).toBe(true);
    // A later occurrence at a word's start still counts.
    expect(isStrongMatch("new", "Renew the new plan")).toBe(true);
    // Inside a word, a question, or one character: not strong.
    expect(isStrongMatch("newal", "Acme renewal")).toBe(false);
    expect(isStrongMatch("when does acme renew", "Acme renewal")).toBe(false);
    expect(isStrongMatch("a", "Acme")).toBe(false);
    expect(PALETTE_STRONG_MATCH_MIN_CHARS).toBe(2);
    expect(isStrongMatch("ac", "Acme")).toBe(true);
  });

  it("the routes: a door opens, the answer asks, the make section acts", () => {
    expect(paletteRouteOf({ section: "things" })).toBe("open");
    expect(paletteRouteOf({ section: "actions" })).toBe("open");
    expect(paletteRouteOf({ section: "context" })).toBe("open");
    expect(paletteRouteOf({ section: "answer" })).toBe("ask");
    expect(paletteRouteOf({ section: "make" })).toBe("act");
  });

  it("Enter rests on the first strong door; otherwise on the answer row; never on an act; nothing typed: the top row", () => {
    const rows = [
      { title: "Weekly planning", section: "actions" },
      { title: "Acme renewal", section: "things" },
      { title: "Ask: acme", section: "answer" },
      { title: "acme", section: "make" },
    ];
    expect(paletteEnterIndex(rows, "acme")).toBe(1);
    expect(paletteEnterIndex(rows, "what about acme")).toBe(2);
    // A write row whose title is the words is still never Enter's default.
    const writeFirst = [
      { title: "acme", section: "make" },
      { title: "Ask: acme", section: "answer" },
    ];
    expect(paletteEnterIndex(writeFirst, "acme")).toBe(1);
    // No answer row (no answer door): the top row.
    const noAnswer = [{ title: "Weekly planning", section: "actions" }];
    expect(paletteEnterIndex(noAnswer, "zzz")).toBe(0);
    expect(paletteEnterIndex(rows, "  ")).toBe(0);
  });
});
