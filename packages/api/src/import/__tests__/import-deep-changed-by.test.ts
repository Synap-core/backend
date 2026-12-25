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
  "For safer data storage, we built the platform around privacy and resilience.",
  "# II - Approach",
  "Each user holds a wallet; a storage contract is deployed per address.",
  "Keys are split in two halves before encryption, one kept by the owner.",
  "Account abstraction lets a paymaster cover fees for bundled transactions.",
  // A third section keeps the note over ATOMIC_NOTE_MAX_CHARS: a shorter
  // note's knowledge records all fold into it (rule 6), not only a stand-in.
  "# III - Roadmap",
  "The first release ships the storage contract and the wallet on one network.",
  "A second release adds recovery of a lost half through trusted guardians.",
  "A third release opens the paymaster to other applications built on it.",
  "Each release is audited by an outside firm before it reaches the main network.",
  "Fees collected by the paymaster fund the audits and the guardian rewards.",
].join("\n");

const run = (answer: Answer) =>
  deepStructureImportItems(
    [item("Hashguard white", body)],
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
          title: "Hashguard white paper: why and approach",
          description: "The white paper covering the vision and the approach.",
          confidence: 0.9,
        },
        {
          tempId: "keys",
          profileSlug: "knowledge",
          title: "Hashguard keys split into two parts",
          description: "The owner keeps one half of every key.",
          confidence: 0.9,
        },
        {
          tempId: "contract",
          profileSlug: "knowledge",
          title: "Hashguard uses a contract per address",
          description: "One contract per wallet holds its files.",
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
          title: "Use a storage contract per address",
          description: "One contract per wallet holds its files.",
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
    "Keys are split in two halves before encryption, one kept by the owner.";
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
          title: "Keys are split in two halves",
          description: "One half stays with the owner of the wallet.",
          properties: { topic: "keys" },
          confidence: 0.9,
        },
      ],
      relations: [],
    } as Answer);
    expect(out.stats.changedBy).toEqual({});
  });
});
