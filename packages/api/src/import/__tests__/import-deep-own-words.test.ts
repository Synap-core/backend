/**
 * Round 25 of the import dogfood, on a copy of a real vault:
 *
 *  - a note drawn out of a French note had as its whole body an English
 *    paraphrase of one section, and the quality counts said no record lacked
 *    a passage. A drawn record's body is the note's own words.
 *  - a long meeting note was described by one fragment folded into it ("the
 *    landing page is not finished yet"). Only what speaks for the whole note
 *    becomes its description.
 *
 * Driven through the real `deepStructureImportItems` with the model's answer
 * stubbed.
 */
import { describe, it, expect, vi } from "vitest";
import {
  deepStructureImportItems,
  type StructureCapableClient,
} from "../import-deep.js";
import type { ImportItem } from "../import-items.js";
import { reviewExtractedRecord, sourceText } from "../extracted-records.js";

const deps = { logger: { warn: () => {} } };
const SLUGS = new Set(["note", "knowledge", "person"]);

type Op = {
  op: string;
  ref?: string;
  title?: string;
  content?: string;
  description?: string;
  existingEntityId?: string;
};

const run = async (
  title: string,
  body: string,
  entities: unknown[],
  relations: unknown[] = [],
  resolveExisting?: (slug: string, title: string) => Promise<string | null>
) => {
  const item: ImportItem = {
    title,
    path: [],
    metadata: {},
    body,
    links: [],
    labels: [],
    sourceFile: `${title}.md`,
  };
  const out = await deepStructureImportItems(
    [item],
    {
      structure: vi.fn(async () => ({ entities, relations })),
    } as unknown as StructureCapableClient,
    { validSlugs: SLUGS, ...(resolveExisting ? { resolveExisting } : {}) },
    deps
  );
  const ops = out.operations as unknown as Op[];
  return {
    stats: out.stats,
    note: ops.find((o) => o.ref === "src0")!,
    drawn: ops.filter((o) => o.op === "create_entity" && o.ref !== "src0"),
  };
};

const FILLER =
  "Un paragraphe sans rapport sur les portefeuilles et leurs clefs. ".repeat(
    30
  );

describe("a drawn record's body is the note's own words", () => {
  const passage = [
    "Créer une plateforme avec des organisations de partage de fichier pour les",
    "entreprises, les particuliers et les bibliothèques.",
    "Les fichiers ajoutés sont monétisés.",
    "Les lecteurs de fichiers intègrent une IA.",
  ].join("\n");
  const body = `## Ambitions\n${passage}\n\n## Suite\n${FILLER}`;
  const paraphrase =
    "Platform for file-sharing organisations: companies, individuals and libraries.";
  const record = {
    tempId: "a",
    profileSlug: "note",
    title: "Ambitions and use cases",
    content: paraphrase,
    confidence: 1,
  };

  it("a paraphrase alone makes no record", async () => {
    const out = await run("Projet", body, [record]);
    expect(out.drawn).toEqual([]);
    expect(out.stats.extractedDropped["no-own-content"]).toBe(1);
  });

  it("a paraphrase beside a verified passage gives way to the passage", async () => {
    const out = await run("Projet", body, [{ ...record, excerpt: passage }]);
    expect(out.drawn.map((o) => o.content)).toEqual([passage]);
    expect(out.stats.extractedWithoutExcerpt).toBe(0);
  });

  it("a body that is the note's words, spaced otherwise, is kept", () => {
    // Read by the rule itself: in a note, a copy this long is rule 2's.
    const source = sourceText(`Une ligne.\n${passage}\n${FILLER}`);
    const content = "partage de fichier   pour les\n\nentreprises";
    const verdict = reviewExtractedRecord(
      // Its title shares a word with the body: a lifted body this short is
      // otherwise a stray line.
      { slug: "note", title: "Partage de fichiers", content },
      source,
      SLUGS,
      { sourceTitle: "Projet" }
    );
    expect(verdict.content).toBe(content);
  });

  it("a record the pod holds is still linked to it", async () => {
    const out = await run("Projet", body, [record], [], async (_slug, title) =>
      title === record.title ? "held-id" : null
    );
    expect(out.drawn.map((o) => o.existingEntityId)).toEqual(["held-id"]);
  });

  it("a person made without a passage is counted as without one", async () => {
    const out = await run("Projet", body, [
      {
        tempId: "p",
        profileSlug: "person",
        title: "James Maxwell",
        content: "A physicist the author admires.",
        confidence: 1,
      },
    ]);
    expect(out.drawn.map((o) => o.content)).toEqual([undefined]);
    expect(out.stats.extractedWithoutExcerpt).toBe(1);
  });
});

describe("a fragment never becomes a long note's description", () => {
  // A meeting note: many points, no heading, well past a short note.
  const points = Array.from(
    { length: 40 },
    (_, i) =>
      `- Point ${i}: the team went over another subject of the week at length.`
  );
  const landing = "- The landing page is not finished yet, a link was shared.";
  const paymaster =
    "- A paymaster is needed so that people can bundle their transactions, and the options are that the platform pays, a gas token, or a third party.";
  const body = [...points, paymaster, landing].join("\n");
  const knowledge = (tempId: string, excerpt: string, said: string) => ({
    tempId,
    profileSlug: "knowledge",
    title: said,
    description: `${said}.`,
    excerpt,
    confidence: 1,
  });

  it("a record folded by the section limit leaves the note undescribed", async () => {
    const out = await run("Meeting", body, [
      knowledge("a", paymaster, "Paymaster needed for bundled transactions"),
      knowledge("b", landing, "Landing page not finished"),
    ]);
    expect(out.stats.extractedDropped["restates-note"]).toBe(1);
    expect(out.note.description).toBeUndefined();
  });

  it("nor does a stand-in quoting one part of it", async () => {
    const facts = ["Ada Lovelace", "James Maxwell"].map((title, i) => ({
      tempId: `f${i}`,
      profileSlug: "person",
      title,
      confidence: 1,
    }));
    const out = await run(
      "Meeting",
      body,
      [
        {
          tempId: "hub",
          profileSlug: "note",
          title: "Meeting landing page",
          description: "The landing page is not finished yet.",
          confidence: 1,
        },
        ...facts,
      ],
      facts.map((f) => ({
        sourceTempId: f.tempId,
        targetTempId: "hub",
        relationType: "part_of",
      }))
    );
    expect(out.stats.extractedDropped["restates-note"]).toBe(1);
    expect(out.note.description).toBeUndefined();
  });
});
