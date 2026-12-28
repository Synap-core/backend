/**
 * Round 28 of the import dogfood (the proposal of round 27): the review named
 * 20 of 38 folded records and wrote the other 18 nowhere; each section fold
 * said "another record was kept, or the section is too short", even when
 * nothing of the note was kept; and a question the author asks carried no
 * signal, so it was lost to the short-section rule.
 *
 * Driven through the real `passageSignal`, `recordsPastSectionLimit`,
 * `deepStructureImportItems` (the model's answer stubbed) and
 * `buildImportQualityReport`.
 */
import { describe, it, expect, vi } from "vitest";
import {
  deepStructureImportItems,
  type ImportFoldedRecord,
  type StructureCapableClient,
} from "../import-deep.js";
import type { ImportItem } from "../import-items.js";
import {
  passageSignal,
  recordsPastSectionLimit,
} from "../extracted-records.js";
import { buildImportQualityReport } from "../quality-report.js";

const deps = { logger: { warn: () => {} } };

const ASKED =
  "What about the tides, and how to link them to the moon ? Yes, they have no simple rule near the coast.";
const UNKNOWN =
  "The other two rings are unstable. And we don't know why the second ring exists.";
const PLAIN =
  "The pier was painted green last summer by the crew of the harbour office.";

describe("a question the author asks is an open question", () => {
  it("a sentence ending in ?, French spacing too, or an avowed unknown", () => {
    expect(passageSignal(ASKED)).toBe(1);
    expect(passageSignal("Why is the sky dark at night?")).toBe(1);
    expect(passageSignal(UNKNOWN)).toBe(1);
    expect(passageSignal("We do not know who pays.")).toBe(1);
    expect(passageSignal("No idea how the crane turns.")).toBe(1);
    expect(passageSignal("On ne sait pas encore. Je ne sais pas.")).toBe(1);
  });

  it("counts once with the other open-question cues", () => {
    expect(passageSignal("Open question: we don't know, who pays ?")).toBe(1);
  });

  it("a ? in an address or alone in a cell asks nothing", () => {
    expect(passageSignal("See https://example.org/page?id=4 for it.")).toBe(0);
    expect(passageSignal("| pier | ? |")).toBe(0);
    expect(passageSignal(PLAIN)).toBe(0);
  });
});

const known = (excerpt: string) => ({
  keep: true,
  slug: "knowledge",
  excerpt,
});

describe("each fold tells which condition fired", () => {
  it("a short untitled section keeps none", () => {
    const body = PLAIN;
    expect([...recordsPastSectionLimit([known(PLAIN)], body)]).toEqual([
      [0, null],
    ]);
  });

  it("a short section that asks a question keeps its record", () => {
    const body = `## Tides\n${ASKED}`;
    expect(recordsPastSectionLimit([known(ASKED)], body).size).toBe(0);
  });

  it("past the section's record, the one finally kept is named", () => {
    const one = "The pier is long.";
    const two = "The pier was painted green last summer.";
    const three =
      "The harbour office wants to repaint the whole pier again before the autumn storms come.";
    const body = `## Pier\n${one} ${two} ${three}`;
    // Each record outranks the one before: both folds name the last.
    expect([
      ...recordsPastSectionLimit([known(one), known(two), known(three)], body),
    ]).toEqual([
      [0, 2],
      [1, 2],
    ]);
  });
});

const record = (title: string, excerpt: string) => ({
  tempId: title,
  profileSlug: "knowledge",
  title,
  excerpt,
  confidence: 0.9,
});

const item = (title: string, body: string): ImportItem => ({
  title,
  path: [],
  metadata: {},
  body,
  links: [],
  labels: [],
  sourceFile: `${title}.md`,
});

const run = async (note: ImportItem, entities: unknown[]) =>
  deepStructureImportItems(
    [note],
    {
      structure: vi.fn(async () => ({ entities, relations: [] })),
    } as unknown as StructureCapableClient,
    { validSlugs: new Set(["note", "knowledge"]) },
    deps
  );

describe("the review lists every fold with its own reason", () => {
  // An untitled two-line fragment (a titled short section is no longer
  // folded): twenty-four records are folded, none of the note kept.
  // Long enough that no record restates the whole note.
  const wordy = (head: string) =>
    `${head} ${Array.from({ length: 130 }, (_, k) => `buoy ${k}`).join(", ")}.`;
  const fragment = [
    wordy("The crew checked the buoys near the old harbour wall:"),
    wordy("The crew wrote the numbers down:"),
  ];
  const body = fragment.join("\n");
  const lines = Array.from({ length: 24 }, (_, k) => fragment[k % 2]!);

  it("24 folds: the message is capped, the list is whole", async () => {
    const out = await run(
      item("Buoys", body),
      lines.map((line, k) => record(`Buoy ${k} was checked`, line))
    );
    const report = buildImportQualityReport({
      operations: out.operations,
      stats: out.stats as unknown as Record<string, unknown>,
      itemCount: 1,
    });
    expect(report.foldedRecords).toEqual(
      lines.map((_, k) => ({
        title: `Buoy ${k} was checked`,
        file: "Buoys.md",
        reason: "its section is too short to give a record",
      }))
    );
    const message = report.findings.find(
      (f) => f.id === "folded-records"
    )!.message;
    expect(message).toContain("and 4 more");
    expect(message).toContain("folded records list every one of them");
    expect(message).not.toContain("was kept");
  });

  it("a section fold names the record kept instead", async () => {
    const short = "The pier is long.";
    const long =
      "The harbour office will repaint the whole pier before the autumn storms come.";
    // A long note: a short one folds every record as a restatement of it.
    const log = Array.from(
      { length: 30 },
      (_, k) =>
        `On day ${k} the harbour crew wrote down the height of the tide.`
    ).join(" ");
    const body = `## Pier\n${short} ${long} It is old.\n## Log\n${log}`;
    expect(body.length).toBeGreaterThan(1500);
    const out = await run(item("Pier", body), [
      record("The pier is long", short),
      record("Repaint the pier before autumn", long),
    ]);
    const folded: ImportFoldedRecord[] = [
      {
        title: "The pier is long",
        file: "Pier.md",
        reason: "section-limit",
        keptTitle: "Repaint the pier before autumn",
      },
    ];
    expect(out.stats.extractedFolded).toEqual(folded);
    const report = buildImportQualityReport({
      operations: out.operations,
      stats: out.stats as unknown as Record<string, unknown>,
      itemCount: 1,
    });
    expect(report.foldedRecords).toEqual([
      {
        title: "The pier is long",
        file: "Pier.md",
        reason:
          'its section gives one record, and "Repaint the pier before autumn" was kept',
        keptTitle: "Repaint the pier before autumn",
      },
    ]);
  });

  it("a preferred record past the note's cap is not called kept", () => {
    const report = buildImportQualityReport({
      operations: [],
      stats: {
        extractedFolded: [
          {
            title: "A",
            file: "n.md",
            reason: "section-limit",
            keptTitle: "B",
            keptPastCap: true,
          },
        ],
      },
      itemCount: 1,
    });
    expect(report.foldedRecords).toEqual([
      {
        title: "A",
        file: "n.md",
        reason:
          'its section gives one record, and "B" was preferred, itself past the note\'s record limit',
      },
    ]);
  });
});
