/**
 * Round 29 of the import dogfood: a meeting note with no "#" heading whose
 * topics are numbered lines ("2. Paymaster", trailing spaces) with "-"
 * bullets under them was ONE section, because the next line of a numbered
 * title is a list line too. Ten ideas then folded under one kept record.
 *
 * The fixture has the real note's shape (blocks that restart at "1.", a title
 * one space in, an empty item "7. ", a title with no bullet, a repeated last
 * block, trailing spaces) with neutral words.
 */
import { describe, it, expect } from "vitest";
import { noteSections } from "../extracted-records.js";

const NOTE = [
  "Date: 01/01/2000",
  "",
  "1. First topic  ",
  "2. Alpha topic  ",
  "- Alpha line one of the call",
  "- Alpha line two of the call",
  "3. Beta topic  ",
  "- Beta line one    ",
  "- Beta line two",
  "",
  " 1. Gamma topic  ",
  "- Gamma line one",
  "- Gamma line two",
  "2. Delta topic",
  "- Delta line one",
  "3. Title only  ",
  "4. Epsilon topic",
  "- Epsilon line one",
  "7. ",
  "",
  " 1. Gamma topic  ",
  "- Gamma line one",
  "- Gamma line two",
  "2. Delta topic",
  "- Delta line one",
].join("\n");

const titles = (body: string) =>
  noteSections(body).map((s) => s.collapsed.split(" - ")[0]);

describe("a numbered title with bullets of the other marker opens a section", () => {
  it("splits each numbered title that has bullet lines, restarts and a leading space included", () => {
    expect(titles(NOTE)).toEqual([
      "Date: 01/01/2000 1. First topic",
      "2. Alpha topic",
      "3. Beta topic",
      "1. Gamma topic",
      "2. Delta topic",
      "4. Epsilon topic",
      "1. Gamma topic",
      "2. Delta topic",
    ]);
  });

  it("the bullets are the text of their section", () => {
    const sections = noteSections(NOTE);
    expect(sections[1]!.sentences).toBe(2);
    expect(sections[3]!.sentences).toBe(2);
  });

  it("a flat numbered list, a flat bullet list and a nested item stay one section", () => {
    expect(noteSections("1. One\n2. Two\n3. Three")).toHaveLength(1);
    expect(noteSections("Notes.\n- Electron\n- Quarks")).toHaveLength(1);
    // Four spaces in: a nested item, not a title.
    expect(noteSections("Notes.\n    1. Deep topic\n- Line")).toHaveLength(1);
  });

  it("headings and the other title rules still hold", () => {
    expect(noteSections("# A\nText one.\n## B\nText two.")).toHaveLength(2);
    // A sentence, or a task, is not a title.
    expect(noteSections("Notes.\n1. This is done.\n- Line")).toHaveLength(1);
    expect(noteSections("Notes.\n1. [ ] Call back\n- Line")).toHaveLength(1);
  });
});
