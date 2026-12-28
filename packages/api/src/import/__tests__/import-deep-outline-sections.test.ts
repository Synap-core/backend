/**
 * Round 27 of the import dogfood (independent score of round 25): a
 * 4,379-character meeting note with no "#" heading and 29 numbered outline
 * points ("2. Paymaster") was ONE section, so the one-per-section rule kept
 * one record (the longest quote, a telecom bullet) and folded the point
 * about the paymaster (a need and its options) as a restatement of the note,
 * only counted in the review.
 *
 *  - an outline line at the note's top level starts a section like a heading;
 *  - within a section and the note's cap, a passage that states a need,
 *    options, a decision, an open question or a strategy point beats a
 *    merely longer one;
 *  - a record folded by the section limit has its own reason, is named in
 *    the review, and never describes the note.
 *
 * Driven through the real `deepStructureImportItems` with the model's answer
 * stubbed, and the real `buildImportQualityReport`.
 */
import { describe, it, expect, vi } from "vitest";
import {
  deepStructureImportItems,
  type DeepStructureStats,
  type StructureCapableClient,
} from "../import-deep.js";
import type { ImportItem } from "../import-items.js";
import { noteSections, passageSignal } from "../extracted-records.js";
import { buildImportQualityReport } from "../quality-report.js";

const deps = { logger: { warn: () => {} } };

type Op = { op: string; ref?: string; title?: string; description?: string };

const record = (title: string, excerpt: string) => ({
  tempId: title,
  profileSlug: "knowledge",
  title,
  description: `${title}.`,
  excerpt,
  confidence: 0.9,
});

const run = async (title: string, body: string, entities: unknown[]) => {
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
      structure: vi.fn(async () => ({ entities, relations: [] })),
    } as unknown as StructureCapableClient,
    { validSlugs: new Set(["note", "knowledge", "task"]) },
    deps
  );
  const ops = out.operations as unknown as Op[];
  return {
    out,
    stats: out.stats,
    note: ops.find((o) => o.ref === "src0")!,
    made: ops
      .filter((o) => o.op === "create_entity" && o.ref !== "src0")
      .map((o) => o.title),
  };
};

const TELECOM =
  "The telecom costs went up again this quarter, mostly on the roaming plans of the field team in three countries.";
const PAYMASTER =
  "A paymaster is needed so that people can bundle their transactions.";
const STORAGE =
  "The storage nodes were moved to a new rack in the data centre, next to the backup servers and the old archive machines.";
const STORAGE_DECISION = "Decision: we keep two copies of every file.";

/** Plain points of a meeting, three lines under each: no signal word. */
const fillerPoints = (from: number, count: number): string[] =>
  Array.from({ length: count }, (_, k) => {
    const n = from + k;
    return [
      `${n}. Topic ${n}`,
      `   - The team went over topic ${n} for a while during the call.`,
      `   - Someone shared a link about topic ${n} in the chat.`,
      `   - Topic ${n} comes back at the next weekly call.`,
    ];
  }).flat();

// A meeting note shaped like the one of round 27: numbered points, each
// with its lines under it, no "#" heading, well past a short note.
const MEETING = [
  "Weekly call with the Hashguard team.",
  "1. Telecom",
  `   - ${TELECOM}`,
  "   - The field team keeps using its old phones.",
  "   - The contract renews in the spring.",
  "2. Paymaster",
  `   - ${PAYMASTER}`,
  "   - Options: the platform pays, a gas token, or a third party.",
  "3. Storage",
  `   - ${STORAGE}`,
  `   - ${STORAGE_DECISION}`,
  "   - The rack has room for four more nodes.",
  ...fillerPoints(4, 14),
].join("\n");

describe("an outline line starts a section like a heading", () => {
  it("the meeting note is long, outline-shaped, with no heading", () => {
    expect(MEETING.length).toBeGreaterThan(2500);
    expect(MEETING).not.toMatch(/^\s*#/m);
  });

  it("numbered points with lines under them are sections; a flat list is not", () => {
    // One section before the first point, then one per point.
    expect(noteSections(MEETING)).toHaveLength(1 + 3 + 14);
    const flat = [
      "Particles of the standard model.",
      "- Electron",
      "- Quarks: up and down",
      "- A proton is two up quarks and one down",
    ].join("\n");
    expect(noteSections(flat)).toHaveLength(1);
    // A sentence at the top level is a point of the list, not a title.
    const sentences = [
      "- The team met on Monday and went over the plan for the release.",
      "  It was a long call.",
      "- Everyone agreed on the date.",
    ].join("\n");
    expect(noteSections(sentences)).toHaveLength(1);
  });

  it("a long outline note keeps its paymaster point next to a longer quote, and stays undescribed", async () => {
    const { made, note, stats } = await run("Hashguard", MEETING, [
      record("Telecom costs went up", TELECOM),
      record("Paymaster needed for bundled transactions", PAYMASTER),
    ]);
    expect(made).toEqual([
      "Telecom costs went up",
      "Paymaster needed for bundled transactions",
    ]);
    expect(stats.extractedFolded).toEqual([]);
    expect(note.description).toBeUndefined();
  });
});

describe("within a section, a point with signal beats a longer quote", () => {
  it("cue words in English and French", () => {
    expect(passageSignal(PAYMASTER)).toBe(1);
    expect(
      passageSignal(
        "Il faut un paymaster ; les pistes : la plateforme paie, ou un jeton."
      )
    ).toBe(2);
    expect(passageSignal(STORAGE_DECISION)).toBe(1);
    expect(passageSignal("Question ouverte : qui paie le gaz ?")).toBe(1);
    expect(passageSignal(TELECOM)).toBe(0);
    expect(passageSignal(STORAGE)).toBe(0);
  });

  it("the decision is kept, the longer quote of its section folded, named, and the note undescribed", async () => {
    const { made, note, stats, out } = await run("Hashguard", MEETING, [
      record("Storage nodes moved to a new rack", STORAGE),
      record("Two copies of every file", STORAGE_DECISION),
    ]);
    expect(made).toEqual(["Two copies of every file"]);
    expect(stats.extractedDropped["section-limit"]).toBe(1);
    expect(stats.extractedDropped["restates-note"]).toBe(0);
    expect(stats.extractedFolded).toEqual([
      {
        title: "Storage nodes moved to a new rack",
        file: "Hashguard.md",
        reason: "section-limit",
        keptTitle: "Two copies of every file",
      },
    ]);
    // A part of the note is not the note: its description is not the note's.
    expect(note.description).toBeUndefined();

    // The review names the folded record and says why.
    const report = buildImportQualityReport({
      operations: out.operations,
      stats: out.stats as unknown as Record<string, unknown>,
      itemCount: 1,
    });
    const finding = report.findings.find((f) => f.id === "folded-records");
    expect(finding?.metric).toBe(1);
    expect(finding?.message).toContain(
      '"Storage nodes moved to a new rack" (Hashguard.md: its section gives one record, and "Two copies of every file" was kept)'
    );
  });
});

describe("a note's limit follows its sections: six sections give six records", () => {
  // Six sections of three plain sentences; the last carries a need. The
  // note is short (word limit 5) but has six sections, so its limit is 6.
  // Which record survives a binding limit is tested on `recordsOverCap`
  // (extracted-records-note-limit-sections.test.ts).
  const plain = (n: number) =>
    `Section ${n} says the team met again about part ${n} of the work.`;
  const sections = Array.from({ length: 6 }, (_, k) => [
    `## Part ${k}`,
    k === 5 ? PAYMASTER : plain(k),
    `A second line about part ${k}, said once more.`,
    `A third line about part ${k}, for the length.`,
  ]).flat();
  const body = sections.join("\n");

  it("the sixth record, with a need, is kept with the five plain ones; none is past the limit", async () => {
    const { made, stats } = await run(
      "Parts",
      body,
      Array.from({ length: 6 }, (_, k) =>
        k === 5
          ? record("Paymaster needed", PAYMASTER)
          : record(`Part ${k}`, plain(k))
      )
    );
    expect(made).toEqual([
      "Part 0",
      "Part 1",
      "Part 2",
      "Part 3",
      "Part 4",
      "Paymaster needed",
    ]);
    const folded: DeepStructureStats["extractedFolded"] = [];
    expect(stats.extractedFolded).toEqual(folded);
  });
});
