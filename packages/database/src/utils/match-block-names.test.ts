/**
 * Which paragraph keeps which name (`match-block-names.ts`), through the same
 * step a save takes (`nextBlockNames`).
 *
 * The rule under test: a name is never WRONG, a lost one is fine. So most
 * cases here are traps, where the easy answer (the same place, the nearest
 * text) is the wrong one. Seen red in CI twice before the real matcher: with
 * one that keeps nothing, and with one that keeps every name by place.
 *
 * Not covered, on purpose: a paragraph deleted and a very similar one written
 * in its place. Nothing in the two texts tells it from an edit.
 */
import { describe, expect, it } from "vitest";
import { splitNamedBlocks } from "./match-block-names.js";
import { nextBlockNames, RETIRED_NAMES_MAX } from "./next-block-names.js";

const text = (...blocks: string[]) => blocks.join("\n\n");

/** Old blocks are named n0, n1, …; a block with a new name reads "new". */
function names(
  before: string,
  after: string,
  retired: Array<{ n: string; h: string }> = []
) {
  const blocks = splitNamedBlocks(before).map(({ hash }, i) => ({
    n: `n${i}`,
    h: hash,
  }));
  const known = new Set([...blocks, ...retired].map((b) => b.n));
  const next = nextBlockNames({ blocks, retired }, before, after);
  // Whatever the case, no name is ever on two blocks.
  expect(new Set(next.blocks.map((b) => b.n)).size).toBe(next.blocks.length);
  return next.blocks.map((b) => (known.has(b.n) ? b.n : "new"));
}

const ROAD =
  "The road to the harbour was closed all winter because the bridge needed new beams.";
const BAKER =
  "Every morning the baker opens at six and sells the first loaves to the night nurses.";
const RIVER =
  "A river that floods twice a year shapes how the whole village stores its grain.";
const TRAIN =
  "Nobody remembers who painted the station, yet each train driver slows down to look.";

describe("splitNamedBlocks", () => {
  it("looks inside a section, and names a heading apart from its text", () => {
    const blocks = splitNamedBlocks(
      text(
        `## Costs\n${ROAD}`,
        `::::synap-section{id="risk" title="Risk" owner="ai"}\n${BAKER}\n\n- one\n- two\n::::`,
        "| a | b |\n|---|---|\n| 1 | 2 |",
        "```sh\n# not a heading\n\nls\n```",
        ':::synap-view{viewId="v1"}\nA view.\n:::'
      )
    );
    expect(blocks.map((b) => b.kind)).toEqual([
      "h2",
      "paragraph",
      "section",
      "paragraph",
      "list",
      "table",
      "code",
      "embed",
    ]);
  });

  it("gives the fences of columns no name, and their paragraphs one each", () => {
    const columns = `::::synap-columns\n:::synap-column\n${ROAD}\n:::\n:::synap-column\n${BAKER}\n:::\n::::`;
    expect(splitNamedBlocks(columns).map((b) => b.text)).toEqual([ROAD, BAKER]);
  });

  it("stays quick on texts built to be slow", () => {
    const spaces = " ".repeat(200_000);
    const started = performance.now();
    splitNamedBlocks(`a|b\n-${spaces}x`);
    splitNamedBlocks(`word${spaces}x`);
    const twins = text(
      ...Array.from({ length: 20_000 }, (_, i) => (i % 2 ? "a" : "b"))
    );
    names(text("start", twins), text(twins, "end"));
    const rewrite = (word: string) =>
      text(
        ...Array.from({ length: 3_000 }, (_, i) => `${word} ${i} `.repeat(12))
      );
    names(rewrite("old"), rewrite("new"));
    expect(performance.now() - started).toBeLessThan(10_000);
  }, 60_000);
});

describe("names that stay", () => {
  it("unchanged, and moved anywhere", () => {
    expect(
      names(text(ROAD, BAKER, RIVER, TRAIN), text(TRAIN, ROAD, RIVER, BAKER))
    ).toEqual(["n3", "n0", "n2", "n1"]);
  });

  it("swapped neighbours: each keeps its own, edited or not", () => {
    expect(names(text(ROAD, BAKER), text(BAKER, ROAD))).toEqual(["n1", "n0"]);
    const edited = BAKER.replace("six", "seven");
    expect(names(text(ROAD, BAKER, RIVER), text(edited, ROAD, RIVER))).toEqual([
      "n1",
      "n0",
      "n2",
    ]);
  });

  it("edited in place while others come and go around it", () => {
    expect(
      names(
        text(ROAD, BAKER, RIVER),
        text(ROAD, TRAIN, BAKER.replace("night nurses", "early drivers"), RIVER)
      )
    ).toEqual(["n0", "new", "n1", "n2"]);
  });

  it("written on, or cut short", () => {
    const longer = `${ROAD} ${TRAIN} ${RIVER}`;
    expect(names(text(BAKER, ROAD), text(BAKER, longer))).toEqual(["n0", "n1"]);
    expect(names(text(BAKER, longer), text(BAKER, ROAD))).toEqual(["n0", "n1"]);
  });

  it("moved into another section, and a section whose title changed", () => {
    const section = (id: string, title: string, ...body: string[]) =>
      `::::synap-section{id="${id}" title="${title}" owner="ai"}\n${text(...body)}\n::::`;
    expect(
      names(
        text(section("a", "First", ROAD, BAKER), section("b", "Second", RIVER)),
        text(section("a", "Start", ROAD), section("b", "Second", RIVER, BAKER))
      )
    ).toEqual(["n0", "n1", "n3", "n4", "n2"]);
  });

  it("a heading renamed between the same neighbours", () => {
    expect(
      names(text(ROAD, "## Goals", BAKER), text(ROAD, "## What we want", BAKER))
    ).toEqual(["n0", "n1", "n2"]);
    expect(names(text("# Plan", ROAD), text("# The plan", ROAD))).toEqual([
      "n0",
      "n1",
    ]);
  });

  it("a list and a table edited in place", () => {
    const list =
      "- buy two bags of flour\n- call the harbour office\n- fix the front door";
    const table =
      "| Place | Opens | Seats |\n|---|---|---|\n| Harbour hall | nine | forty |\n| Old mill | ten | sixty |";
    expect(
      names(
        text(list, ROAD, table),
        text(
          `${list}\n- paint the sign`,
          ROAD,
          table.replace("sixty", "seventy")
        )
      )
    ).toEqual(["n0", "n1", "n2"]);
  });

  it("split: the larger part; equal parts: the first", () => {
    const long = `${ROAD} ${BAKER} ${RIVER}`;
    expect(
      names(text(long, TRAIN), text(ROAD, `${BAKER} ${RIVER}`, TRAIN))
    ).toEqual(["new", "n0", "n1"]);
    const half = "one two three four five six seven";
    const rest = "eight nine ten eleven twelve thirteen fourteen";
    expect(names(`${half} ${rest}`, text(half, rest))).toEqual(["n0", "new"]);
  });

  it("joined: the one that gave the most words", () => {
    const small = "The harbour master disagrees with all of it.";
    expect(
      names(text(small, ROAD, TRAIN), text(`${small} ${ROAD}`, TRAIN))
    ).toEqual(["n1", "n2"]);
  });

  it("twins told apart by their neighbours", () => {
    const twin = "See the annex.";
    expect(
      names(
        text(ROAD, twin, BAKER, twin, RIVER),
        text(TRAIN, ROAD, twin, BAKER, twin, RIVER)
      )
    ).toEqual(["new", "n0", "n1", "n2", "n3", "n4"]);
    // One removed: the one still between its two neighbours stays.
    expect(
      names(
        text(ROAD, twin, BAKER, twin, RIVER),
        text(ROAD, BAKER, twin, RIVER)
      )
    ).toEqual(["n0", "n2", "n3", "n4"]);
  });
});

describe("names that must not pass to another paragraph", () => {
  it("one paragraph replaced by another in the same place", () => {
    expect(names(text(ROAD, BAKER, RIVER), text(ROAD, TRAIN, RIVER))).toEqual([
      "n0",
      "new",
      "n2",
    ]);
  });

  it("a whole rewrite", () => {
    expect(names(text(ROAD, BAKER), text(TRAIN, RIVER))).toEqual([
      "new",
      "new",
    ]);
  });

  it("the first paragraph deleted: nobody slides into its place", () => {
    expect(names(text(ROAD, BAKER, RIVER), text(BAKER, RIVER))).toEqual([
      "n1",
      "n2",
    ]);
  });

  it("twins nobody can tell apart", () => {
    const twin = "See the annex.";
    expect(
      names(text(ROAD, twin, BAKER, twin, RIVER), text(ROAD, twin, RIVER))
    ).toEqual(["n0", "new", "n4"]);
    expect(
      names(text(ROAD, twin, twin, BAKER), text(ROAD, twin, BAKER))
    ).toEqual(["n0", "new", "n3"]);
  });

  it("two edited paragraphs that are too much alike", () => {
    const plan = (who: string, when: string) =>
      `The ${who} team meets the whole board on ${when} to go over the budget of the year.`;
    expect(
      names(
        text(plan("north", "Monday"), plan("south", "Tuesday")),
        text(plan("east", "Friday"), plan("west", "Sunday"))
      )
    ).toEqual(["new", "new"]);
  });

  it("an edited copy of a paragraph that is still there", () => {
    const original =
      "The north team meets the whole board on Monday to go over the budget of the year.";
    const removed =
      "The north team eats with the whole board on Monday to celebrate the end of the year.";
    const copy = original.replace("Monday", "Tuesday");
    expect(names(text(original, removed), text(original, copy))).toEqual([
      "n0",
      "new",
    ]);
  });

  it("short texts: identical or nothing", () => {
    expect(
      names(text(ROAD, "Price: 10 euros"), text(ROAD, "Price: 12 euros"))
    ).toEqual(["n0", "new"]);
    expect(names(text("- Ada\n- Bo", ROAD), text("- Ada\n- Cy", ROAD))).toEqual(
      ["new", "n1"]
    );
  });

  it("a split with a reworded copy of one part beside it", () => {
    const whole = `${BAKER} ${RIVER}`;
    const copy = BAKER.replace("six", "seven").replace("loaves", "rolls");
    expect(
      names(text(ROAD, whole, TRAIN), text(ROAD, BAKER, copy, RIVER, TRAIN))
    ).toEqual(["n0", "new", "new", "new", "n2"]);
  });

  it("a short text reworded beside another new one", () => {
    const before = text(ROAD, "The new bridge opens on Monday morning", RIVER);
    const edited = "The new bridge opens on Tuesday morning";
    expect(
      names(before, text(ROAD, "Nobody knows when", edited, RIVER))
    ).toEqual(["n0", "new", "new", "n2"]);
    // CONTROL: alone in its place, it keeps its name.
    expect(names(before, text(ROAD, edited, RIVER))).toEqual([
      "n0",
      "n1",
      "n2",
    ]);
  });

  it("a heading renamed while its text changed too, or to another level", () => {
    expect(
      names(text(ROAD, "## Goals", BAKER), text(ROAD, "## Risks", TRAIN))
    ).toEqual(["n0", "new", "new"]);
    expect(
      names(text(ROAD, "## Goals", BAKER), text(ROAD, "### Aims", BAKER))
    ).toEqual(["n0", "new", "n2"]);
  });

  it("a heading swapped for another one the text already had", () => {
    expect(
      names(
        text("## Goals", ROAD, "## Risks", BAKER),
        text("## Risks", ROAD, "## Risks", BAKER)
      )
    ).toEqual(["new", "n1", "n2", "n3"]);
  });

  it("an edited copy placed elsewhere while the original is rewritten", () => {
    const original =
      "The north team meets the whole board on Monday to go over the budget of the year.";
    expect(
      names(
        text(original, ROAD, BAKER),
        text(
          "The north team skips the whole board on Friday and hates every budget it reads.",
          ROAD,
          BAKER,
          original.replace("Monday", "Tuesday")
        )
      )
    ).toEqual(["new", "n1", "n2", "new"]);
  });

  it("a small paragraph swallowed by its larger neighbour, both reworded", () => {
    const large =
      "We measured the flood of March again and found that the whole north bank had moved.";
    const small = "Every stone of the old bridge was numbered first.";
    const joined = `${large.replace("whole north bank had moved", "southern side held out")} ${small} Nobody kept the list, so the work starts over in the autumn with new chalk.`;
    expect(
      names(text(ROAD, large, small, BAKER), text(ROAD, joined, BAKER))
    ).toEqual(["n0", "new", "n3"]);
  });

  it("an embed of another object, however alike", () => {
    const view = (id: string, says: string) =>
      `:::synap-view{viewId="${id}"}\n${says}\n:::`;
    const says = "The open deals of this month, by owner and by amount.";
    expect(
      names(text(ROAD, view("v1", says)), text(ROAD, view("v2", says)))
    ).toEqual(["n0", "new"]);
    // CONTROL: the same object, its words changed.
    expect(
      names(text(ROAD, view("v1", says)), text(ROAD, view("v1", "Deals.")))
    ).toEqual(["n0", "n1"]);
  });

  it("a paragraph turned into something else", () => {
    expect(names(text(ROAD, BAKER), text(ROAD, `> ${BAKER}`))).toEqual([
      "n0",
      "new",
    ]);
  });
});

describe("removed names", () => {
  const hashOf = (block: string) => splitNamedBlocks(block)[0]!.hash;

  it("come back with the same text, and never for another", () => {
    const retired = [{ n: "gone", h: hashOf(TRAIN) }];
    expect(names(text(ROAD), text(ROAD, TRAIN), retired)).toEqual([
      "n0",
      "gone",
    ]);
    expect(
      names(text(ROAD), text(ROAD, TRAIN.replace("station", "hall")), retired)
    ).toEqual(["n0", "new"]);
    // Short text says too little; two removed with one text say nothing.
    expect(
      names(text(ROAD), text(ROAD, "To do"), [{ n: "x", h: hashOf("To do") }])
    ).toEqual(["n0", "new"]);
    expect(
      names(text(ROAD), text(ROAD, TRAIN), [
        ...retired,
        { n: "twin", h: hashOf(TRAIN) },
      ])
    ).toEqual(["n0", "new"]);
  });

  it("are kept when a paragraph goes, the newest ones only", () => {
    const before = text(
      ...Array.from({ length: RETIRED_NAMES_MAX + 5 }, (_, i) => `Line ${i}.`)
    );
    const first = nextBlockNames(null, before, before);
    const emptied = nextBlockNames(first, before, ROAD);
    expect(emptied.lost).toBe(RETIRED_NAMES_MAX + 5);
    expect(emptied.retired).toEqual(first.blocks.slice(5));
  });
});

describe("names that are behind the text", () => {
  it("pass on identical text alone, never on a likeness to a stale text", () => {
    const stored = nextBlockNames(null, undefined, text(ROAD, BAKER, RIVER));
    const edited = text(ROAD, BAKER.replace("six", "seven"), RIVER);
    const next = nextBlockNames(stored, text(ROAD, TRAIN, RIVER), edited);
    expect(next.behind).toBe(true);
    expect(next.blocks[0]).toEqual(stored.blocks[0]);
    expect(next.blocks[2]).toEqual(stored.blocks[2]);
    expect(stored.blocks.map((b) => b.n)).not.toContain(next.blocks[1]!.n);
    // CONTROL: the same edit over the text the names describe keeps all three.
    const sure = nextBlockNames(stored, text(ROAD, BAKER, RIVER), edited);
    expect(sure.behind).toBe(false);
    expect(sure.blocks.map((b) => b.n)).toEqual(stored.blocks.map((b) => b.n));
  });

  it("pass on identical text when the replaced text is not known", () => {
    const stored = nextBlockNames(null, undefined, text(ROAD, BAKER));
    const next = nextBlockNames(
      stored,
      undefined,
      text(BAKER, ROAD.replace("winter", "spring"))
    );
    expect(next.blocks[0]!.n).toBe(stored.blocks[1]!.n);
    expect(next.blocks[1]!.n).not.toBe(stored.blocks[0]!.n);
  });
});
