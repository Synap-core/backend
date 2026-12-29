/**
 * Round 31 of the import dogfood: sections are counted at the deepest heading,
 * and a section is never folded as "no passage carries it" for being quoted
 * by its heading (`extracted-records.ts` `noteSections`, `withSectionText`,
 * `carriesRecord`). Two real shapes, in neutral words: a "## Ambitions"
 * block of six "###" ideas, two with bullets under them and four with no
 * text at all, blank lines between every line; and a physics note whose
 * "## X => 12" heading sits over a "###" heading and a short list. Both runs
 * of round 30 kept 5 records of the first note and none of the second.
 */
import { describe, it, expect, vi } from "vitest";
import {
  noteSections,
  recordsPastSectionLimit,
  reviewExtractedRecord,
  sourceText,
} from "../extracted-records.js";
import {
  deepStructureImportItems,
  type StructureCapableClient,
} from "../import-deep.js";
import type { ImportItem } from "../import-items.js";

const SLUGS = new Set(["note", "knowledge", "question"]);

const FILLER =
  "A long paragraph about locker numbers, memberships and their rotation, so the note is past every short-note rule. ".repeat(
    6
  );

const BARE_IDEAS = [
  "### Added to file readers with assistant help",
  "### Added to tool links like editors, etc... ⇒ plugins",
  "### Storage deals for services like editors, etc...",
];

const AMBITIONS = [
  "#Started_tag",
  "",
  "3 offers:",
  "",
  "- plain clients: simple storage today",
  "",
  "- pro: another contract with no owner",
  "",
  "Token tied to the file ⇒ contract etc",
  "",
  "---",
  "## Ambitions",
  "",
  "### Build a hub of file sharing groups for:",
  "",
  "- Firms",
  "",
  "- Households",
  "",
  "- Libraries",
  "",
  "### Added to token runs, so files earn money:",
  "",
  "- Book shops",
  "",
  "- Solo makers",
  "",
  BARE_IDEAS[0],
  "",
  BARE_IDEAS[1],
  "",
  BARE_IDEAS[2],
  "",
  "### Building an API",
  "",
  "  ",
  "",
  "About:",
  "",
  "---",
  "",
  "## Research:",
  "",
  FILLER,
].join("\n");

const GRAINS = [
  "#Tag_one #Tag_two",
  "",
  "- [Watch the ground model](https://example.org/watch?v=abc)",
  "",
  "",
  "# Ground of all: parts",
  "",
  "## Grains: stuff/matter => 12",
  "",
  "### The ones we are made of (3):",
  "- Ember",
  "- Kernels : top and low",
  "",
  "\tA cluster is made of 2 top kernels and 1 low",
  "\tA core is made of 1 top kernel and 2 low",
  "",
  "### Drifter",
  "",
  "### Other grains:",
  "The mill sells 2 other sets of grains, packed like the first 4:",
  "- Ember < Flare < Blaze",
  "",
  "But the other 2 sets are unstable, and quickly turn into the first set.",
  "",
  "## Carriers: force => 4",
  ">Each force has its own carrier",
  "",
  FILLER,
].join("\n");

const review = (body: string, title: string, excerpt: string) =>
  reviewExtractedRecord(
    { slug: "knowledge", title, excerpt },
    sourceText(body),
    SLUGS,
    { sourceTitle: "Hub", linkedToRecord: false, linkedFromRecords: 0 }
  );

describe("sections are counted at the deepest heading", () => {
  it("each '###' idea under '## Ambitions' is a section, text or not", () => {
    const sections = noteSections(AMBITIONS).map((s) => s.collapsed);
    // The "##" with no text of its own opens the first "###" below it.
    expect(sections).toContain(
      "## Ambitions ### Build a hub of file sharing groups for: - Firms - Households - Libraries"
    );
    // A "###" with nothing under it is a section of its own.
    for (const idea of BARE_IDEAS) expect(sections).toContain(idea);
    expect(sections).toContain("### Building an API About: ---");
    const ideas = sections.filter((s) => /^#{2,3} (?!Research)/.test(s));
    expect(ideas).toHaveLength(6);
  });

  it("a heading with no text over a same-level one is its own section", () => {
    const sections = noteSections(GRAINS).map((s) => s.collapsed);
    expect(sections).toContain("### Drifter");
    expect(sections.some((s) => s.startsWith("### Other grains:"))).toBe(true);
  });

  it("six ideas quoted by their headings each keep their record", () => {
    const excerpts = [
      "### Build a hub of file sharing groups for:",
      "### Added to token runs, so files earn money:",
      ...BARE_IDEAS,
      "### Building an API",
    ];
    const past = recordsPastSectionLimit(
      excerpts.map((excerpt) => ({ keep: true, slug: "knowledge", excerpt })),
      AMBITIONS
    );
    expect([...past.keys()]).toEqual([]);
  });
});

describe("a heading quoted alone is read with the text it opens", () => {
  it("'## Ambitions' carries the record: its section is the body", () => {
    const v = review(
      AMBITIONS,
      "Hub ambitions for file sharing groups",
      "## Ambitions"
    );
    expect(v.keep).toBe(true);
    expect(v.excerptRejected).toBe(false);
    expect(v.content).toBe(
      "## Ambitions\n\n### Build a hub of file sharing groups for:\n\n- Firms\n\n- Households\n\n- Libraries"
    );
  });

  it("'## Grains: stuff/matter => 12' carries the record of twelve grains", () => {
    const v = review(
      GRAINS,
      "Matter is made of twelve grains",
      "## Grains: stuff/matter => 12"
    );
    expect(v.keep).toBe(true);
    expect(v.content).toBe(
      "## Grains: stuff/matter => 12\n\n### The ones we are made of (3):\n- Ember"
    );
  });

  it("a heading with no text under it is the whole idea: its own passage", () => {
    const v = review(
      AMBITIONS,
      "File readers with assistant help",
      BARE_IDEAS[0]!
    );
    expect(v.keep).toBe(true);
    expect(v.content).toBe(BARE_IDEAS[0]);
  });

  it("two bare headings quoted together are two ideas: still refused", () => {
    const v = review(
      AMBITIONS,
      "Plugins and storage deals",
      `${BARE_IDEAS[1]}\n\n${BARE_IDEAS[2]}`
    );
    expect(v.excerptRejected).toBe(true);
    expect(v.content).toBeUndefined();
  });

  it("through the import, the ambitions record is made, not folded", async () => {
    const item: ImportItem = {
      title: "Hub",
      path: [],
      metadata: {},
      body: AMBITIONS,
      links: [],
      labels: [],
      sourceFile: "Hub.md",
    };
    const out = await deepStructureImportItems(
      [item],
      {
        structure: vi.fn(async () => ({
          entities: [
            {
              tempId: "a",
              profileSlug: "knowledge",
              title: "Hub ambitions for file sharing groups",
              excerpt: "## Ambitions",
              confidence: 0.9,
            },
          ],
          relations: [],
        })),
      } as unknown as StructureCapableClient,
      { validSlugs: SLUGS },
      { logger: { warn: () => {} } }
    );
    const made = out.operations.flatMap((o) =>
      o.op === "create_entity" && o.ref !== "src0" ? [o.title] : []
    );
    expect(made).toEqual(["Hub ambitions for file sharing groups"]);
    expect(out.stats.extractedFolded).toEqual([]);
  });
});
