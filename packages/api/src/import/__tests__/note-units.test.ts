/**
 * Segment-first import (plan 4ad38d8f, founder decision 3 of 27 Dec 2026): a
 * note is cut into units, each labelled once. `noteUnits` cuts on the same
 * walk as rule 6's `noteSections` (`walkNoteSections`).
 *
 * The fixtures have the real notes' shapes in neutral words: numbered points
 * with "-" bullets at the same column (restarts at "1.", a title one space
 * in, an empty "7. ", a block repeated word for word); "## A" over "### a1"
 * and bare "###" ideas with blank lines between every line; "+ PROS" /
 * "+ CONS" lists inside numbered points; "key: value" lines; a long paragraph
 * with no heading; a stub; front matter and tags lines; French accents.
 */
import { describe, it, expect } from "vitest";
import {
  noteUnits,
  LABEL_HEADING_MAX,
  LABEL_UNIT_TEXT_MAX,
  STUB_NOTE_MAX_CHARS,
  type NoteUnit,
} from "../note-units.js";
import { noteSections, walkNoteSections } from "../extracted-records.js";

const PATH = "Projects/Sample/Sample.md";

/** Every unit is its span of the body, numbered in order. */
function expectSpans(body: string, units: NoteUnit[]) {
  units.forEach((u, i) => {
    expect(u.n).toBe(i + 1);
    expect(body.slice(u.start, u.end)).toBe(u.text);
    if (i > 0) expect(u.start).toBeGreaterThanOrEqual(units[i - 1]!.end);
  });
}

const brief = (units: NoteUnit[]) =>
  units.map((u) => [u.type, u.headingPath.join(" > "), u.text]);

const POINTS = [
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
  "",
  "Some closing words after the last block, long enough to pass the stub size. ".repeat(
    4
  ),
].join("\n");

describe("numbered points with their bullets", () => {
  const units = noteUnits(POINTS, PATH);

  it("gives one point unit per numbered title with its sub-bullets", () => {
    expectSpans(POINTS, units);
    expect(brief(units).slice(0, 9)).toEqual([
      ["paragraph", "", "Date: 01/01/2000"],
      ["bullet", "", "1. First topic"],
      [
        "point",
        "",
        "2. Alpha topic  \n- Alpha line one of the call\n- Alpha line two of the call",
      ],
      ["point", "", "3. Beta topic  \n- Beta line one    \n- Beta line two"],
      ["point", "", "1. Gamma topic  \n- Gamma line one\n- Gamma line two"],
      ["point", "", "2. Delta topic\n- Delta line one"],
      ["bullet", "", "3. Title only"],
      ["point", "", "4. Epsilon topic\n- Epsilon line one"],
      ["point", "", "1. Gamma topic  \n- Gamma line one\n- Gamma line two"],
    ]);
  });

  it("an empty item is no unit, and a repeated block gets keys of its own", () => {
    expect(units.some((u) => u.text.trim() === "7.")).toBe(false);
    const gammas = units.filter((u) => u.text.startsWith("1. Gamma"));
    expect(gammas).toHaveLength(2);
    expect(gammas[0]!.key).not.toBe(gammas[1]!.key);
    expect(new Set(units.map((u) => u.key)).size).toBe(units.length);
  });
});

const AMBITIONS = [
  "#Started_tag",
  "",
  "3 offers:",
  "",
  "- plain clients: for simple storage",
  "",
  "- pro: another contract with a payment address",
  "",
  "- every offer takes payment outside tokens",
  "",
  "A line after the list ⇒ contract etc",
  "",
  "---",
  "## Ambitions",
  "",
  "### Build a sharing platform for:",
  "",
  "- Firms",
  "",
  "- Schools",
  "",
  "### Added to file readers with assistant help",
  "",
  "### Storage deals for services like editors, etc...",
  "",
  "### Making an API",
  "",
  "  ",
  "",
  "About:",
  "",
  "---",
  "",
  "## Next part",
  "Text under the next part.",
].join("\n");

describe('"## A" over "### a1" and bare "###" ideas', () => {
  const units = noteUnits(AMBITIONS, PATH);

  it("cuts a lead-in with its list, the list under its heading path, and each bare idea as a section", () => {
    expectSpans(AMBITIONS, units);
    expect(brief(units)).toEqual([
      [
        "bullets",
        "",
        "3 offers:\n\n- plain clients: for simple storage\n\n- pro: another contract with a payment address\n\n- every offer takes payment outside tokens",
      ],
      ["paragraph", "", "A line after the list ⇒ contract etc"],
      [
        "bullets",
        "Ambitions > Build a sharing platform for:",
        "- Firms\n\n- Schools",
      ],
      ["section", "Ambitions", "Added to file readers with assistant help"],
      [
        "section",
        "Ambitions",
        "Storage deals for services like editors, etc...",
      ],
      // "About:" introduces nothing: the heading stays an idea of its own.
      ["section", "Ambitions", "Making an API"],
      ["paragraph", "Next part", "Text under the next part."],
    ]);
  });

  it("a tags-only line and a rule are no unit", () => {
    expect(units.some((u) => u.text.includes("#Started_tag"))).toBe(false);
    expect(units.some((u) => u.text.includes("---"))).toBe(false);
  });
});

const PROS_CONS = [
  "## R&D:",
  "",
  "Notes on how we keep the tools.",
  "",
  "1. For each tool:",
  "",
  "A register maps each tool to a random number",
  "",
  "+ How to keep the number V2",
  "",
  "The problem is that the lock is on the shed. If the shed is shared, the number is shared too",
  "",
  "Shared rules:",
  "",
  "+ Group (members)",
  "",
  "Members and their rights, and:",
  "",
  "+ making vouchers with a chosen count",
  "",
  "+ making vouchers owned by the register ",
  "",
  "The register decides who can borrow",
  "",
  "+ Tool storage:",
  "",
  "1. Making vouchers:",
  "",
  "+ PROS",
  "",
  "- It can be copied very easily",
  "",
  "- Cheaper than the other way",
  "",
  "+ CONS",
  "",
  "- Where to keep the number in it ?",
  "",
  "-",
  "",
  "+ FACT",
  "",
  "1. A table between members and tools",
  "",
  "+ PROS",
  "",
  "-",
  "",
  "+ CONS",
  "",
  "- Lacks the first way",
  "",
  "+ FACT",
  "",
  "- Easier for joins",
].join("\n");

describe('"+ PROS" / "+ CONS" lists inside numbered points', () => {
  const units = noteUnits(PROS_CONS, PATH);

  it("keeps each point whole, its PROS and CONS included, and drops a label left at its end", () => {
    expectSpans(PROS_CONS, units);
    expect(units.map((u) => u.type)).toEqual([
      "paragraph",
      "point",
      "point",
      "point",
      "point",
      "point",
    ]);
    expect(units.every((u) => u.headingPath.join() === "R&D:")).toBe(true);
    const [, perFile, v2, group, making, table] = units;
    expect(perFile!.text).toBe(
      "1. For each tool:\n\nA register maps each tool to a random number"
    );
    expect(v2!.text.startsWith("+ How to keep the number V2")).toBe(true);
    expect(v2!.text.endsWith("the number is shared too")).toBe(true);
    // "+ making vouchers owned..." goes on with the list above it.
    expect(group!.text).toBe(
      "+ Group (members)\n\nMembers and their rights, and:\n\n+ making vouchers with a chosen count\n\n+ making vouchers owned by the register \n\nThe register decides who can borrow"
    );
    expect(making!.text.startsWith("1. Making vouchers:\n\n+ PROS")).toBe(true);
    expect(making!.text).toContain("- Cheaper than the other way");
    expect(making!.text).toContain("+ CONS");
    expect(making!.text.endsWith("+ FACT")).toBe(true);
    // "- Easier for joins" under "+ FACT" is its item, not a new point.
    expect(table!.text.startsWith("1. A table between members and tools")).toBe(
      true
    );
    expect(table!.text.endsWith("+ FACT\n\n- Easier for joins")).toBe(true);
  });
});

const STACK = [
  "With some reading about tools, runtimes, packages, etc...",
  "",
  "## Web",
  "runtime: fast",
  "framework: NextThing",
  "for API : ?? (try Light)",
  "",
  "",
  "### Batch Import Jobs:",
  "![[Pasted image 20000101.png]]",
  "",
].join("\n");

describe('"key: value" lines', () => {
  const units = noteUnits(STACK, PATH);

  it("a run of them is one keyvalue unit; a heading over a lone embed is a section", () => {
    expectSpans(STACK, units);
    expect(brief(units)).toEqual([
      [
        "paragraph",
        "",
        "With some reading about tools, runtimes, packages, etc...",
      ],
      [
        "keyvalue",
        "Web",
        "runtime: fast\nframework: NextThing\nfor API : ?? (try Light)",
      ],
      ["section", "Web", "Batch Import Jobs:"],
    ]);
  });

  it("a single key: value line is a paragraph", () => {
    expect(noteUnits(POINTS, PATH)[0]!.type).toBe("paragraph");
  });
});

const SENTENCE =
  "The team kept a small ledger of the work it took on each week and read it out loud. ";
const LONG_PROSE = Array.from(
  { length: 9 },
  (_, i) => `Point ${i + 1}: ${SENTENCE}`
)
  .join("")
  .trim();

describe("prose", () => {
  it("a paragraph over the limit with no heading splits into units of 2 to 4 sentences", () => {
    expect(LONG_PROSE.length).toBeGreaterThan(700);
    const units = noteUnits(LONG_PROSE, PATH);
    expectSpans(LONG_PROSE, units);
    expect(units.length).toBeGreaterThan(1);
    for (const u of units) {
      expect(u.type).toBe("sentences");
      expect(u.headingPath).toEqual([]);
      const sentences = u.text.split(/(?<=\.)\s+/).length;
      expect(sentences).toBeGreaterThanOrEqual(2);
      expect(sentences).toBeLessThanOrEqual(4);
    }
    // Together they are the whole paragraph, in order.
    expect(units.map((u) => u.text).join(" ")).toBe(LONG_PROSE);
  });

  it("short paragraphs under one heading are one unit; past the limit, one unit per paragraph", () => {
    const short = ["## Money", "", "Two lines.", "", "Third line."].join("\n");
    expect(brief(noteUnits(short + "\n\n## Other\nText.", PATH))).toEqual([
      ["paragraph", "Money", "Two lines.\n\nThird line."],
      ["paragraph", "Other", "Text."],
    ]);
    const day = [
      "# A day",
      ...Array.from({ length: 8 }, () => SENTENCE.trim()),
    ].join("\n\n");
    const units = noteUnits(day, PATH);
    expectSpans(day, units);
    expect(units).toHaveLength(8);
    expect(units.every((u) => u.type === "paragraph")).toBe(true);
  });
});

describe("bullet groups", () => {
  it("every bullet a full sentence gives one unit per bullet", () => {
    const body = [
      "## Steps",
      "1. Switch the machine off and wait a while.",
      "2. Hold the green button while switching it back on.",
      "3. Print the test page from the menu to confirm.",
      "",
      "## Open",
      "- Should we offer one month or two weeks ?",
    ].join("\n");
    const units = noteUnits(body, PATH);
    expectSpans(body, units);
    expect(units.map((u) => [u.type, u.headingPath[0]])).toEqual([
      ["bullet", "Steps"],
      ["bullet", "Steps"],
      ["bullet", "Steps"],
      ["bullet", "Open"],
    ]);
  });

  it("an indented line under a bullet stays in the group; prose after it does not", () => {
    const body = [
      "## Particles",
      "### Made of (3):",
      "- Small one",
      "- Pieces : up and down",
      "",
      "\tA big one is made of 2 up and 1 down",
      "",
      "### Others:",
      "The mill sells 2 other sets, packed like the first:",
      "- Small < Middle < Large",
      "- Up < Side < Top",
      "",
      "But the other sets are unstable, and nobody knows why.",
    ].join("\n");
    const units = noteUnits(body, PATH);
    expectSpans(body, units);
    expect(brief(units)).toEqual([
      [
        "bullets",
        "Particles > Made of (3):",
        "- Small one\n- Pieces : up and down\n\n\tA big one is made of 2 up and 1 down",
      ],
      [
        "bullets",
        "Particles > Others:",
        "The mill sells 2 other sets, packed like the first:\n- Small < Middle < Large\n- Up < Side < Top",
      ],
      [
        "paragraph",
        "Particles > Others:",
        "But the other sets are unstable, and nobody knows why.",
      ],
    ]);
  });
});

describe("headings with nothing under them", () => {
  it("a bare heading before one of its level, and at the end, is a section unit", () => {
    const body = [
      "# Basis",
      "## Kinds",
      "### Neutral one",
      "",
      "### Others:",
      "Some text.",
      "",
      "## [[Linked idea]]",
      "",
    ].join("\n");
    const units = noteUnits(body, PATH);
    expectSpans(body, units);
    expect(brief(units)).toEqual([
      ["section", "Basis > Kinds", "Neutral one"],
      ["paragraph", "Basis > Kinds > Others:", "Some text."],
      ["section", "Basis", "[[Linked idea]]"],
    ]);
  });
});

describe('a "#" heading after a list that ends on a short line and a rule', () => {
  const tail = ["", "---", "", "# Next", "Some text here."];
  const bullets = ["## List", "- Rye", "- Barley", "- Oats", ...tail].join(
    "\n"
  );
  const numbered = ["## List", "1. Rye", "2. Barley", "3. Oats", ...tail].join(
    "\n"
  );

  it("walkNoteSections starts a new section at the heading", () => {
    const walked = walkNoteSections(bullets);
    expect(walked.map((s) => s.first)).toEqual([0, 3, 7]);
    expect(walked.at(-1)!.lines).toEqual(["# Next", "Some text here."]);
  });

  it("keeps every bullet, under its own heading", () => {
    const units = noteUnits(bullets, PATH);
    expectSpans(bullets, units);
    expect(brief(units)).toEqual([
      ["bullets", "List", "- Rye\n- Barley\n- Oats"],
      ["paragraph", "Next", "Some text here."],
    ]);
  });

  it("keeps every numbered item, under its own heading", () => {
    const units = noteUnits(numbered, PATH);
    expectSpans(numbered, units);
    expect(brief(units)).toEqual([
      ["bullets", "List", "1. Rye\n2. Barley\n3. Oats"],
      ["paragraph", "Next", "Some text here."],
    ]);
  });

  it("a lone short bullet after prose is a point that stops before the heading", () => {
    const body = ["## List", "Grain for the week.", "", "- Oats", ...tail].join(
      "\n"
    );
    const units = noteUnits(body, PATH);
    expectSpans(body, units);
    expect(brief(units)).toEqual([
      ["paragraph", "List", "Grain for the week."],
      ["point", "List", "- Oats"],
      ["paragraph", "Next", "Some text here."],
    ]);
  });
});

describe("stubs (decision 3)", () => {
  it("a note under 600 characters with fewer than 2 headings stays a note", () => {
    const one = "## Only\n" + "Short words here. ".repeat(10);
    expect(one.length).toBeLessThan(STUB_NOTE_MAX_CHARS);
    expect(noteUnits(one, PATH)).toEqual([]);
    expect(noteUnits("Apply only on pieces like:\n- One\n- Two", PATH)).toEqual(
      []
    );
  });

  it("a short link list with words beside its links is cut, line by line", () => {
    const body = [
      "Links kept for later.",
      "",
      "- https://example.net/compost : a compost guide, to read before Tuesday.",
      "- https://example.com/typing : a typing speed test.",
    ].join("\n");
    expect(body.length).toBeLessThan(STUB_NOTE_MAX_CHARS);
    const units = noteUnits(body, PATH);
    expectSpans(body, units);
    expect(units.map((u) => u.text)).toEqual(
      body.split("\n\n").flatMap((b) => b.split("\n"))
    );
  });

  it("a short list of bare links stays a note", () => {
    const bare = "- https://example.org/a\n- <https://example.org/b>";
    expect(noteUnits(bare, PATH)).toEqual([]);
  });

  it("two headings, or 600 characters, are enough to cut", () => {
    expect(noteUnits("## One\nText.\n## Two\nMore.", PATH)).toHaveLength(2);
    const long = "Words of a long note. ".repeat(30);
    expect(long.trim().length).toBeGreaterThanOrEqual(STUB_NOTE_MAX_CHARS);
    expect(noteUnits(long, PATH).length).toBeGreaterThan(0);
  });
});

describe("front matter, tags and accents", () => {
  const body = [
    "---",
    "title: Lecture",
    "# not a heading",
    "---",
    "#lecture #livre",
    "",
    "Livre : *La ville douce*, une autrice (essai, 2019). Lu en été.",
    "",
    "## Thèse centrale",
    "Une ville pensée pour la marche rend les gens plus heureux, dit-elle.",
    "",
    "## Citations",
    "> « Une rue n'est pas un tuyau, c'est une pièce de la maison. »",
  ].join("\n");
  const units = noteUnits(body, PATH);

  it("front matter and tags lines are no unit; spans index the raw body", () => {
    expectSpans(body, units);
    expect(brief(units)).toEqual([
      [
        "paragraph",
        "",
        "Livre : *La ville douce*, une autrice (essai, 2019). Lu en été.",
      ],
      [
        "paragraph",
        "Thèse centrale",
        "Une ville pensée pour la marche rend les gens plus heureux, dit-elle.",
      ],
      [
        "paragraph",
        "Citations",
        "> « Une rue n'est pas un tuyau, c'est une pièce de la maison. »",
      ],
    ]);
  });

  it("a heading inside front matter does not count toward the stub rule", () => {
    const fm = "---\n# a\n# b\n---\nShort.";
    expect(noteUnits(fm, PATH)).toEqual([]);
  });

  it("accents written decomposed give the same keys", () => {
    const keys = noteUnits(body.normalize("NFD"), PATH).map((u) => u.key);
    expect(keys).toEqual(units.map((u) => u.key));
  });
});

describe("the AI service's refusal limits", () => {
  const crates = Array.from(
    { length: 200 },
    (_, i) => `- crate ${i + 1} holds spare parts for the bench by the window`
  ).join("\n");

  it("cuts a long list into units that fit, at line ends, losing nothing", () => {
    expect(crates.length).toBeGreaterThan(11000);
    const units = noteUnits(crates, PATH);
    expectSpans(crates, units);
    expect(units.length).toBeGreaterThan(1);
    for (const u of units)
      expect(u.text.length).toBeLessThanOrEqual(LABEL_UNIT_TEXT_MAX);
    expect(units.map((u) => u.text).join("\n")).toBe(crates);
    expect(new Set(units.map((u) => u.key)).size).toBe(units.length);
  });

  it("cuts a single over-long line at a word", () => {
    const line = "lantern ".repeat(1500).trim();
    const units = noteUnits(line, PATH);
    expectSpans(line, units);
    for (const u of units)
      expect(u.text.length).toBeLessThanOrEqual(LABEL_UNIT_TEXT_MAX);
    expect(units.map((u) => u.text).join(" ")).toBe(line);
  });

  it("clamps a long heading-path entry", () => {
    const body = `## ${"orchard ".repeat(50).trim()}\nText.\n## Other\nMore.`;
    const title = noteUnits(body, PATH)[0]!.headingPath[0]!;
    expect(title.length).toBeLessThanOrEqual(LABEL_HEADING_MAX);
    expect(title.endsWith("orchard…")).toBe(true);
  });
});

describe("fenced code", () => {
  it("no line inside a fence is a heading or a list item", () => {
    const code = [
      "```bash",
      "# install",
      "- the flag list.",
      "",
      "# run it",
      "```",
    ].join("\n");
    const other = ["~~~", "```", "# still code", "~~~"].join("\n");
    const body = `## Setup\nSteps below.\n\n${code}\n\n## Next\n${other}`;
    const units = noteUnits(body, PATH);
    expectSpans(body, units);
    expect(brief(units)).toEqual([
      ["paragraph", "Setup", `Steps below.\n\n${code}`],
      ["paragraph", "Next", other],
    ]);
    expect(walkNoteSections(body)).toHaveLength(2);
  });
});

describe("described link lists", () => {
  it("gives one unit per described link line, final period or not", () => {
    const body = [
      "Links kept for later.",
      "",
      "- https://example.net/compost a compost guide",
      "- https://example.com/typing a typing speed test",
      "- https://example.org/a",
      "- https://example.org/b",
    ].join("\n");
    const units = noteUnits(body, PATH);
    expectSpans(body, units);
    expect(units.map((u) => [u.type, u.text])).toEqual([
      ["paragraph", "Links kept for later."],
      ["bullet", "- https://example.net/compost a compost guide"],
      ["bullet", "- https://example.com/typing a typing speed test"],
      ["bullets", "- https://example.org/a\n- https://example.org/b"],
    ]);
  });
});

describe("stable keys", () => {
  const base = AMBITIONS;
  const units = noteUnits(base, PATH);

  it("a whitespace-only change elsewhere keeps every key, while spans move", () => {
    const edited = base
      .replace("## Ambitions", "\n\n## Ambitions   ")
      .replace("- Firms", "-   Firms");
    const after = noteUnits(edited, PATH);
    expect(after.map((u) => u.key)).toEqual(units.map((u) => u.key));
    expect(after[2]!.start).not.toBe(units[2]!.start);
    expectSpans(edited, after);
  });

  it("a change in a unit's own text changes its key only", () => {
    const edited = base.replace("- Schools", "- Libraries");
    const after = noteUnits(edited, PATH);
    const changed = after
      .map((u, i) => (u.key === units[i]!.key ? null : i))
      .filter((i) => i !== null);
    expect(changed).toEqual([2]);
  });

  it("the same text under another heading, or in another note, has another key", () => {
    const a = noteUnits("## One\nSame text.\n## Two\nSame text.", PATH);
    expect(a[0]!.key).not.toBe(a[1]!.key);
    const b = noteUnits("## One\nSame text.\n## Two\nSame text.", "Other.md");
    expect(b[0]!.key).not.toBe(a[0]!.key);
  });
});

describe("one walk for sections and units", () => {
  it("walkNoteSections puts every line in exactly one section, as noteSections reads them", () => {
    for (const body of [POINTS, AMBITIONS, PROS_CONS, STACK, LONG_PROSE]) {
      const walked = walkNoteSections(body);
      expect(walked.flatMap((s) => s.lines)).toEqual(body.split("\n"));
      walked.forEach((s, i) => {
        expect(s.roles).toHaveLength(s.lines.length);
        if (i > 0)
          expect(s.first).toBe(
            walked[i - 1]!.first + walked[i - 1]!.lines.length
          );
      });
      expect(walked.map((s) => [s.sentences, s.titled])).toEqual(
        noteSections(body).map((s) => [s.sentences, s.titled])
      );
    }
  });
});

describe("a long note", () => {
  it("is cut in linear time", () => {
    const body = `a b c d${". ".repeat(99_000)}`;
    const started = performance.now();
    const units = noteUnits(body, PATH);
    expect(performance.now() - started).toBeLessThan(2_000);
    expectSpans(body, units);
  });
});
