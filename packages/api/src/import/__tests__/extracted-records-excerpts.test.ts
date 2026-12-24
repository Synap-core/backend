/**
 * Round 21 of the import dogfood (document 16637d31): 26 of 33 drawn-out
 * records had no body, research was "concluded / medium" and decisions
 * "accepted" with nothing in the source saying so, a company got
 * `industry: Other`, and short notes were restated as research and knowledge.
 * `extracted-records.ts` rules 6 (widened), 7 (excerpt) and 8 (no invention);
 * the report's honest score (`quality-report.ts`).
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
  verifiedExcerpt,
  withoutInvention,
} from "../extracted-records.js";
import { buildImportQualityReport } from "../quality-report.js";

const SLUGS = new Set([
  "note",
  "research",
  "decision",
  "knowledge",
  "company",
  "task",
]);

const NOTE = [
  "# Store SFTs rather than NFTs",
  "Decision: store files as SFTs.",
  "Pros: fungible per file, cheap to mint.",
  "Cons: fewer marketplaces.",
  "",
  "# Other idea",
  "A long unrelated paragraph about encryption keys and their rotation, written at some length so the note is not tiny.",
  "Another paragraph about wallets, paymasters and fees, also long enough to keep the first section a minority of the note.",
].join("\n");

describe("rule 7: the excerpt is checked against the note", () => {
  const source = sourceText(NOTE);

  it("a passage found in the note (whitespace aside) is the record's body", () => {
    const v = reviewExtractedRecord(
      {
        slug: "decision",
        title: "Store SFTs rather than NFTs",
        excerpt:
          "Pros: fungible per file,   cheap to mint.\nCons: fewer marketplaces.",
      },
      source,
      SLUGS
    );
    expect(v.keep).toBe(true);
    expect(v.excerpt).toContain("Cons: fewer marketplaces.");
    expect(v.content).toBe(v.excerpt);
    expect(v.excerptRejected).toBe(false);
  });

  it("a passage that is not in the note is dropped, never kept", () => {
    const v = reviewExtractedRecord(
      {
        slug: "decision",
        title: "Store SFTs rather than NFTs",
        excerpt: "Pros: fungible per file, cheap to mint and very secure.",
      },
      source,
      SLUGS
    );
    expect(v.excerpt).toBeUndefined();
    expect(v.content).toBeUndefined();
    expect(v.excerptRejected).toBe(true);
    expect(verifiedExcerpt("tiny", source)).toBeUndefined();
  });

  it("is also read from properties.excerpt, and does not stay a property", () => {
    const v = reviewExtractedRecord(
      {
        slug: "knowledge",
        title: "SFT pros",
        properties: { excerpt: "Pros: fungible per file, cheap to mint." },
      },
      source,
      SLUGS
    );
    expect(v.content).toBe("Pros: fungible per file, cheap to mint.");
    expect(v.properties).not.toHaveProperty("excerpt");
  });
});

describe("rule 8: no status, confidence or catch-all the note does not state", () => {
  it("drops status and confidence the excerpt does not state, keeps what it states", () => {
    const { properties, dropped } = withoutInvention(
      {
        researchStatus: "concluded",
        researchConfidence: "medium",
        decisionStatus: "accepted",
        topic: "forces",
      },
      "Status: accepted. The strong force binds quarks."
    );
    expect(dropped.sort()).toEqual(["researchConfidence", "researchStatus"]);
    expect(properties).toEqual({ decisionStatus: "accepted", topic: "forces" });
  });

  it("drops a catch-all value", () => {
    const { properties, dropped } = withoutInvention(
      { industry: "Other", note: "Unknown", name: "Cilkoa" },
      undefined
    );
    expect(dropped.sort()).toEqual(["industry", "note"]);
    expect(properties).toEqual({ name: "Cilkoa" });
  });

  it("a record with no excerpt loses every status it was given", () => {
    const v = reviewExtractedRecord(
      {
        slug: "research",
        title: "Strong force",
        description: "Binds quarks.",
        properties: {
          researchStatus: "concluded",
          researchConfidence: "medium",
        },
      },
      sourceText(NOTE),
      SLUGS
    );
    expect(v.properties).toEqual({});
    expect(v.inventedFields.sort()).toEqual([
      "researchConfidence",
      "researchStatus",
    ]);
  });
});

describe("rule 6, widened: a record that restates a short file note is folded", () => {
  const short =
    "# Strong force\nThe strong force binds quarks inside protons and neutrons.\nIt acts at a range of about one femtometre and is carried by gluons.";
  const sourceTitle = "The strong force";

  it("research covering most of the note is not made, any kind", () => {
    for (const slug of ["research", "knowledge"]) {
      const v = reviewExtractedRecord(
        {
          slug,
          title: "Strong force binds quarks",
          description: "Binds quarks.",
          excerpt:
            "The strong force binds quarks inside protons and neutrons.\nIt acts at a range of about one femtometre and is carried by gluons.",
        },
        sourceText(short),
        SLUGS,
        { sourceTitle }
      );
      expect(v.keep).toBe(false);
      expect(v.dropReason).toBe("restates-note");
      expect(v.description).toBe("Binds quarks.");
    }
  });

  it("an atomic note IS the idea: a record of part of it folds, an act stays", () => {
    const review = (
      slug: string,
      body: string,
      excerpt = "It acts at a range of about one femtometre and is carried by gluons."
    ) =>
      reviewExtractedRecord(
        {
          slug,
          title: "Gluons carry the strong force",
          excerpt,
        },
        sourceText(body),
        SLUGS,
        { sourceTitle }
      );
    expect(review("knowledge", short)).toMatchObject({
      keep: false,
      dropReason: "restates-note",
    });
    // An act is one by its passage too (rule 9).
    const todo = "- [ ] Measure the range of the force";
    const choice = "We decided to measure it with gluons.";
    expect(review("task", `${short}\n${todo}`, todo).keep).toBe(true);
    expect(review("event", short).keep).toBe(true);
    expect(review("decision", `${short}\n${choice}`, choice).keep).toBe(true);
    // Past the atomic size, an idea covering a part of the note stays.
    const longer = `${short}\n${"Another line of the note. ".repeat(30)}`;
    expect(review("knowledge", longer).keep).toBe(true);
  });

  it("a task covering all of a short daily note stays", () => {
    const daily = "- [ ] Send the signed contract to the accountant";
    const v = reviewExtractedRecord(
      { slug: "task", title: "Send the contract", excerpt: daily },
      sourceText(daily),
      new Set(["task"]),
      { sourceTitle: "2026-12-01" }
    );
    expect(v.keep).toBe(true);
  });

  it("a long note's records are never folded by size", () => {
    const v = reviewExtractedRecord(
      {
        slug: "decision",
        title: "Store SFTs rather than NFTs",
        excerpt: NOTE.split("\n").slice(0, 4).join("\n"),
      },
      sourceText(NOTE + "\n" + "x ".repeat(800)),
      SLUGS,
      { sourceTitle: "SFT" }
    );
    expect(v.keep).toBe(true);
  });

  it("a named kind is never folded (a node others link to)", () => {
    const body = "Cilkoa makes cellulose packaging for food producers.";
    const v = reviewExtractedRecord(
      {
        slug: "company",
        title: "Cilkoa",
        excerpt: body,
        description: "Company, cellulose packaging.",
      },
      sourceText(body),
      SLUGS,
      { sourceTitle: "Cilkoa notes" }
    );
    expect(v.keep).toBe(true);
  });
});

describe("through deepStructureImportItems", () => {
  const item = (title: string, body: string): ImportItem => ({
    title,
    path: [],
    metadata: {},
    body,
    links: [],
    labels: [],
    sourceFile: `${title}.md`,
  });
  const answering = (entities: unknown[]): StructureCapableClient =>
    ({
      structure: vi.fn(async () => ({ entities, relations: [] })),
    }) as never;

  it("the quoted passage becomes the record's body; stats count hollow and invented", async () => {
    const out = await deepStructureImportItems(
      [item("SFT", NOTE)],
      answering([
        {
          tempId: "a",
          profileSlug: "decision",
          title: "Store SFTs rather than NFTs",
          // A decision states its choice (rule 9).
          excerpt:
            "Decision: store files as SFTs.\nPros: fungible per file, cheap to mint.\nCons: fewer marketplaces.",
          properties: { decisionStatus: "accepted" },
          confidence: 1,
        },
        {
          tempId: "b",
          profileSlug: "task",
          title: "Wallets and paymasters",
          description: "Fees can be paid by a paymaster.",
          confidence: 1,
        },
      ]),
      { validSlugs: SLUGS },
      { logger: { warn: () => {} } }
    );
    const made = (
      out.operations as unknown as Array<{
        op: string;
        ref?: string;
        title?: string;
        content?: string;
        properties?: Record<string, unknown>;
      }>
    ).filter((o) => o.op === "create_entity" && o.ref !== "src0");
    const decision = made.find((o) => o.title?.startsWith("Store SFTs"));
    expect(decision?.content).toContain("Cons: fewer marketplaces.");
    expect(decision?.properties).not.toHaveProperty("decisionStatus");
    expect(out.stats.inventedFieldsDropped).toBe(1);
    expect(out.stats.extractedWithoutExcerpt).toBe(1);
  });

  it("hollow records: nothing quoted and a passage not in the note are counted apart", async () => {
    // Over ATOMIC_NOTE_MAX_CHARS: a shorter note's knowledge records fold
    // into the note (rule 6) before their excerpts are checked.
    const longNote = [NOTE, ...Array(6).fill(NOTE.split("\n").at(-1))].join(
      "\n"
    );
    expect(longNote.length).toBeGreaterThan(ATOMIC_NOTE_MAX_CHARS);
    const out = await deepStructureImportItems(
      [item("SFT", longNote)],
      answering([
        {
          tempId: "a",
          profileSlug: "knowledge",
          title: "Wallets and paymasters",
          description: "Fees can be paid by a paymaster.",
          properties: { ek_claim: "Paymasters and fees" },
          confidence: 1,
        },
        {
          tempId: "b",
          profileSlug: "knowledge",
          title: "Gas is sponsored",
          description: "A sponsor pays the gas.",
          properties: { ek_claim: "Wallets and paymasters" },
          excerpt: "A sentence the note never wrote anywhere.",
          confidence: 1,
        },
        {
          tempId: "c",
          profileSlug: "knowledge",
          title: "Gas is relayed",
          description: "A relayer pays the gas.",
          properties: { ek_claim: "Encryption keys and their rotation" },
          excerpt: "Another sentence the note does not hold.",
          confidence: 1,
        },
      ]),
      { validSlugs: SLUGS },
      { logger: { warn: () => {} } }
    );
    expect(out.stats.extractedWithoutExcerpt).toBe(3);
    expect(out.stats.extractedExcerptRejected).toBe(2);
    const report = buildImportQualityReport({
      operations: out.operations as never,
      fileRefs: new Set(["src0"]),
      stats: out.stats as never,
    });
    expect(
      report.findings.find((f) => f.id === "hollow-extracted")?.message
    ).toContain(
      "For 1 the AI quoted nothing; for 2 it quoted a passage that is not in the note"
    );
  });
});

describe("quality report: the score is honest about these defects", () => {
  const ops = [
    {
      op: "create_entity",
      ref: "src0",
      profileSlug: "note",
      title: "N",
      content: "x",
    },
    ...Array.from({ length: 4 }, (_, i) => ({
      op: "create_entity" as const,
      ref: `e${i}`,
      profileSlug: "knowledge",
      title: `K${i}`,
      description: "a claim",
    })),
  ];
  const base = { operations: ops as never, fileRefs: new Set(["src0"]) };

  it("hollow, invented and restated records lower the score and warn", () => {
    const clean = buildImportQualityReport({
      ...base,
      stats: {
        extractedWithoutExcerpt: 0,
        inventedFieldsDropped: 0,
        extractedDropped: { "restates-note": 0 },
      },
    });
    const bad = buildImportQualityReport({
      ...base,
      stats: {
        extractedWithoutExcerpt: 4,
        inventedFieldsDropped: 3,
        extractedDropped: { "restates-note": 2 },
      },
    });
    expect(clean.score - bad.score).toBe(15 + 3 + 2);
    expect(bad.findings.map((f) => f.id)).toEqual(
      expect.arrayContaining([
        "hollow-extracted",
        "invented-fields",
        "restated-notes",
      ])
    );
    expect(bad.summary).not.toContain("looks solid");
    expect(bad.counts).toMatchObject({
      extractedWithoutExcerpt: 4,
      inventedFieldsDropped: 3,
      restatementsFolded: 2,
    });
  });
});
