/**
 * Round 29 of the import dogfood (the proposal of round 28): records the AI
 * drew out of notes were neither made nor listed. A copy of the note or a
 * record with nothing of its own was only counted; a company of four in a
 * contact note, retyped for want of evidence, was folded as "it restates the
 * note"; and a slot the author left open ("for the gate : ?? (try Elm)") was
 * folded the same way. Every drawn record now ends made, merged into another
 * record of the run, or listed with its file and reason.
 *
 * Driven through the real `reviewExtractedRecord`, `recordsPastSectionLimit`,
 * `deepStructureImportItems` (the model's answer stubbed),
 * `accountDrawnRecords` and `buildImportQualityReport`. The notes have the
 * real notes' shapes in neutral words.
 */
import { describe, it, expect, vi } from "vitest";
import {
  deepStructureImportItems,
  type StructureCapableClient,
} from "../import-deep.js";
import type { ImportItem } from "../import-items.js";
import {
  asksOpenQuestion,
  passageSignal,
  recordsPastSectionLimit,
  reviewExtractedRecord,
  sourceText,
} from "../extracted-records.js";
import {
  accountDrawnRecords,
  buildImportQualityReport,
} from "../quality-report.js";

const deps = { logger: { warn: () => {} } };
const SLUGS = new Set(["note", "company", "knowledge", "question"]);

const item = (title: string, body: string): ImportItem => ({
  title,
  path: [],
  metadata: {},
  body,
  links: [],
  labels: [],
  sourceFile: `${title}.md`,
});

/** The model's answer for each note, picked by the note's text. */
const run = async (
  notes: ImportItem[],
  entities: Array<Array<Record<string, unknown>>>
) =>
  deepStructureImportItems(
    notes,
    {
      structure: vi.fn(async ({ text }: { text: string }) => ({
        entities:
          entities[
            notes.findIndex((n) =>
              text.includes((n.body ?? "").trim().split("\n")[0]!)
            )
          ] ?? [],
        relations: [],
      })),
    } as unknown as StructureCapableClient,
    { validSlugs: SLUGS, concurrency: 1 },
    deps
  );

const record = (
  profileSlug: string,
  title: string,
  extra: Record<string, unknown>
) => ({ tempId: title, profileSlug, title, confidence: 0.9, ...extra });

const madeTitles = (out: Awaited<ReturnType<typeof run>>) =>
  out.operations.flatMap((op) =>
    op.op === "create_entity" && op.ref && !op.ref.startsWith("src")
      ? [op.title]
      : []
  );

// A short contact note: a first line, then one heading per company, each
// with a line or two, one indented. Atomic (under 600 characters).
const CONTACTS = [
  "",
  "A partnership for a secure ledger layer => Northwind",
  "",
  "",
  "## Green group",
  "",
  "### Alderbrook:",
  "Paper packaging => the barrier for paper cups ",
  "\tQuestions: does it open endless reuse of the paper ?",
  "### Birchfield",
  'Glass and cloth reuse => make endless reuse for these "goods"',
  "### Cedar lane",
  "water",
  "",
].join("\n");
const BIRCHFIELD =
  'Glass and cloth reuse => make endless reuse for these "goods"';

// A short tool note: a line, a heading, label lines, one left open with "??".
const TOOLS = [
  "",
  "With the new reading about light tools, engines, parts, etc...",
  "",
  "## Shop",
  "engine: oak",
  "frame: PineJS",
  "for the gate : ?? (try Elm)",
  "",
  "",
  "### Event-Driven gate:",
  "![[Pasted image 20230101000000.png]]",
  "",
].join("\n");
const OPEN_SLOT = "for the gate : ?? (try Elm)";

const context = (sourceTitle: string) => ({
  linkedToRecord: false,
  linkedToPerson: false,
  linkedFromRecords: 0,
  sourceTitle,
  noteHeader: "",
  noteTags: [],
});

describe("a person or an organisation the model drew is never a restatement", () => {
  it("a company of a short contact note is made", async () => {
    expect(CONTACTS.length).toBeLessThan(600);
    const verdict = reviewExtractedRecord(
      { slug: "company", title: "Birchfield", excerpt: BIRCHFIELD },
      sourceText(CONTACTS),
      SLUGS,
      context("Contacts from the fair")
    );
    // Listed in a contact note, it stays a company (round 31).
    expect(verdict.slug).toBe("company");
    expect(verdict.retypedFrom).toBeUndefined();
    expect(verdict.keep).toBe(true);
    expect(verdict.dropReason).toBeUndefined();

    const out = await run(
      [item("Contacts from the fair", CONTACTS)],
      [[record("company", "Birchfield", { excerpt: BIRCHFIELD })]]
    );
    expect(madeTitles(out)).toEqual(["Birchfield"]);
    expect(out.stats.extractedFolded).toEqual([]);
  });

  it("nor limited to one record per section", () => {
    const body = `## Birchfield\n${BIRCHFIELD}\n## Log\n${"The crew met again. ".repeat(40)}`;
    const drawn = {
      keep: true,
      slug: "note",
      excerpt: BIRCHFIELD,
      drawnAsIdentity: true,
    };
    expect(recordsPastSectionLimit([drawn], body).size).toBe(0);
  });
});

describe("a record whose passage leaves a question open is never a restatement", () => {
  it("a slot left open with ?? is an open question", () => {
    expect(asksOpenQuestion(OPEN_SLOT)).toBe(true);
    expect(passageSignal(OPEN_SLOT)).toBe(1);
    expect(asksOpenQuestion("status: ?")).toBe(true);
    // One ? alone in a cell, or in an address, asks nothing.
    expect(asksOpenQuestion("| pier | ? |")).toBe(false);
    expect(asksOpenQuestion("See https://example.org/page?id=4.")).toBe(false);
  });

  it("the question of a short tool note is made", async () => {
    const title = "Which gate tool should be used instead of the default?";
    const out = await run(
      [item("Tool stack", TOOLS)],
      [[record("question", title, { excerpt: OPEN_SLOT })]]
    );
    expect(madeTitles(out)).toEqual([title]);
    expect(out.stats.extractedDropped["restates-note"]).toBe(0);
  });
});

// A long note of three sections (past every short-note rule).
const PIER =
  "The harbour office will repaint the whole pier before the autumn storms come.";
const CRANE =
  "The crane by the east dock lifts twelve tonnes and was serviced in the spring by the crew.";
const LOG = Array.from(
  { length: 30 },
  (_, k) => `On day ${k} the harbour crew wrote down the height of the tide.`
).join(" ");
const HARBOUR = `## Pier\n${PIER} It is old. The paint is green.\n## Crane\n${CRANE} It turns slowly. It is yellow.\n## Log\n${LOG}`;
const DOCKS = `## Docks\n${PIER} The docks are busy. The boats are red.\n## Log\n${LOG}`;

describe("every record drawn is made, merged or listed", () => {
  const structure = () =>
    run(
      [item("Harbour", HARBOUR), item("Docks", DOCKS)],
      [
        [
          record("knowledge", "Repaint the pier", { excerpt: PIER }),
          // Only the AI's words: nothing of its own.
          record("knowledge", "Harbour mood", {
            description:
              "A calm and friendly harbour where people like to work.",
          }),
          // Only a copy of the note.
          record("knowledge", "Crane facts", { description: CRANE }),
        ],
        // The same record, drawn from the second note: merged.
        [record("knowledge", "Repaint the pier", { excerpt: PIER })],
      ]
    );

  it("a copy and a record with nothing of its own are listed with their reason", async () => {
    const out = await structure();
    expect(out.stats.extractedFolded).toEqual([
      { title: "Harbour mood", file: "Harbour.md", reason: "no-own-content" },
      { title: "Crane facts", file: "Harbour.md", reason: "section-copy" },
    ]);
    const report = buildImportQualityReport({
      operations: out.operations,
      stats: out.stats as unknown as Record<string, unknown>,
      itemCount: 2,
    });
    expect(report.foldedRecords).toEqual([
      {
        title: "Harbour mood",
        file: "Harbour.md",
        reason:
          "no passage of the note carries it and it has no field of its own",
      },
      {
        title: "Crane facts",
        file: "Harbour.md",
        reason: "it only copied the note's text, nothing of its own was left",
      },
    ]);
  });

  it("drawn = made + merged + listed, counted on the rows", async () => {
    const out = await structure();
    expect(out.stats.extractedDrawn).toBe(4);
    expect(out.stats.duplicatesMerged).toBe(1);
    const refs = out.drawnRecordRefs ?? new Set<string>();
    expect(
      accountDrawnRecords({
        drawn: out.stats.extractedDrawn,
        operations: out.operations,
        refs,
        duplicates: out.stats.duplicatesMerged,
        mergedRows: [],
        folded: out.stats.extractedFolded.length,
      })
    ).toEqual({ drawn: 4, made: 1, merged: 1, folded: 2 });
    const report = buildImportQualityReport({
      operations: out.operations,
      stats: out.stats as unknown as Record<string, unknown>,
      itemCount: 2,
      drawn: { refs, mergedRows: [] },
    });
    expect(report.counts).toMatchObject({
      drawn: 4,
      drawnMade: 1,
      drawnMerged: 1,
      drawnFolded: 2,
    });
    expect(report.findings.map((f) => f.id)).not.toContain("drawn-unaccounted");
  });

  it("a row dropped without a word is said", async () => {
    const out = await structure();
    const refs = out.drawnRecordRefs ?? new Set<string>();
    // A later stage drops the made record and says nothing.
    const operations = out.operations.filter(
      (op) => !(op.op === "create_entity" && op.ref && refs.has(op.ref))
    );
    const report = buildImportQualityReport({
      operations,
      stats: out.stats as unknown as Record<string, unknown>,
      itemCount: 2,
      drawn: { refs, mergedRows: [] },
    });
    const finding = report.findings.find((f) => f.id === "drawn-unaccounted");
    expect(finding?.severity).toBe("warn");
    expect(finding?.metric).toBe(1);
    expect(finding?.message).toContain("were neither made nor listed");
  });
});
