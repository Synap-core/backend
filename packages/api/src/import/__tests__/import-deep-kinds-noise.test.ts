/**
 * The deep (AI) import applies rules 4 and 5 of the drawn-out record contract
 * (`extracted-records.ts`) over a whole note: the model's links feed the
 * organisation evidence and the copy rule, and a note gives a bounded number
 * of records. Fixtures are shaped like round 14 on the founder's vault (S3,
 * findings 6dfcf36d and 122ebfc3): an essay of 12,873 words gave 68 records,
 * about half of them bodiless once their copied text was taken out.
 */
import { describe, it, expect, vi } from "vitest";
import {
  deepStructureImportItems,
  variantTitleKey,
  type StructureCapableClient,
} from "../import-deep.js";
import type { ImportItem } from "../import-items.js";
import type { KindShape } from "../extracted-records.js";

const deps = { logger: { warn: () => {} } };

type Answer = NonNullable<
  Awaited<ReturnType<StructureCapableClient["structure"]>>
>;

const clientAnswering = (answer: Answer): StructureCapableClient =>
  ({ structure: vi.fn(async () => answer) }) as never;

const clientFirstPart = (
  answer: Answer,
  marker: string
): StructureCapableClient =>
  ({
    structure: vi.fn(async ({ text }: { text: string }) =>
      text.includes(marker) ? answer : { entities: [], relations: [] }
    ),
  }) as never;

const item = (title: string, body: string): ImportItem => ({
  title,
  path: [],
  metadata: {},
  body,
  links: [],
  labels: [],
  sourceFile: `${title}.md`,
});

type Op = {
  op: string;
  ref?: string;
  title?: string;
  profileSlug?: string;
  content?: string;
  description?: string;
  type?: string;
  sourceRef?: string;
  targetRef?: string;
};

const kinds = (...list: KindShape[]) => new Map(list.map((k) => [k.slug, k]));
const KINDS = kinds(
  {
    slug: "company",
    description: "Organization",
    fields: [
      { slug: "title", valueType: "string", required: true },
      { slug: "website", valueType: "string" },
      { slug: "industry", valueType: "string" },
      { slug: "description", valueType: "string" },
    ],
  },
  {
    slug: "market-product",
    displayName: "Market product",
    description: "A product or service of a company",
    fields: [
      { slug: "category", valueType: "string" },
      { slug: "website", valueType: "string" },
    ],
  },
  {
    slug: "note",
    description: "Freeform text capture",
    fields: [
      { slug: "title", valueType: "string" },
      { slug: "content", valueType: "string" },
    ],
  },
  { slug: "person", description: "A human being", fields: [] },
  {
    slug: "thought",
    description: "A raw thought",
    fields: [{ slug: "thought-format", valueType: "string" }],
  },
  {
    slug: "idea",
    description: "A spark worth keeping",
    fields: [{ slug: "idea-level", valueType: "string" }],
  }
);
const SLUGS = new Set(KINDS.keys());

describe("rule 4 on a whole note: companies need evidence (finding 6dfcf36d)", () => {
  const body = [
    "GitHub Copilot, Cursor, et leurs cousins promettent de révolutionner le développement.",
    "Les organisations non gouvernementales agissent sans territoire : Greenpeace influence les politiques environnementales.",
    "• Souveraineté numérique (Europe vs GAFAM).",
    "Jane Roe a rejoint Acme Labs l'an dernier.",
    // Past the atomic size: a shorter note is not split (rule 6).
    "Autre ligne de la note. ".repeat(30),
  ].join("\n");
  const answer: Answer = {
    entities: [
      {
        tempId: "t1",
        profileSlug: "company",
        title: "Cursor",
        properties: {
          industry: "SaaS",
          description: "Concurrent direct cité : IDE intégré.",
        },
        confidence: 0.9,
      },
      {
        tempId: "t2",
        profileSlug: "company",
        title: "Greenpeace",
        confidence: 0.9,
      },
      { tempId: "t3", profileSlug: "company", title: "GAFAM", confidence: 0.9 },
      {
        tempId: "t4",
        profileSlug: "person",
        title: "Jane Roe",
        confidence: 0.9,
      },
      {
        tempId: "t5",
        profileSlug: "company",
        title: "Acme Labs",
        confidence: 0.9,
      },
    ],
    relations: [
      { sourceTempId: "t4", targetTempId: "t5", relationType: "works_at" },
    ],
  } as Answer;

  it("a product becomes the product kind, a group is not made, a person's employer stays", async () => {
    const out = await deepStructureImportItems(
      [item("Manifeste", body)],
      clientAnswering(answer),
      { validSlugs: SLUGS, kindShapes: KINDS },
      deps
    );
    const made = (out.operations as unknown as Op[])
      .filter((o) => o.op === "create_entity" && o.ref !== "src0")
      .map((o) => [o.title, o.profileSlug]);
    expect(made).toEqual([
      ["Cursor", "market-product"],
      ["Greenpeace", "company"],
      ["Jane Roe", "person"],
      ["Acme Labs", "company"],
    ]);
    expect(out.stats.kindCorrected).toEqual({ "company>market-product": 1 });
    expect(out.stats.extractedDropped["no-own-content"]).toBe(1);
  });
});

/** An essay shaped like S3's 'Livre complet': 68 sections, 12,873 words. */
function essay(sections: number, wordsPerSection: number) {
  const paragraphs: string[] = [];
  for (let j = 0; j < sections; j++) {
    const words = Array.from(
      { length: wordsPerSection },
      (_, k) => `terme${j}x${k}`
    );
    paragraphs.push(`## Partie ${j}`, words.join(" "));
  }
  return paragraphs;
}

describe("rule 5 on a whole note: records of their own, a bounded number (finding 122ebfc3)", () => {
  const SECTIONS = 68;
  const lines = essay(SECTIONS, 189); // 68 × (189 + 2) ≈ 12,988 words
  const body = lines.join("\n");
  // Even sections: a thought whose body re-pastes its section (bodiless once
  // the copy is out); half of them linked to the next idea. Odd sections: an
  // idea in its own words.
  const entities: Answer["entities"] = [];
  const relations: Answer["relations"] = [];
  for (let j = 0; j < SECTIONS; j++) {
    if (j % 2 === 0) {
      entities.push({
        tempId: `t${j}`,
        profileSlug: "thought",
        title: `Partie ${j} : de quoi parle-t-elle ?`,
        content: lines[2 * j + 1]!.split(" ").slice(0, 40).join(" "),
        confidence: 0.8,
      });
      if (j % 4 === 0)
        relations.push({
          sourceTempId: `t${j}`,
          targetTempId: `t${j + 1}`,
          relationType: "supports",
        });
    } else {
      entities.push({
        tempId: `t${j}`,
        profileSlug: "idea",
        title: `Idée ${j}`,
        description: `Une idée propre, dite autrement que la partie ${j}.`,
        ...(j % 3 === 0 ? { properties: { "idea-level": "seed" } } : {}),
        confidence: 0.8,
      });
    }
  }

  it("drops the unlinked copies, then keeps one record per section, the richest", async () => {
    const out = await deepStructureImportItems(
      [item("Livre complet", body)],
      // A long note is read in parts: the first part answers for the note.
      clientFirstPart({ entities, relations } as Answer, "## Partie 0\n"),
      { validSlugs: SLUGS, kindShapes: KINDS },
      deps
    );
    const ops = out.operations as unknown as Op[];
    const drawn = ops.filter(
      (o) => o.op === "create_entity" && o.ref !== "src0"
    );
    // 68 drawn: 17 copies linked to nothing else are not made (rule 5a),
    // 51 remain. The note has 68 sections, so its limit is 68, not the
    // ceil(12,988 / 400) = 33 of its words (rule 5b follows the sections).
    expect(out.stats.extractedDropped).toEqual({
      "section-copy": 17,
      "no-own-content": 0,
      "over-note-cap": 0,
      "restates-note": 0,
      "section-limit": 0,
    });
    expect(drawn).toHaveLength(51);
    // The richest are kept: every idea with a field or a link.
    const kept = new Set(drawn.map((o) => o.title));
    for (let j = 1; j < SECTIONS; j += 2) {
      if (j % 3 === 0 || (j - 1) % 4 === 0) expect(kept).toContain(`Idée ${j}`);
    }
    // No drawn record is bodiless and unlinked.
    const titleOf = new Map(entities.map((e) => [e.tempId, e.title]));
    const linked = new Set(
      relations.flatMap((r) => [
        titleOf.get(r.sourceTempId),
        titleOf.get(r.targetTempId),
      ])
    );
    for (const o of drawn)
      expect(Boolean(o.content || o.description) || linked.has(o.title)).toBe(
        true
      );
    // Every record not made links to its note instead: only what was made
    // is derived from the note.
    const fromNote = ops.filter(
      (o) =>
        o.op === "create_relation" &&
        o.targetRef === "src0" &&
        o.type === "derived_from"
    );
    expect(fromNote).toHaveLength(51);
  });

  it("a short note keeps up to five", async () => {
    const out = await deepStructureImportItems(
      [
        item(
          "Court",
          // Short, but past the atomic size (rule 6).
          // Two sections: with no passage quoted, the one-per-section
          // rule places none of the ideas, so the cap is what is tested.
          `Une note courte avec cinq idées et une sixième.\n## Suite\n${"Autre ligne de la note. ".repeat(30)}`
        ),
      ],
      clientAnswering({
        entities: [1, 2, 3, 4, 5, 6].map((n) => ({
          tempId: `i${n}`,
          profileSlug: "idea",
          title: `Idée ${n}`,
          description: `Idée numéro ${n}, en propres mots.`,
          confidence: 0.8,
        })),
        relations: [],
      } as Answer),
      { validSlugs: SLUGS, kindShapes: KINDS },
      deps
    );
    expect(out.stats.extractedDropped["over-note-cap"]).toBe(1);
    expect(
      (out.operations as unknown as Op[]).filter(
        (o) => o.op === "create_entity" && o.ref !== "src0"
      )
    ).toHaveLength(5);
  });
});

describe("rule 5 counts what a note says, not who it names (finding fd7e758c)", () => {
  // Round 16 on S3: an essay of about 1,500 words naming the thinkers it
  // reads; the cap of max(5, 1500 / 400) kept 5 records, so most of the
  // people were dropped (48 people drawn out in round 14, 11 in round 16).
  const THINKERS = [
    "Émile Durkheim",
    "Max Weber",
    "Marcel Mauss",
    "Claude Lévi-Strauss",
    "Erving Goffman",
    "Karl Polanyi",
    "Elinor Ostrom",
    "Pierre Bourdieu",
    "Ronald Coase",
    "Hannah Arendt",
    "Michel Foucault",
    "Paul Ricœur",
  ];
  const body = [
    ...essay(8, 180),
    `Lus ici : ${THINKERS.join(", ")}.`,
    "Les organisations non gouvernementales agissent sans territoire : Greenpeace influence les politiques.",
  ].join("\n");
  const answer = {
    entities: [
      ...THINKERS.map((name, n) => ({
        tempId: `p${n}`,
        profileSlug: "person",
        title: name,
        confidence: 0.9,
      })),
      {
        tempId: "o1",
        profileSlug: "company",
        title: "Greenpeace",
        confidence: 0.9,
      },
      ...[1, 2, 3, 4, 5, 6, 7, 8].map((n) => ({
        tempId: `i${n}`,
        profileSlug: "idea",
        title: `Idée ${n}`,
        description: `Idée numéro ${n}, dite en propres mots.`,
        confidence: 0.8,
      })),
    ],
    relations: [],
  } as Answer;

  it("keeps every person and organisation the essay names; the limit follows the sections", async () => {
    const out = await deepStructureImportItems(
      [item("Essai", body)],
      clientAnswering(answer),
      { validSlugs: SLUGS, kindShapes: KINDS },
      deps
    );
    const made = (out.operations as unknown as Op[]).filter(
      (o) => o.op === "create_entity" && o.ref !== "src0"
    );
    const people = made.filter((o) => o.profileSlug === "person");
    expect(people.map((o) => o.title)).toEqual(THINKERS);
    expect(made.filter((o) => o.profileSlug === "company")).toHaveLength(1);
    // The essay has 8 sections, so its limit is 8 (not the 5 of its words):
    // all eight ideas are kept. A note of one section keeps the word limit
    // (extracted-records-note-limit-sections.test.ts). (The drop count is per
    // part read, so it is not asserted.)
    expect(made.filter((o) => o.profileSlug === "idea")).toHaveLength(8);
  });
});

describe("title variants of one record are one record (finding 6dfcf36d)", () => {
  it("folds accents, case, punctuation and a plural, never two different names", () => {
    expect(variantTitleKey("Fond d'investissement étatique")).toBe(
      variantTitleKey("Fonds d’investissement Etatique")
    );
    expect(variantTitleKey("Fonds d'investissement étatiques")).toBe(
      variantTitleKey("fond d investissement etatique")
    );
    expect(variantTitleKey("Max Weber")).not.toBe(
      variantTitleKey("Max Webern")
    );
    expect(variantTitleKey("?!")).not.toBe(variantTitleKey("…"));
  });

  it("one note's three spellings of one fund become one record", async () => {
    const out = await deepStructureImportItems(
      [
        item(
          "Etat investisseur",
          // Two sections, so no idea (none quotes a passage) is folded by the
          // one-per-section rule before the merge.
          `Un fonds d'investissement étatique financerait les communs.\n## Suite\n${"Autre ligne de la note. ".repeat(30)}`
        ),
      ],
      clientAnswering({
        entities: [
          "Fond d'investissement étatique",
          "Fonds d'investissement Etatique",
          "Fonds d’investissement étatiques",
        ].map((title, n) => ({
          tempId: `f${n}`,
          profileSlug: "idea",
          title,
          description: `Un fonds public, version ${n}.`,
          confidence: 0.8,
        })),
        relations: [],
      } as Answer),
      { validSlugs: SLUGS, kindShapes: KINDS },
      deps
    );
    const made = (out.operations as unknown as Op[]).filter(
      (o) => o.op === "create_entity" && o.ref !== "src0"
    );
    expect(made.map((o) => o.title)).toEqual([
      "Fond d'investissement étatique",
    ]);
    expect(out.stats.duplicatesMerged).toBe(2);
  });
});
