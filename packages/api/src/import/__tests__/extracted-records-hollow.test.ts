/**
 * A drawn record stands on the note's text: a description alone makes none,
 * and a claim states no number its passage does not (`extracted-records.ts`).
 */
import { describe, it, expect } from "vitest";
import {
  deepStructureImportItems,
  type StructureCapableClient,
} from "../import-deep.js";
import type { ImportItem } from "../import-items.js";
import { reviewExtractedRecord, sourceText } from "../extracted-records.js";

const SLUGS = new Set(["note", "knowledge", "company"]);

const NOTE = [
  "3 services:",
  "- clients: simple lending, paid outside the app",
  "- pro: a different contract with no deposit",
  "",
  "## Ambitions",
  "Create a platform of tool sharing organisations for schools and workshops.",
  "Each school keeps its own lockers. Tools stay visible to their owner only.",
  "",
  "## Starters: levain => 4",
  ">Each dough as is own starter",
  "- Poolish, responsible of fermentation",
  "",
  "## Notes",
  // Long enough that no record is taken for the note restated.
  "An unrelated paragraph about memberships, lockers and their rotation. ".repeat(
    12
  ),
].join("\n");

const AMBITIONS = {
  tempId: "a",
  profileSlug: "note",
  title: "Lantern product ambitions for tool sharing platform",
  description: "Ambitions list for Lantern: a tool-sharing platform.",
  confidence: 1,
};

const run = async (
  entities: unknown[],
  resolveExisting?: () => Promise<string | null>
) => {
  const item: ImportItem = {
    title: "Lantern",
    path: [],
    metadata: {},
    body: NOTE,
    links: [],
    labels: [],
    sourceFile: "Lantern.md",
  };
  const client: StructureCapableClient = {
    async structure() {
      return { entities, relations: [] } as never;
    },
  };
  const out = await deepStructureImportItems(
    [item],
    client,
    {
      validSlugs: SLUGS,
      ...(resolveExisting ? { resolveExisting } : {}),
    },
    { logger: { warn: () => {} } }
  );
  return {
    stats: out.stats,
    drawn: out.operations.flatMap((o) =>
      o.op === "create_entity" && o.ref !== "src0" ? [o] : []
    ),
  };
};

describe("a record drawn out of a note carries its passage", () => {
  it("a description alone is not the note's text: not made", async () => {
    const out = await run([AMBITIONS]);
    expect(out.drawn).toEqual([]);
    expect(out.stats.extractedDropped["no-own-content"]).toBe(1);
    expect(out.stats.extractedWithoutExcerpt).toBe(0);
  });

  it("with its passage it is made", async () => {
    const passage =
      "Create a platform of tool sharing organisations for schools and workshops.";
    const out = await run([{ ...AMBITIONS, excerpt: passage }]);
    expect(out.drawn.map((o) => o.content)).toEqual([passage]);
  });

  it("in an atomic note it restates the note, it is not merely empty", () => {
    const v = reviewExtractedRecord(
      {
        slug: "knowledge",
        title: "Deposits are split",
        description: "A rewording of the note.",
      },
      sourceText("Each deposit is split in two parts."),
      SLUGS,
      { sourceTitle: "Deposits" }
    );
    expect(v.dropReason).toBe("restates-note");
  });

  it("one the pod already holds is still linked to it", async () => {
    const out = await run([AMBITIONS], async () => "held-1");
    expect(out.drawn.map((o) => o.existingEntityId)).toEqual(["held-1"]);
  });
});

describe("a claim states no number its passage does not", () => {
  const review = (ek_claim: string, excerpt: string) =>
    reviewExtractedRecord(
      {
        slug: "knowledge",
        title: "Each regular dough is raised by its own starter",
        excerpt,
        properties: { ek_claim },
      },
      sourceText(NOTE),
      SLUGS
    );

  it.each([
    "Each of the four regular doughs is raised by its own starter.",
    "Each of the 4 regular doughs has a starter.",
    "Chacune des quatre doughs a son starter.",
  ])("drops the claim, keeps the record: %s", (claim) => {
    const v = review(claim, ">Each dough as is own starter");
    expect(v.keep).toBe(true);
    expect(v.properties).not.toHaveProperty("ek_claim");
    expect(v.inventedFields).toEqual(["ek_claim"]);
  });

  it.each([
    [
      "Lantern offers three service tiers for lending.",
      "3 services:\n- clients: simple lending, paid outside the app",
    ],
    [
      "There are 4 doughs among the starters.",
      "## Starters: levain => 4\n>Each dough as is own starter",
    ],
  ])("keeps a claim whose number is in its passage: %s", (claim, excerpt) => {
    const v = review(claim, excerpt);
    expect(v.properties.ek_claim).toBe(claim);
    expect(v.inventedFields).toEqual([]);
  });
});
