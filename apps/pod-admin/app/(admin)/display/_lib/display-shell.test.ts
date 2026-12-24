/**
 * One toolbar row and no card around a list, for the whole Display page
 * (founder, 5 Dec 2026). Scans every page and component under `display/`
 * (derived: a new place joins by existing) and fails when one of them
 *   (1) draws a toolbar or a search box of its own (`ListToolbar`,
 *       `FilterRow`, `ListSearch`): the frame draws the one row;
 *   (2) draws a filter chip outside `DisplayFilters`, the slot of that row
 *       (the frame's own Space chip is IN the row: the frame is exempt);
 *   (3) wraps its list in a card: every `ListCard` here is `variant="flat"`
 *       (the items are already cards or framed rows).
 * The frame itself (`display-frame.tsx`) is the one file allowed (1).
 *
 * Granularity: (2) is per file (a file with chips must use the slot), not
 * per chip; (3) is per `ListCard` opening tag, read up to its first `>`:
 * an arrow function (`=>`) before `variant` ends the tag early and fails
 * the test (put `variant` first), so the cut can fail wrongly but never pass
 * wrongly. Comments are stripped, so a name in prose is not a hit.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { stripComments } from "../../../../../../scripts/strip-comments.mjs";

const DISPLAY_DIR = fileURLToPath(new URL("..", import.meta.url));
const FRAME = "_lib/display-frame.tsx";

function walk(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const path = join(dir, e.name);
    if (e.isDirectory()) return walk(path);
    return /\.tsx$/.test(e.name) && !/\.test\.tsx$/.test(e.name) ? [path] : [];
  });
}

const FILES = walk(DISPLAY_DIR).map((path) => ({
  rel: relative(DISPLAY_DIR, path),
  text: stripComments(readFileSync(path, "utf8"), "ts"),
}));

/**
 * Every `<ListCard …>` opening tag (`[^>]` crosses lines, so attributes may
 * span them; no `s` flag, which the pod-admin target does not allow).
 */
function listCards(text: string): string[] {
  return text.match(/<ListCard\b[^>]*?>/g) ?? [];
}

describe("the Display page's one toolbar row and flat lists", () => {
  it("scans the places (non-vacuity)", () => {
    const rels = FILES.map((f) => f.rel);
    expect(rels).toContain(FRAME);
    expect(rels).toContain("views/_lib/views-tab.tsx");
    expect(rels).toContain("blocks/cells/cells-page.tsx");
    expect(FILES.length).toBeGreaterThan(15);
    // The scan can still see what it hunts.
    expect(listCards('<ListCard\n  title="x"\n  variant="flat"\n>')).toEqual([
      '<ListCard\n  title="x"\n  variant="flat"\n>',
    ]);
    expect(
      FILES.filter((f) => /<FilterChip\b/.test(f.text)).length
    ).toBeGreaterThanOrEqual(5);
  });

  it("draws the toolbar and the search only in the frame", () => {
    for (const { rel, text } of FILES) {
      if (rel === FRAME) continue;
      expect(text, rel).not.toMatch(/<(ListToolbar|FilterRow|ListSearch)\b/);
    }
    const frame = FILES.find((f) => f.rel === FRAME)!.text;
    expect(frame.match(/<FilterRow\b/g)).toHaveLength(1);
    expect(frame.match(/<ListSearch\b/g)).toHaveLength(1);
    // The side panel is narrow: its chips wrap, none scrolls out of sight
    // (dogfood 7 Dec 2026: "Drawn or not" sat cut off past the panel's edge).
    expect(frame).toMatch(/<FilterRow\s[^>]*\bwrap\b/);
  });

  it("puts every filter chip in the row's slot", () => {
    for (const { rel, text } of FILES) {
      // The frame draws the row itself, with the Space chip the three
      // console sections share.
      if (rel === FRAME) continue;
      if (!/<FilterChip\b/.test(text)) continue;
      expect(text, rel).toMatch(/<DisplayFilters>/);
    }
  });

  it("wraps no list in a card", () => {
    const cards = FILES.flatMap(({ rel, text }) =>
      listCards(text).map((tag) => ({ rel, tag }))
    );
    expect(cards.length).toBeGreaterThanOrEqual(4);
    for (const { rel, tag } of cards) {
      expect(tag, rel).toMatch(/\bvariant="flat"/);
    }
  });
});
