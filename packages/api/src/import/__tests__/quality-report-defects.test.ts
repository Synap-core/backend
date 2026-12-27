/**
 * The score counts what a reviewer counts (round 30: it said 85/100, an
 * independent read 74): claims that repeat their title, drawn ideas typed as
 * plain notes, records made with a name and nothing else. The ops have the
 * shape of a real proposal: one source note per file, records drawn from it
 * with the import's bookkeeping fields, one record linked to an older one.
 */
import { describe, it, expect } from "vitest";
import { buildImportQualityReport } from "../quality-report.js";
import type { CompositeProposalOperation } from "@synap-core/types/proposals";

const bookkeeping = {
  importSource: "dir:0000",
  importSourceDocumentId: "11111111-1111-4111-8111-111111111111",
};

type Create = Extract<CompositeProposalOperation, { op: "create_entity" }>;

const record = (
  ref: string,
  profileSlug: string,
  title: string,
  extra: Partial<Create> = {}
): Create => ({
  op: "create_entity",
  ref,
  profileSlug,
  title,
  content: "a passage of the note",
  properties: { ...bookkeeping },
  ...extra,
});

const source = record("c0_src0", "note", "Meeting");
const claim = (ref: string, title: string, ek_claim: string) =>
  record(ref, "knowledge", title, {
    properties: { ...bookkeeping, ek_claim },
  });

const report = (records: Create[], fileRefs = ["c0_src0"]) =>
  buildImportQualityReport({
    operations: [source, ...records],
    fileRefs: new Set(fileRefs),
  });

const find = (q: ReturnType<typeof report>, id: string) =>
  q.findings.find((f) => f.id === id);

describe("quality report: defects a reviewer counts", () => {
  const good = [
    claim("c0_e0", "Build the page", "The page is not finished yet"),
    claim("c0_e1", "Ship the deck", "The deck goes out before the call"),
    record("c0_e2", "question", "How are keys shared?"),
    record("c0_e3", "question", "Who pays the gas?"),
  ];
  const clean = report(good);

  it("counts claims that only repeat their title, case and period ignored", () => {
    const q = report([
      claim("c0_e0", "Build the page", "build the page."),
      good[1],
      good[2],
      good[3],
    ]);
    expect(find(q, "claim-repeats-title")).toMatchObject({
      severity: "warn",
      metric: 1,
    });
    // One knowledge record of two: share 0.5.
    expect(clean.score - q.score).toBe(10);
  });

  it("counts drawn records typed as a plain note, not the file's note", () => {
    const q = report([
      good[0],
      good[1],
      good[2],
      record("c0_e3", "note", "An idea"),
    ]);
    expect(find(clean, "drawn-as-note")).toBeUndefined();
    expect(find(q, "drawn-as-note")).toMatchObject({
      severity: "warn",
      metric: 1,
    });
    // One drawn record of four: share 0.25.
    expect(clean.score - q.score).toBe(5);
  });

  it("counts a record made with a name and only bookkeeping, not a linked one", () => {
    const bare: Partial<Create> = {
      content: undefined,
      properties: { ...bookkeeping, provenance: "import" },
    };
    const q = report(
      [
        ...good,
        record("c0_src1", "note", "Bare file", bare),
        record("c0_e9", "company", "Older co", {
          content: undefined,
          properties: undefined,
          existingEntityId: "22222222-2222-4222-8222-222222222222",
        }),
      ],
      ["c0_src0", "c0_src1"]
    );
    expect(find(q, "empty-records")).toMatchObject({
      severity: "warn",
      metric: 1,
    });
  });

  it("charges an empty drawn record once, as empty-extracted", () => {
    const q = report([
      ...good,
      record("c0_e9", "company", "Bare co", {
        content: undefined,
        properties: { ...bookkeeping },
      }),
    ]);
    expect(find(q, "empty-extracted")?.metric).toBe(1);
    expect(find(q, "empty-records")).toBeUndefined();
  });
});
