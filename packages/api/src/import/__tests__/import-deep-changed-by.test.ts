/**
 * Import review, "why the import changed this": a rule that changes a record
 * that is still made leaves its reason in the run's stats (`changedBy`, op ref
 * -> reasons), filed on the proposal as `data.changedBy` for the card to show.
 * Driven through the real `deepStructureImportItems` with the model's answer
 * stubbed (harness of `import-deep-restatement-loose-names.test.ts`).
 */
import { describe, it, expect, vi } from "vitest";
import {
  deepStructureImportItems,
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

const item = (title: string, body: string): ImportItem => ({
  title,
  path: [],
  metadata: {},
  body,
  links: [],
  labels: [],
  sourceFile: `${title}.md`,
});

const KINDS = new Map<string, KindShape>(
  (
    [
      { slug: "note", description: "Text", fields: [] },
      {
        slug: "knowledge",
        description: "A fact",
        fields: [{ slug: "content", valueType: "string" }],
      },
      {
        slug: "decision",
        description: "A choice",
        fields: [
          { slug: "content", valueType: "string" },
          { slug: "status", valueType: "string" },
        ],
      },
    ] as KindShape[]
  ).map((k) => [k.slug, k])
);
const SLUGS = new Set(KINDS.keys());

const body = [
  "# I - Why",
  "For fairer tool lending, we built the club around trust and upkeep.",
  "# II - Approach",
  "Each member holds a card; a lending agreement is signed per address.",
  "Deposits are split in two halves before booking, one kept by the owner.",
  "A group membership lets a treasurer cover fees for bundled bookings.",
  // A third section keeps the note over ATOMIC_NOTE_MAX_CHARS: a shorter
  // note's knowledge records all fold into it (rule 6), not only a stand-in.
  "# III - Roadmap",
  "The first season opens the lending agreement and the card in one town.",
  "A second season adds recovery of a lost half through trusted members.",
  "A third season opens the treasurer desk to other clubs built on it.",
  "Each season is checked by an outside firm before it reaches the main town.",
  "Fees collected by the treasurer fund the checks and the member rewards.",
].join("\n");

const run = (answer: Answer) =>
  deepStructureImportItems(
    [item("Lantern white", body)],
    clientAnswering(answer),
    { validSlugs: SLUGS, kindShapes: KINDS },
    deps
  );

describe("changedBy: what the import changed, and why", () => {
  it("a stand-in folded into its note says so on the note's card", async () => {
    const out = await run({
      entities: [
        {
          tempId: "hub",
          profileSlug: "note",
          title: "Lantern white paper: why and approach",
          description: "The white paper covering the vision and the approach.",
          confidence: 0.9,
        },
        {
          tempId: "keys",
          profileSlug: "knowledge",
          title: "Lantern deposits split into two parts",
          description: "The owner keeps one half of every deposit.",
          confidence: 0.9,
        },
        {
          tempId: "contract",
          profileSlug: "knowledge",
          title: "Lantern uses an agreement per address",
          description: "One agreement per card holds its loans.",
          confidence: 0.9,
        },
      ],
      relations: [
        {
          sourceTempId: "keys",
          targetTempId: "hub",
          relationType: "references",
        },
        {
          sourceTempId: "contract",
          targetTempId: "hub",
          relationType: "references",
        },
      ],
    } as Answer);
    expect(out.stats.extractedDropped["restates-note"]).toBe(1);
    const reasons = out.stats.changedBy["src0"] ?? [];
    expect(reasons.map((c) => c.rule)).toEqual(["restatement-folded"]);
    expect(reasons[0]?.why).toMatch(/restated this note/);
  });

  it("a status nothing states is dropped, and the card says which", async () => {
    const out = await run({
      entities: [
        {
          tempId: "d",
          profileSlug: "decision",
          title: "Use a lending agreement per address",
          description: "One agreement per card holds its loans.",
          properties: { status: "accepted" },
          confidence: 0.9,
        },
      ],
      relations: [],
    } as Answer);
    const entry = Object.entries(out.stats.changedBy).find(([, cs]) =>
      cs.some((c) => c.rule === "invented-fields-dropped")
    );
    expect(entry).toBeDefined();
    expect(entry?.[1][0]?.why).toMatch(/Status/);
  });

  // The sentence says a passage was taken out: never on a record whose body
  // is still that passage (rule 7 puts the quoted passage back).
  const passage =
    "Deposits are split in two halves before booking, one kept by the owner.";
  const drawn = (extra: Record<string, unknown>) =>
    run({
      entities: [
        {
          tempId: "d",
          profileSlug: "decision",
          title: "Split every key",
          content: passage,
          confidence: 0.9,
          ...extra,
        },
      ],
      relations: [],
    } as Answer);
  const marks = (out: Awaited<ReturnType<typeof run>>) =>
    Object.values(out.stats.changedBy)
      .flat()
      .map((c) => c.rule);
  const bodyOf = (out: Awaited<ReturnType<typeof run>>) =>
    out.operations.flatMap((o) =>
      o.op === "create_entity" && o.title === "Split every key"
        ? [o.content]
        : []
    );

  it("a copy the quoted passage puts back is not said to be taken out", async () => {
    const out = await drawn({ excerpt: passage });
    expect(bodyOf(out)).toEqual([passage]);
    expect(marks(out)).not.toContain("section-copy-removed");
    expect(out.stats.sectionCopiesRemoved).toBe(0);
  });

  it("a copy that leaves the record is said to be taken out", async () => {
    const out = await drawn({
      description: "Neither side can read a file alone.",
    });
    expect(bodyOf(out)).toEqual([undefined]);
    expect(marks(out)).toContain("section-copy-removed");
    expect(out.stats.sectionCopiesRemoved).toBe(1);
  });

  it("a record no rule touched has no entry", async () => {
    const out = await run({
      entities: [
        {
          tempId: "k",
          profileSlug: "knowledge",
          title: "Deposits are split in two halves",
          description: "One half stays with the owner of the card.",
          properties: { topic: "deposits" },
          confidence: 0.9,
        },
      ],
      relations: [],
    } as Answer);
    expect(out.stats.changedBy).toEqual({});
  });
});
