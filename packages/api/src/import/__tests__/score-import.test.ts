/**
 * The import scorer on a tiny neutral key and two tiny proposals of the same
 * folder: each metric of the answer-key contract is pinned by hand-counted
 * numbers.
 */
import { describe, expect, it } from "vitest";
import {
  foldText,
  renderEvalMarkdown,
  scoreImport,
  type EvalKey,
  type EvalRun,
} from "../eval/score-import.js";
import { DRAWN_FROM_NOTE_RELATION } from "../extracted-records.js";

const key: EvalKey = {
  version: 1,
  corpus: "garden",
  notes: [
    {
      file: "Plants/Roses.md",
      shape: "long-sectioned",
      expect: [
        {
          id: "water",
          idea: "Water at dawn",
          kind: "knowledge",
          altKinds: ["decision"],
          anyOf: ["dawn"],
        },
        {
          id: "prune",
          idea: "Prune in winter",
          kind: "decision",
          anyOf: ["prune", "taille"],
          allOf: ["winter"],
        },
        // Never drawn: the one missed required idea.
        { id: "soil", idea: "Soil is acid", kind: "knowledge", anyOf: ["ph"] },
        {
          id: "shed",
          idea: "The shed supplier",
          kind: "company",
          anyOf: ["Éts Verdure"],
          required: false,
        },
      ],
      forbid: [{ anyOf: ["sell the garden"], why: "never said" }],
    },
    { file: "Stub.md", shape: "stub", stays: "note" },
  ],
};

const record = (
  ref: string,
  profileSlug: string,
  title: string,
  extra: Record<string, unknown> = {}
) => ({ op: "create_entity", ref, profileSlug, title, ...extra });

const derived = (sourceRef: string, targetRef: string) => ({
  op: "create_relation",
  type: DRAWN_FROM_NOTE_RELATION,
  sourceRef,
  targetRef,
});

const fileNote = (ref: string, sourcePath: string) =>
  record(ref, "note", ref, { properties: { sourcePath } });

/** Run 1: the stub is already in the pod; its path comes on the fill update. */
const first: EvalRun = {
  quality: { counts: { inventedFieldsDropped: 12 } },
  operations: [
    fileNote("src0", "Plants/Roses.md"),
    record("src1", "note", "Stub", { existingEntityId: "x" }),
    {
      op: "update_entity",
      ref: "src1-fill",
      patch: { properties: { sourcePath: "Stub.md" } },
    },
    fileNote("src2", "Unkeyed.md"),
    // Matched, right kind, a claim of its own.
    record("e0", "knowledge", "Watering time", {
      properties: { ek_claim: "Roses drink best at DAWN, not noon" },
    }),
    // Matched on anyOf + allOf, through the body; wrong kind.
    record("e1", "knowledge", "Pruning", {
      content: "Taille: cut back in winter.",
      properties: { ek_claim: "Pruning" },
    }),
    // Optional idea, linked to a pod record, accents folded, via mentions.
    record("e2", "company", "Ets verdure", { existingEntityId: "y" }),
    // Matches no idea, and is forbidden.
    record("e3", "decision", "We will sell the garden"),
    // Drawn from a stub.
    record("e4", "task", "Buy gloves"),
    // Of a note the key does not list.
    record("e5", "task", "Call the dawn team"),
    derived("e0", "src0"),
    derived("e1", "src0"),
    {
      op: "create_relation",
      type: "mentions",
      sourceRef: "src0",
      targetRef: "e2",
    },
    derived("e3", "src0"),
    derived("e4", "src1"),
    derived("e5", "src2"),
    record("folder", "note", "Plants", { properties: { isContainer: true } }),
  ],
};

/** Run 2: the watering idea comes back as a decision. */
const second: EvalRun = {
  quality: { counts: { inventedFieldsDropped: 0 } },
  operations: [
    fileNote("src0", "Plants/Roses.md"),
    fileNote("src1", "Stub.md"),
    record("e0", "decision", "Water at dawn"),
    derived("e0", "src0"),
  ],
};

describe("scoreImport", () => {
  const report = scoreImport(key, [first, second]);
  const [one, two] = report.runs;

  it("folds case, accents and punctuation", () => {
    expect(foldText("  L'Été,  à  L-OMBRE! ")).toBe("l ete a l ombre");
  });

  it("counts a run: recall, precision, kind, claim, invented fields", () => {
    expect(one.counts).toEqual({
      requiredIdeas: 3,
      requiredMatched: 2,
      records: 5,
      recordsMatched: 3,
      duplicates: 0,
      kindRight: 2,
      knowledge: 2,
      knowledgeWithClaim: 1,
    });
    expect(one.metrics).toEqual({
      recall: 2 / 3,
      precision: 3 / 5,
      kindAccuracy: 2 / 3,
      claimQuality: 1 / 2,
      // 12 dropped over the 6 records the run made, keyed or not.
      inventedFieldsPerRecord: 2,
      forbiddenHits: 1,
      stubViolations: 1,
    });
    expect(one.outsideKey).toBe(1);
  });

  it("names what each record matched and what each note missed", () => {
    expect(
      one.records.map((r) => [r.ref, r.idea, r.kindRight, r.forbidden])
    ).toEqual([
      ["e0", "Plants/Roses.md#water", true, []],
      ["e1", "Plants/Roses.md#prune", false, []],
      ["e2", "Plants/Roses.md#shed", true, []],
      ["e3", null, null, ["never said"]],
      ["e4", null, null, []],
    ]);
    expect(one.notes[0].missed.map((m) => m.id)).toEqual(["soil"]);
    expect(one.notes.map((n) => n.present)).toEqual([true, true]);
  });

  it("scores per note and per shape, with null for nothing to measure", () => {
    expect(one.notes[0].metrics.precision).toBe(3 / 4);
    expect(one.shapes.stub.metrics).toMatchObject({
      recall: null,
      precision: 0,
      kindAccuracy: null,
      stubViolations: 1,
    });
    expect(one.shapes["long-sectioned"].metrics.recall).toBe(2 / 3);
    expect(two.shapes.stub.metrics).toMatchObject({
      precision: null,
      stubViolations: 0,
    });
  });

  it("gives the mean and spread over runs, and the kind flips", () => {
    expect(report.overRuns.all.recall).toEqual({
      mean: (2 / 3 + 1 / 3) / 2,
      spread: 2 / 3 - 1 / 3,
    });
    expect(report.overRuns.all.stubViolations).toEqual({
      mean: 0.5,
      spread: 1,
    });
    // Run 2 has no knowledge record: its claim quality is left out, not zero.
    expect(report.overRuns.all.claimQuality).toEqual({ mean: 0.5, spread: 0 });
    // "prune" is missed in run 2, which is no flip.
    expect(report.overRuns.kindFlips).toEqual([
      {
        idea: "Plants/Roses.md#water",
        kinds: [["knowledge"], ["decision"]],
      },
    ]);
  });

  it("gives a record one idea: most phrases, then the first in the key", () => {
    const both: EvalKey = {
      ...key,
      notes: [
        {
          file: "Plants/Roses.md",
          shape: "prose",
          expect: [
            { id: "a", idea: "a", kind: "task", anyOf: ["gloves"] },
            { id: "b", idea: "b", kind: "task", anyOf: ["buy", "gloves"] },
            { id: "c", idea: "c", kind: "task", anyOf: ["buy", "gloves"] },
          ],
        },
      ],
    };
    const run: EvalRun = {
      operations: [
        fileNote("src0", "Plants/Roses.md"),
        record("e0", "task", "Buy gloves"),
        derived("e0", "src0"),
      ],
    };
    const [scored] = scoreImport(both, [run]).runs;
    expect(scored.records[0].idea).toBe("Plants/Roses.md#b");
    // No quality block: unmeasured, not zero invented fields.
    expect(scored.metrics.inventedFieldsPerRecord).toBeNull();
  });

  const ideas: EvalKey = {
    version: 1,
    corpus: "tools",
    notes: [
      {
        file: "Tools.md",
        shape: "prose",
        expect: [
          { id: "saw", idea: "saw", kind: "task", anyOf: ["saw", "blade"] },
          { id: "axe", idea: "axe", kind: "task", anyOf: ["axe"] },
        ],
      },
    ],
  };
  const drawn = (...titles: string[]) => {
    const run: EvalRun = {
      operations: [
        fileNote("src0", "Tools.md"),
        ...titles.flatMap((title, i) => [
          record(`e${i}`, "task", title),
          derived(`e${i}`, "src0"),
        ]),
      ],
    };
    return scoreImport(ideas, [run]).runs[0];
  };

  it("gives an idea one record: the rest are imprecise duplicates", () => {
    const run = drawn("Oil the saw", "Saw blade", "File the blade", "Axe saw");
    // The most phrases take "saw"; "Axe saw" still takes the free "axe".
    expect(run.records.map((r) => [r.idea, r.duplicateOf])).toEqual([
      [null, "Tools.md#saw"],
      ["Tools.md#saw", null],
      [null, "Tools.md#saw"],
      ["Tools.md#axe", null],
    ]);
    expect(run.counts.duplicates).toBe(2);
    expect(run.metrics.precision).toBe(1 / 2);
    // A tie goes to the first record in operation order.
    expect(drawn("Saw one", "Saw two").records.map((r) => r.idea)).toEqual([
      "Tools.md#saw",
      null,
    ]);
  });

  it("matches whole words only", () => {
    const run = drawn("Sawdust on the taxes", "The AXE!");
    expect(run.records.map((r) => r.idea)).toEqual([null, "Tools.md#axe"]);
  });

  it("refuses a proposal with no operations and a rule with no phrase", () => {
    expect(() => scoreImport(key, [{} as EvalRun])).toThrow("operations");
    expect(() =>
      scoreImport(
        {
          ...key,
          notes: [{ file: "a.md", shape: "stub", forbid: [{ why: "x" }] }],
        },
        [second]
      )
    ).toThrow("no usable phrase");
  });

  it("writes the tables", () => {
    const markdown = renderEvalMarkdown(report);
    expect(markdown).toContain("| long-sectioned | 50% (±33%) |");
    expect(markdown).toContain("Plants/Roses.md#water: knowledge / decision");
    expect(markdown).toContain("missed: Plants/Roses.md#soil");
  });
});
