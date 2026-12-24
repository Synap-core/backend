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
  "- clients: simple storage, paid outside crypto",
  "- pro: a different contract with no owner",
  "",
  "## Ambitions",
  "Create a platform of file sharing organisations for companies and libraries.",
  "Each library keeps its own keys. Files stay readable by their owner only.",
  "",
  "## Bosons: force => 4",
  ">Each force as is own boson",
  "- Photons, responsible of electromagnetism",
  "",
  "## Notes",
  // Long enough that no record is taken for the note restated.
  "An unrelated paragraph about wallets, keys and their rotation. ".repeat(12),
].join("\n");

const AMBITIONS = {
  tempId: "a",
  profileSlug: "note",
  title: "Hashguard product ambitions for file sharing platform",
  description: "Ambitions list for Hashguard: a file-sharing platform.",
  confidence: 1,
};

const run = async (
  entities: unknown[],
  resolveExisting?: () => Promise<string | null>
) => {
  const item: ImportItem = {
    title: "Hashguard",
    path: [],
    metadata: {},
    body: NOTE,
    links: [],
    labels: [],
    sourceFile: "Hashguard.md",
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
      "Create a platform of file sharing organisations for companies and libraries.";
    const out = await run([{ ...AMBITIONS, excerpt: passage }]);
    expect(out.drawn.map((o) => o.content)).toEqual([passage]);
  });

  it("in an atomic note it restates the note, it is not merely empty", () => {
    const v = reviewExtractedRecord(
      {
        slug: "knowledge",
        title: "Keys are split",
        description: "A rewording of the note.",
      },
      sourceText("Each key is split in two parts."),
      SLUGS,
      { sourceTitle: "Keys" }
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
        title: "Each fundamental force is carried by its own boson",
        excerpt,
        properties: { ek_claim },
      },
      sourceText(NOTE),
      SLUGS
    );

  it.each([
    "Each of the four fundamental forces is mediated by its own boson.",
    "Each of the 4 fundamental forces has a boson.",
    "Chacune des quatre forces a son boson.",
  ])("drops the claim, keeps the record: %s", (claim) => {
    const v = review(claim, ">Each force as is own boson");
    expect(v.keep).toBe(true);
    expect(v.properties).not.toHaveProperty("ek_claim");
    expect(v.inventedFields).toEqual(["ek_claim"]);
  });

  it.each([
    [
      "Hashguard offers three service tiers for storage.",
      "3 services:\n- clients: simple storage, paid outside crypto",
    ],
    [
      "There are 4 forces among the bosons.",
      "## Bosons: force => 4\n>Each force as is own boson",
    ],
  ])("keeps a claim whose number is in its passage: %s", (claim, excerpt) => {
    const v = review(claim, excerpt);
    expect(v.properties.ek_claim).toBe(claim);
    expect(v.inventedFields).toEqual([]);
  });
});
