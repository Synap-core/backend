/**
 * Round 20 of the import dogfood (lead's live run b1b4bafd, proposal
 * 2e69f461, pod bb7e74ca, a copy of the founder's vault):
 *
 *  - finding e05f534c: "Lantern white" gave a second note, "Lantern white
 *    paper: why and practical approach", that restates it, with the note's
 *    four facts hanging off it ("references"); "The country loaf" gave
 *    "Country Loaf ingredients overview" the same way (three facts "part_of"
 *    it). 18 notes for 13 files. The stand-in is not made: its links and its
 *    description go to the note. An idea nothing hangs off ("Winter
 *    damp risk to Lantern storage") stays.
 *  - finding 4007fd28: "Contacts from veloExpo" lists companies under
 *    headings; "Spoke cyclery" (its own text: "Company associated with
 *    tandem, met at VeloExpo.") landed as a Note: rule 1 read the lowercase
 *    "cyclery" as "not named like an organisation" before rule 4's evidence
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
  const body = "Rye and wheat make one dough.\nPasteur's notes say how.";
  const knowledge = [
    "Fermentation joins two doughs",
    "Pasteur described the yeast",
  ].map((title, n) => ({
    tempId: `k${n}`,
    profileSlug: "knowledge",
    title,
    description: "A rewording of the note.",
    properties: { topic: "dough" },
    confidence: 0.9,
  }));
  const run = (entities: unknown[], text = body) =>
    deepStructureImportItems(
      [item("Fermentation", text)],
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
        title: "Louis Pasteur",
        confidence: 0.9,
      },
    ]);
    expect(made(out.operations).map((o) => o.title)).toEqual(["Louis Pasteur"]);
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
    "For fairer tool lending, we built the club around trust and upkeep.",
    "# II - Approche technique",
    "Each member holds a card; a lending agreement is signed per address.",
    "Deposits are split in two halves before booking, one kept by the owner.",
    "A group membership lets a treasurer cover fees for bundled bookings.",
    "Damp winters may spoil today's shelves within ten or fifteen years.",
  ].join("\n");
  const HUB_DESCRIPTION =
    "Lantern white paper covering the vision for fairer tool lending, the mission, the practical approach and the member-facing card design.";
  const answer: Answer = {
    entities: [
      {
        tempId: "hub",
        profileSlug: "note",
        title: "Lantern white paper: why and practical approach",
        description: HUB_DESCRIPTION,
        properties: { topic: "storage" },
        confidence: 0.9,
      },
      {
        tempId: "keys",
        profileSlug: "knowledge",
        title: "Lantern deposits split into two parts for booking",
        description: "The owner keeps one half of every deposit.",
        properties: { topic: "deposits" },
        confidence: 0.9,
      },
      {
        tempId: "contract",
        profileSlug: "decision",
        title: "Lantern uses a signed lending agreement per address",
        description: "One agreement per card holds its loans.",
        confidence: 0.9,
      },
      {
        tempId: "cold",
        profileSlug: "note",
        title: "Winter damp risk to Lantern storage",
        description:
          "Concern that damp winters could spoil current shelves in 10-15 years, requiring new racks.",
        properties: { topic: "Damp" },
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
      [item("Lantern white", body + MORE)],
      clientAnswering(answer),
      { validSlugs: SLUGS, kindShapes: KINDS },
      deps
    );
    const ops = out.operations as unknown as Op[];
    expect(made(ops).map((o) => [o.title, o.profileSlug])).toEqual([
      ["Lantern deposits split into two parts for booking", "knowledge"],
      ["Lantern uses a signed lending agreement per address", "decision"],
      ["Winter damp risk to Lantern storage", "note"],
    ]);
    const note = ops.find((o) => o.op === "create_entity" && o.ref === "src0");
    expect(note?.title).toBe("Lantern white");
    expect(note?.description).toBe(HUB_DESCRIPTION);
    // The facts that hung off the stand-in now point at the note.
    const keysRef = made(ops).find((o) =>
      o.title?.startsWith("Lantern deposits")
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

  it("a note's stand-in whose facts do not hang off it is kept (nothing to fold)", async () => {
    const out = await deepStructureImportItems(
      [item("Lantern white", body + MORE)],
      clientAnswering({ ...answer, relations: [] } as Answer),
      { validSlugs: SLUGS, kindShapes: KINDS },
      deps
    );
    expect(made(out.operations).map((o) => o.title)).toContain(
      "Lantern white paper: why and practical approach"
    );
    expect(out.stats.extractedDropped["restates-note"]).toBe(0);
  });
});

describe("rule 6, pure", () => {
  const base = {
    slug: "note",
    title: "Country Loaf ingredients overview",
    hasOwnBody: false,
    linkedFromRecords: 3,
    sourceTitle: "The country loaf",
  };
  it("a bodiless note the note's facts hang off, named by the note, restates it", () => {
    expect(restatesSourceNote(base)).toBe(true);
  });
  it.each([
    ["another kind", { slug: "research" }],
    ["a body of its own", { hasOwnBody: true }],
    ["one link in", { linkedFromRecords: 1 }],
    ["no word of the note's title", { title: "Flours and starters" }],
    ["no note to restate", { sourceTitle: "" }],
  ])("not with %s", (_why, over) => {
    expect(restatesSourceNote({ ...base, ...over })).toBe(false);
  });
  it("the title's filler words are not shared words", () => {
    expect(
      restatesSourceNote({
        ...base,
        title: "The basics",
        sourceTitle: "The country loaf",
      })
    ).toBe(false);
  });
  it("a verdict says why and keeps its description for the note", () => {
    const v = reviewExtractedRecord(
      {
        slug: "note",
        title: "Country Loaf ingredients overview",
        description:
          "Personal study note summarising the ingredients of the Country Loaf.",
      },
      sourceText("# Basis of everything: ingrédients\n## Flours"),
      new Set(["note"]),
      { linkedFromRecords: 3, sourceTitle: "The country loaf" }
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
    "# Basis of everything: ingrédients",
    "## Flours: bread, twelve of them",
    "Rye and oat and maize grains make what we are made of.",
    "## Starters: doughs",
    "Poolish, bigas, W and Z carry the doughs; the rye gives flavour.",
  ].join("\n");
  it("the second stand-in's description is added after the first's", async () => {
    const out = await deepStructureImportItems(
      [item("The country loaf", body + MORE)],
      clientAnswering({
        entities: [
          {
            tempId: "overview",
            profileSlug: "note",
            title: "Country Loaf ingredients overview",
            description: "Study note on flours, batches and starters.",
            confidence: 0.9,
          },
          {
            tempId: "summary",
            profileSlug: "note",
            title: "Country loaf in one page",
            description: "One-page recap linking each dough to its carrier.",
            confidence: 0.9,
          },
          {
            tempId: "f1",
            profileSlug: "knowledge",
            title: "Bread is built from twelve flours",
            description: "Six grains and six leptons.",
            properties: { topic: "flours" },
            confidence: 0.9,
          },
          {
            tempId: "f2",
            profileSlug: "knowledge",
            title: "Second and third batch ingredients are unstable",
            description: "They decay into the first batch.",
            properties: { topic: "bread" },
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
      "Bread is built from twelve flours",
      "Second and third batch ingredients are unstable",
    ]);
    const note = ops.find((o) => o.op === "create_entity" && o.ref === "src0");
    expect(note?.description).toBe(
      "Study note on flours, batches and starters.\n\nOne-page recap linking each dough to its carrier."
    );
    expect(out.stats.extractedDropped["restates-note"]).toBe(2);
  });
});

describe("rule 1: a loosely written name with evidence stays an organisation (finding 4007fd28)", () => {
  const body = [
    "Partenariat pour une assurance vélo solidaire => Veloce",
    "## Good 4 the road",
    "### Brimo:",
    "Rattan basketry => the carrier solution for bike baskets",
    "### Pedal'Art",
    "Saddle and pannier repair",
    "### Spoke cyclery",
    "tandem",
  ].join("\n");

  it("Spoke cyclery, its own text calling it a company, is a company", async () => {
    const out = await deepStructureImportItems(
      [item("Contacts from veloExpo", body)],
      clientAnswering({
        entities: [
          {
            tempId: "brimo",
            profileSlug: "company",
            title: "Brimo",
            description:
              "Rattan basketry company; a carrier solution for bike baskets.",
            confidence: 0.9,
          },
          {
            tempId: "spark",
            profileSlug: "company",
            title: "Spoke cyclery",
            description: "Company associated with tandem, met at VeloExpo.",
            confidence: 0.9,
          },
        ],
        relations: [],
      } as Answer),
      { validSlugs: SLUGS, kindShapes: KINDS },
      deps
    );
    expect(made(out.operations).map((o) => [o.title, o.profileSlug])).toEqual([
      ["Brimo", "company"],
      ["Spoke cyclery", "company"],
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
    expect(review("Spoke cyclery", "Hydrogen, met at VeloExpo.")).toBe("note");
  });
  it("a title naming a class of thing is a concept, whatever its text says", () => {
    expect(review("Incubateur de quartier", "A local incubator.")).toBe("note");
    expect(isLooseName("Incubateur de quartier")).toBe(false);
  });
  it("a long or lowercase title is not a loose name", () => {
    expect(isLooseName("Responsible of the baking properties of flours")).toBe(
      false
    );
    expect(isLooseName("spoke cyclery")).toBe(false);
    expect(isLooseName("Spoke cyclery")).toBe(true);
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
