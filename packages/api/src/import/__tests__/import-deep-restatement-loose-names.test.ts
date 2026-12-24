/**
 * Round 20 of the import dogfood (lead's live run b1b4bafd, proposal
 * 2e69f461, pod bb7e74ca, a copy of the founder's vault):
 *
 *  - finding e05f534c: "Hashguard white" gave a second note, "Hashguard white
 *    paper: why and technical approach", that restates it, with the note's
 *    four facts hanging off it ("references"); "The standard model" gave
 *    "Standard Model particles overview" the same way (three facts "part_of"
 *    it). 18 notes for 13 files. The stand-in is not made: its links and its
 *    description go to the note. An idea nothing hangs off ("Quantum
 *    computing risk to Hashguard encryption") stays.
 *  - finding 4007fd28: "Contacts from vivaTech" lists companies under
 *    headings; "Spark cleantee" (its own text: "Company associated with
 *    hydrogen, met at VivaTech.") landed as a Note: rule 1 read the lowercase
 *    "cleantee" as "not named like an organisation" before rule 4's evidence
 *    was asked. A loose name with evidence stays an organisation; a loose
 *    name without, or a title naming a class of thing, is a note as before.
 *
 * Driven through the real `deepStructureImportItems` with the model's answer
 * stubbed (harness of `import-deep-kinds-noise.test.ts`).
 */
import { describe, it, expect, vi } from "vitest";
import {
  deepStructureImportItems,
  describeSourceNote,
  type StructureCapableClient,
} from "../import-deep.js";
import type { ImportItem } from "../import-items.js";
import {
  isLooseName,
  restatesSourceNote,
  reviewExtractedRecord,
  sourceText,
  type KindShape,
} from "../extracted-records.js";

const deps = { logger: { warn: () => {} } };

type Answer = NonNullable<
  Awaited<ReturnType<StructureCapableClient["structure"]>>
>;

const clientAnswering = (answer: Answer): StructureCapableClient =>
  ({ structure: vi.fn(async () => answer) }) as never;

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
  description?: string;
  type?: string;
  sourceRef?: string;
  targetRef?: string;
};

const KINDS = new Map<string, KindShape>(
  (
    [
      {
        slug: "note",
        description: "Freeform text capture",
        fields: [
          { slug: "title", valueType: "string" },
          { slug: "content", valueType: "string" },
        ],
      },
      {
        slug: "knowledge",
        description: "A fact worth keeping",
        fields: [{ slug: "content", valueType: "string" }],
      },
      {
        slug: "decision",
        description: "A choice made",
        fields: [{ slug: "content", valueType: "string" }],
      },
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
    ] as KindShape[]
  ).map((k) => [k.slug, k])
);
const SLUGS = new Set(KINDS.keys());

const made = (ops: unknown[]) =>
  (ops as Op[]).filter((o) => o.op === "create_entity" && o.ref !== "src0");

/** Takes a note past the atomic size (ATOMIC_NOTE_MAX_CHARS). */
const MORE = `\n${"Autre ligne de la note. ".repeat(30)}`;

describe("rule 6: an atomic note is the record, it is not split", () => {
  const body =
    "Electricity and magnetism are one force.\nMaxwell's equations say how.";
  const knowledge = [
    "Electromagnetism unifies two forces",
    "Maxwell described the field",
  ].map((title, n) => ({
    tempId: `k${n}`,
    profileSlug: "knowledge",
    title,
    description: "A rewording of the note.",
    properties: { topic: "own" },
    confidence: 0.9,
  }));
  const run = (entities: unknown[], text = body) =>
    deepStructureImportItems(
      [item("Electromagnetism", text)],
      clientAnswering({ entities, relations: [] } as never),
      { validSlugs: new Set([...SLUGS, "person"]), kindShapes: KINDS },
      deps
    );

  it("two knowledge records of a two-line note are folded and counted", async () => {
    const out = await run(knowledge);
    expect(made(out.operations)).toEqual([]);
    expect(out.stats.extractedDropped["restates-note"]).toBe(2);
    const note = (out.operations as unknown as Op[]).find(
      (o) => o.ref === "src0"
    );
    expect(note?.description).toBeUndefined();
  });

  it("a person it names is kept", async () => {
    const out = await run([
      ...knowledge,
      {
        tempId: "p",
        profileSlug: "person",
        title: "James Maxwell",
        confidence: 0.9,
      },
    ]);
    expect(made(out.operations).map((o) => o.title)).toEqual(["James Maxwell"]);
  });

  it("a long note keeps its records", async () => {
    // Two sections: with no passage quoted, no record is placed in either
    // (one record per section).
    const out = await run(knowledge, `${body}\n## Suite${MORE}`);
    expect(made(out.operations)).toHaveLength(2);
    expect(out.stats.extractedDropped["restates-note"]).toBe(0);
  });
});

describe("rule 6: a note's stand-in is folded into the note (finding e05f534c)", () => {
  const body = [
    "# I - Pourquoi",
    "For safer data storage, we built the platform around privacy and resilience.",
    "# II - Approche technique",
    "Each user holds a wallet; a storage contract is deployed per address.",
    "Keys are split in two halves before encryption, one kept by the owner.",
    "Account abstraction lets a paymaster cover fees for bundled transactions.",
    "Quantum machines may break today's ciphers within ten or fifteen years.",
  ].join("\n");
  const HUB_DESCRIPTION =
    "Hashguard white paper covering the vision for safer data storage, the mission, the technical approach and the user-facing key design.";
  const answer: Answer = {
    entities: [
      {
        tempId: "hub",
        profileSlug: "note",
        title: "Hashguard white paper: why and technical approach",
        description: HUB_DESCRIPTION,
        confidence: 0.9,
      },
      {
        tempId: "keys",
        profileSlug: "knowledge",
        title: "Hashguard keys split into two parts for encryption",
        description: "The owner keeps one half of every key.",
        properties: { topic: "keys" },
        confidence: 0.9,
      },
      {
        tempId: "contract",
        profileSlug: "decision",
        title: "Hashguard uses a storage smart contract per address",
        description: "One contract per wallet holds its files.",
        confidence: 0.9,
      },
      {
        tempId: "quantum",
        profileSlug: "note",
        title: "Quantum computing risk to Hashguard encryption",
        description:
          "Concern that quantum computers could break current encryption in 10-15 years, requiring new algorithms.",
        properties: { topic: "risk" },
        confidence: 0.9,
      },
    ],
    relations: [
      { sourceTempId: "keys", targetTempId: "hub", relationType: "references" },
      {
        sourceTempId: "contract",
        targetTempId: "hub",
        relationType: "references",
      },
    ],
  } as Answer;

  it("is not made; its description becomes the note's and its links go to the note; an idea stays", async () => {
    const out = await deepStructureImportItems(
      [item("Hashguard white", body + MORE)],
      clientAnswering(answer),
      { validSlugs: SLUGS, kindShapes: KINDS },
      deps
    );
    const ops = out.operations as unknown as Op[];
    expect(made(ops).map((o) => [o.title, o.profileSlug])).toEqual([
      ["Hashguard keys split into two parts for encryption", "knowledge"],
      ["Hashguard uses a storage smart contract per address", "decision"],
      ["Quantum computing risk to Hashguard encryption", "note"],
    ]);
    const note = ops.find((o) => o.op === "create_entity" && o.ref === "src0");
    expect(note?.title).toBe("Hashguard white");
    expect(note?.description).toBe(HUB_DESCRIPTION);
    // The facts that hung off the stand-in now point at the note.
    const keysRef = made(ops).find((o) =>
      o.title?.startsWith("Hashguard keys")
    )?.ref;
    expect(
      ops.some(
        (o) =>
          o.op === "create_relation" &&
          o.type === "derived_from" &&
          o.sourceRef === keysRef &&
          o.targetRef === "src0"
      )
    ).toBe(true);
    expect(out.stats.extractedDropped["restates-note"]).toBe(1);
  });

  it("a note's stand-in whose facts do not hang off it is not folded", async () => {
    const out = await deepStructureImportItems(
      [item("Hashguard white", body + MORE)],
      clientAnswering({ ...answer, relations: [] } as Answer),
      { validSlugs: SLUGS, kindShapes: KINDS },
      deps
    );
    // Not folded; with a description alone it is not made either.
    expect(made(out.operations).map((o) => o.title)).not.toContain(
      "Hashguard white paper: why and technical approach"
    );
    expect(out.stats.extractedDropped["restates-note"]).toBe(0);
    expect(out.stats.extractedDropped["no-own-content"]).toBe(1);
  });
});

describe("rule 6, pure", () => {
  const base = {
    slug: "note",
    title: "Standard Model particles overview",
    hasOwnBody: false,
    linkedFromRecords: 3,
    sourceTitle: "The standard model",
  };
  it("a bodiless note the note's facts hang off, named by the note, restates it", () => {
    expect(restatesSourceNote(base)).toBe(true);
  });
  it.each([
    ["another kind", { slug: "research" }],
    ["a body of its own", { hasOwnBody: true }],
    ["one link in", { linkedFromRecords: 1 }],
    ["no word of the note's title", { title: "Fermions and bosons" }],
    ["no note to restate", { sourceTitle: "" }],
  ])("not with %s", (_why, over) => {
    expect(restatesSourceNote({ ...base, ...over })).toBe(false);
  });
  it("the title's filler words are not shared words", () => {
    expect(
      restatesSourceNote({
        ...base,
        title: "The basics",
        sourceTitle: "The standard model",
      })
    ).toBe(false);
  });
  it("a verdict says why and keeps its description for the note", () => {
    const v = reviewExtractedRecord(
      {
        slug: "note",
        title: "Standard Model particles overview",
        description:
          "Personal study note summarising the particles of the Standard Model.",
      },
      sourceText("# Basis of everything: particules\n## Fermions"),
      new Set(["note"]),
      { linkedFromRecords: 3, sourceTitle: "The standard model" }
    );
    expect(v).toMatchObject({ keep: false, dropReason: "restates-note" });
    expect(v.description).toMatch(/^Personal study note/);
  });
  it("describeSourceNote adds to the note's own description, never drops either", () => {
    const ops = [
      { op: "create_entity", ref: "src0", title: "N", description: "Mine" },
    ] as never[];
    describeSourceNote(ops, "src0", "Theirs");
    expect((ops[0] as Op).description).toBe("Mine\n\nTheirs");
    // The same text again is not repeated.
    describeSourceNote(ops, "src0", "Theirs");
    expect((ops[0] as Op).description).toBe("Mine\n\nTheirs");
  });
});

describe("rule 6: two stand-ins of one note both keep their text (lead's review)", () => {
  const body = [
    "# Basis of everything: particules",
    "## Fermions: matter, twelve of them",
    "Electrons and up and down quarks make what we are made of.",
    "## Bosons: forces",
    "Photons, gluons, W and Z carry the forces; the Higgs gives mass.",
  ].join("\n");
  it("the second stand-in's description is added after the first's", async () => {
    const out = await deepStructureImportItems(
      [item("The standard model", body + MORE)],
      clientAnswering({
        entities: [
          {
            tempId: "overview",
            profileSlug: "note",
            title: "Standard Model particles overview",
            description: "Study note on fermions, generations and bosons.",
            confidence: 0.9,
          },
          {
            tempId: "summary",
            profileSlug: "note",
            title: "Standard model in one page",
            description: "One-page recap linking each force to its carrier.",
            confidence: 0.9,
          },
          {
            tempId: "f1",
            profileSlug: "knowledge",
            title: "Matter is built from twelve fermions",
            description: "Six quarks and six leptons.",
            excerpt:
              "Electrons and up and down quarks make what we are made of.",
            confidence: 0.9,
          },
          {
            tempId: "f2",
            profileSlug: "knowledge",
            title: "Second and third generation particles are unstable",
            description: "They decay into the first generation.",
            excerpt:
              "Photons, gluons, W and Z carry the forces; the Higgs gives mass.",
            confidence: 0.9,
          },
        ],
        relations: [
          {
            sourceTempId: "f1",
            targetTempId: "overview",
            relationType: "part_of",
          },
          {
            sourceTempId: "f2",
            targetTempId: "overview",
            relationType: "part_of",
          },
          {
            sourceTempId: "f1",
            targetTempId: "summary",
            relationType: "references",
          },
          {
            sourceTempId: "f2",
            targetTempId: "summary",
            relationType: "references",
          },
        ],
      } as Answer),
      { validSlugs: SLUGS, kindShapes: KINDS },
      deps
    );
    const ops = out.operations as unknown as Op[];
    expect(made(ops).map((o) => o.title)).toEqual([
      "Matter is built from twelve fermions",
      "Second and third generation particles are unstable",
    ]);
    const note = ops.find((o) => o.op === "create_entity" && o.ref === "src0");
    expect(note?.description).toBe(
      "Study note on fermions, generations and bosons.\n\nOne-page recap linking each force to its carrier."
    );
    expect(out.stats.extractedDropped["restates-note"]).toBe(2);
  });
});

describe("rule 1: a loosely written name with evidence stays an organisation (finding 4007fd28)", () => {
  const body = [
    "Partenariat pour une surcouche blockchain sécurisée => Iexec",
    "## Good 4 environment",
    "### Cilkoa:",
    "Cellulose packaging => the barrier solution for paper packaging",
    "### Recyc'Elit",
    "Plastic and textile recycling",
    "### Spark cleantee",
    "hydrogen",
  ].join("\n");

  it("Spark cleantee, its own text calling it a company, is a company", async () => {
    const out = await deepStructureImportItems(
      [item("Contacts from vivaTech", body)],
      clientAnswering({
        entities: [
          {
            tempId: "cilkoa",
            profileSlug: "company",
            title: "Cilkoa",
            description:
              "Cellulose packaging company; a barrier solution for paper packaging.",
            confidence: 0.9,
          },
          {
            tempId: "spark",
            profileSlug: "company",
            title: "Spark cleantee",
            description: "Company associated with hydrogen, met at VivaTech.",
            confidence: 0.9,
          },
        ],
        relations: [],
      } as Answer),
      { validSlugs: SLUGS, kindShapes: KINDS },
      deps
    );
    expect(made(out.operations).map((o) => [o.title, o.profileSlug])).toEqual([
      ["Cilkoa", "company"],
      ["Spark cleantee", "company"],
    ]);
    expect(out.stats.kindCorrected).toEqual({});
  });

  const review = (title: string, description?: string) =>
    reviewExtractedRecord(
      { slug: "company", title, ...(description ? { description } : {}) },
      sourceText(body),
      SLUGS,
      { kinds: KINDS }
    ).slug;

  it("a loose name with no evidence of an organisation is still a note", () => {
    expect(review("Spark cleantee", "Hydrogen, met at VivaTech.")).toBe("note");
  });
  it("a title naming a class of thing is a concept, whatever its text says", () => {
    expect(review("Incubateur de startup", "A startup incubator.")).toBe(
      "note"
    );
    expect(isLooseName("Incubateur de startup")).toBe(false);
  });
  it("a long or lowercase title is not a loose name", () => {
    expect(
      isLooseName("Responsible of the chemical properties of elements")
    ).toBe(false);
    expect(isLooseName("spark cleantee")).toBe(false);
    expect(isLooseName("Spark cleantee")).toBe(true);
  });
  it("a homepage alone is still not evidence for a product's loose name (#2147)", () => {
    expect(
      reviewExtractedRecord(
        {
          slug: "company",
          title: "Appwrite backend",
          properties: { website: "https://appwrite.io/" },
        },
        sourceText("| Backend service | Appwrite backend |"),
        SLUGS,
        { kinds: KINDS }
      ).slug
    ).toBe("note");
  });
});
