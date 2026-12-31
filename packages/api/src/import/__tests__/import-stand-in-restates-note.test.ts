/**
 * Round 31 of the import dogfood: an older copy of a note (`isNoteStandIn`)
 * takes in only an idea that restates the note, titled as the note or as the
 * copy (`import-stable-identity.ts` `settleAgainstPod`). The copy holds every
 * passage of the note, so a passage or title words found in it say nothing:
 * both round-30 runs lost three section ideas of The country loaf.md this
 * way. The real shape in neutral words: a note of several titled sections
 * ("#", "##", "###", a list, an indented pair of lines, a ">" line), and an
 * older record whose body rewords the whole note, headings dropped and lines
 * joined with ";", as an earlier import wrote it.
 */
import { describe, it, expect } from "vitest";
import type { CompositeProposalOperation } from "@synap-core/types/proposals";
import { settleAgainstPod } from "../import-stable-identity.js";
import { variantTitleKey } from "../import-deep.js";

const NOTE = "00000000-0000-4000-8000-0000000000a1";
const COPY = "00000000-0000-4000-8000-0000000000b2";
const PART = "00000000-0000-4000-8000-0000000000c3";

const NOTE_TEXT = [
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
  "- Low kernel < Odd < Base",
  "",
  "But the other 2 sets are unstable, and quickly turn into the first set. And we do not know why the 2nd and 3rd sets exist.",
  "",
  "## Carriers: force => 4",
  ">Each force has its own carrier",
  "",
  "- Glints, responsible of the bright force",
  "- Binders, responsible of the tight force",
].join("\n");

// An earlier import's rewording of the whole note.
const REWORDED = [
  "#Tag_one #Tag_two",
  "",
  "Watch the ground model (video link: https://example.org/watch?v=abc)",
  "",
  "Ground of all: parts",
  "",
  "Grains: stuff/matter => 12",
  "",
  "The ones we are made of (3): Ember; Kernels top and low. A cluster is 2 top kernels and 1 low kernel. A core is 1 top kernel and 2 low kernels.",
  "",
  "Drifter.",
  "",
  "Other grains: two other sets act like the first four: Ember < Flare < Blaze; Low < Odd < Base kernel. The 2nd and 3rd sets are unstable and quickly turn into the first set. Why the 2nd and 3rd sets exist is unknown.",
  "",
  "Carriers: force => 4. Each force has its own carrier: Glints (bright force); Binders (tight force).",
].join("\n");

const COPY_TITLE = "Ground model parts: grains and carriers overview";

type Op = CompositeProposalOperation;

const IDEAS: Array<[string, string]> = [
  [
    "A cluster is two top kernels and one low",
    "\tA cluster is made of 2 top kernels and 1 low",
  ],
  [
    "Later sets of grains turn into the first",
    "But the other 2 sets are unstable, and quickly turn into the first set.",
  ],
  ["Each force has its own carrier", ">Each force has its own carrier"],
  ["The ground model", "# Ground of all: parts"],
  [COPY_TITLE, "## Grains: stuff/matter => 12"],
];

const run = (): Op[] => [
  {
    op: "create_entity",
    ref: "src0",
    profileSlug: "note",
    title: "The ground model",
    content: NOTE_TEXT,
    existingEntityId: NOTE,
  },
  ...IDEAS.flatMap(([title, content], i): Op[] => [
    {
      op: "create_entity",
      ref: `e${i}`,
      profileSlug: "knowledge",
      title,
      content,
    },
    {
      op: "create_relation",
      type: "derived_from",
      sourceRef: `e${i}`,
      targetRef: "src0",
    },
  ]),
];

const settle = (older: Array<Record<string, unknown>>) =>
  settleAgainstPod(
    run(),
    {
      drawnBefore: new Map([[NOTE, older as never]]),
      edges: [],
    },
    variantTitleKey
  );

const copy = {
  id: COPY,
  kind: "note",
  title: COPY_TITLE,
  properties: {},
  body: { content: REWORDED },
};

describe("an older copy of the note takes in only an idea restating the note", () => {
  it("section ideas are made; ideas titled as the note or the copy fold", () => {
    const out = settle([copy]);
    expect([...out.folded.values()]).toEqual(["The ground model", COPY_TITLE]);
    expect(out.linkedRefs.size).toBe(0);
    const made = out.operations.flatMap((op) =>
      op.op === "create_entity" && !op.existingEntityId ? [op.title] : []
    );
    expect(made).toEqual([
      "A cluster is two top kernels and one low",
      "Later sets of grains turn into the first",
      "Each force has its own carrier",
    ]);
    // A made idea keeps what draws it from its note.
    expect(out.operations).toContainEqual({
      op: "create_relation",
      type: "derived_from",
      sourceRef: "e0",
      targetRef: "src0",
    });
  });

  it("a real older record of one idea is still linked", () => {
    const part = {
      id: PART,
      kind: "knowledge",
      title: "A cluster is two top kernels and one low kernel",
      properties: {},
      body: { content: "A cluster is 2 top kernels and 1 low kernel." },
    };
    const out = settle([copy, part]);
    expect([...out.linkedRefs]).toEqual(["e0"]);
    expect(out.operations).toContainEqual(
      expect.objectContaining({ ref: "e0", existingEntityId: PART })
    );
  });
});
