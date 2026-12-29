/**
 * An excerpt carries its record (round 24, real vault import): headings
 * alone (round 31: two of them, each its own section), a stray unrelated
 * line and a lone word are refused; a company with
 * no passage gets the one naming it; every record made without a body is
 * counted. `extracted-records.ts` rule 7.
 */
import { describe, it, expect, vi } from "vitest";
import {
  deepStructureImportItems,
  type StructureCapableClient,
} from "../import-deep.js";
import type { ImportItem } from "../import-items.js";
import {
  ATOMIC_NOTE_MAX_CHARS,
  reviewExtractedRecord,
  sourceText,
} from "../extracted-records.js";

const SLUGS = new Set(["note", "research", "knowledge", "company", "question"]);

const NOTE = [
  "## Flours: farine/flour => 12",
  "- Rye and grain make us up.",
  "",
  "Shared rules:",
  "",
  "+ Committee (members)",
  "",
  "+ How to share the padlock",
  "",
  "### Brimo:",
  "Rattan basketry => the carrier solution for bike baskets",
  "",
  "### Pedal'Art",
  "Saddle repair",
  "### Steel frames for tandems",
  "### Cork grips reused at scale",
  "### Spoke cyclery",
  "tandem",
  "",
  "C'est dans cette optique que nous avons opté pour la création d'un carnet de prêt",
  "",
  "A long unrelated paragraph about locker numbers and their rotation, written at some length so the note is not tiny.",
  "Another paragraph about memberships, treasurers and fees, also long enough to keep every section a minority of the note.",
  "A third paragraph about spare parts, repairs, deliveries and storage, so that the note is past the atomic size.",
  "A last paragraph on the roadmap, the hiring plan and the partners met at the fair, written only to add some length.",
].join("\n");

const review = (slug: string, title: string, excerpt?: string) =>
  reviewExtractedRecord(
    {
      slug,
      title,
      // The evidence that keeps an organisation one (rule 4).
      ...(slug === "company" ? { description: "A company." } : {}),
      ...(excerpt ? { excerpt } : {}),
    },
    sourceText(NOTE),
    SLUGS
  );

describe("rule 7: an excerpt carries its record", () => {
  it.each([
    // Round 31: a heading over text is read with it (`withSectionText`);
    // two headings with no text are two ideas, not one passage.
    [
      "two headings alone, each an idea of its own",
      "Steel frames and cork grips",
      "### Steel frames for tandems\n### Cork grips reused at scale",
    ],
    [
      "a short passage on another subject",
      "Lantern wheel choice: clincher versus tubeless trade-offs",
      "Shared rules:\n\n+ Committee (members)",
    ],
    ["a single content word", "Padlock sharing", "the padlock"],
  ])("refuses %s", (_, title, excerpt) => {
    const v = review("knowledge", title, excerpt);
    expect(v.excerptRejected).toBe(true);
    expect(v.content).toBeUndefined();
  });

  it("refuses the same heading when the model files it as the body", () => {
    const v = reviewExtractedRecord(
      {
        slug: "knowledge",
        title: "Bread is made of twelve flours",
        content: "## Flours: farine/flour => 12",
      },
      sourceText(NOTE),
      SLUGS
    );
    expect(v.content).toBeUndefined();
  });

  it.each([
    [
      "question",
      "How to share the padlock on the register?",
      "+ How to share the padlock",
    ],
    // Says the name only through the heading it is read under.
    [
      "company",
      "Brimo",
      "Rattan basketry => the carrier solution for bike baskets",
    ],
    // A French sentence under an English title.
    [
      "research",
      "Use a loan logbook for member checks",
      "C'est dans cette optique que nous avons opté pour la création d'un carnet de prêt",
    ],
  ])("keeps the passage of a %s", (slug, title, excerpt) => {
    expect(review(slug, title, excerpt).content).toBe(excerpt);
  });

  it("a company with no passage gets the block naming it", () => {
    expect(review("company", "Spoke cyclery").content).toBe(
      "### Spoke cyclery\ntandem"
    );
    // A refused excerpt gives way to the block too.
    expect(
      review("company", "Pedal'Art", "+ Committee (members)").content
    ).toBe("### Pedal'Art\nSaddle repair");
    expect(review("company", "Nowhere Labs").content).toBeUndefined();
  });

  it("every record made without a body is counted", async () => {
    expect(NOTE.length).toBeGreaterThan(ATOMIC_NOTE_MAX_CHARS);
    const item: ImportItem = {
      title: "Contacts",
      path: [],
      metadata: {},
      body: NOTE,
      links: [],
      labels: [],
      sourceFile: "Contacts.md",
    };
    const client = {
      structure: vi.fn(async () => ({
        entities: [
          {
            tempId: "a",
            profileSlug: "knowledge",
            title: "Bread is made of twelve flours",
            description: "Twelve flours.",
            properties: { ek_claim: "Flours: bread" },
            excerpt:
              "### Steel frames for tandems\n### Cork grips reused at scale",
            confidence: 1,
          },
          {
            tempId: "b",
            profileSlug: "company",
            title: "Spoke cyclery",
            description: "A tandem company.",
            confidence: 1,
          },
          {
            tempId: "c",
            profileSlug: "company",
            title: "Nowhere Labs",
            description: "A company.",
            confidence: 1,
          },
        ],
        relations: [],
      })),
    } as never as StructureCapableClient;
    const out = await deepStructureImportItems(
      [item],
      client,
      { validSlugs: SLUGS },
      { logger: { warn: () => {} } }
    );
    expect(out.stats.extractedWithoutExcerpt).toBe(2);
    expect(out.stats.extractedExcerptRejected).toBe(1);
  });
});
