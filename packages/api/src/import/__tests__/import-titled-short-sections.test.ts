/**
 * Round 30 of the import dogfood: a point with its own title (a heading, or
 * a numbered or bullet outline title) is an idea the author named, but its
 * section was folded as "too short to give a record" when it had two
 * sentences or fewer and no signal. Only an untitled short fragment folds.
 * Also: a "+ Title:" line over "-" bullets, inside a "##" block with blank
 * lines carrying two trailing spaces, did not open a section, so the points
 * of the block merged into one.
 *
 * Fixtures have the real notes' shape (numbered point with one bullet,
 * heading with one sentence, untitled two-line fragment, a "## R&D:" block)
 * with neutral words.
 */
import { describe, it, expect } from "vitest";
import { noteSections, recordsPastSectionLimit } from "../extracted-records.js";

const known = (excerpt: string) => ({ keep: true, slug: "knowledge", excerpt });

const NUMBERED = [
  "Date: 01/01/2000",
  "",
  "1. Alpha point  ",
  "- Alpha line says the pier is long",
  "2. Beta point  ",
  "- Beta line says the crew paints it green",
].join("\n");

describe("a section that opens with its own title is not folded for being short", () => {
  it("a numbered point with one bullet keeps its record", () => {
    const rec = known("Alpha line says the pier is long");
    // The dated line above the first point is the untitled lead.
    expect(noteSections(NUMBERED).map((s) => s.titled)).toEqual([
      false,
      true,
      true,
    ]);
    expect(recordsPastSectionLimit([rec], NUMBERED).size).toBe(0);
  });

  it("a heading with one sentence keeps its record", () => {
    const body = "## Pier\nThe pier is long and painted green.";
    const rec = known("The pier is long and painted green.");
    expect(noteSections(body)[0]!.titled).toBe(true);
    expect(recordsPastSectionLimit([rec], body).size).toBe(0);
  });

  it("the one-record-per-section rule still applies to a titled short section", () => {
    const one = "The pier is long.";
    const two = "The pier is green.";
    const body = `## Pier\n${one} ${two}`;
    expect([
      ...recordsPastSectionLimit([known(one), known(two)], body),
    ]).toEqual([[0, 1]]);
  });

  it("an untitled two-line fragment stays folded", () => {
    const body = "Some words about the pier.\nA second line about the crew.";
    const rec = known("Some words about the pier.");
    expect(noteSections(body)).toMatchObject([{ titled: false }]);
    expect([...recordsPastSectionLimit([rec], body)]).toEqual([[0, null]]);
  });

  it("an untitled lead above titled sections is untitled, the sections are titled", () => {
    const body = `A lead line about the pier.\n\n${NUMBERED}`;
    expect(noteSections(body).map((s) => s.titled)).toEqual([
      false,
      true,
      true,
    ]);
  });
});

const RND = [
  "## R&D:  ",
  "  ",
  "Ideas:  ",
  "  ",
  "+ Keeping the lockers on the list",
  "  ",
  "The first idea is to keep every locker on the list itself. It costs time.",
  "  ",
  "+ How to store the number V2",
  "  ",
  "The problem is that the lock is on the shed. Solution: move the lock.",
  "  ",
  "If the shop is closed, we can:",
  "  ",
  "- leave the parcel next door",
  "  ",
  "- store it on the list",
  "  ",
  "+ How to change the shed:",
  "  ",
  "- change the tag of the voucher",
  "  ",
  "- choose at printing if the tag can change",
].join("\n");

describe("a bullet title over bullets of another marker opens a section", () => {
  it("each + title of the block is its own section, blank lines with trailing spaces included", () => {
    const starts = noteSections(RND).map((s) => s.collapsed.slice(0, 30));
    expect(starts).toEqual([
      "## R&D: Ideas:",
      "+ Keeping the lockers on the l",
      "+ How to store the number V2 T",
      "+ How to change the shed: - ch",
    ]);
  });

  it("a flat list with one marker stays one section", () => {
    const flat = "## List\n\n- one item  \n  \n- two item  \n  \n- three item";
    expect(noteSections(flat)).toHaveLength(1);
    const flatPlus = "+ User gets a badge:\n\n+ New locker\n\n+ Old locker";
    expect(noteSections(flatPlus)).toHaveLength(1);
  });

  it("a mixed list whose title has no colon stays one section", () => {
    const mixed =
      "## Weigh\n\n- Getting tools is simpler\n\n+ CONS\n\n- Slower";
    expect(noteSections(mixed)).toHaveLength(1);
  });
});
