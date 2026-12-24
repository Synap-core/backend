/**
 * A pending process update drawn ON its steps, matched by KEY (decision
 * D1): each step it adds, rewrites or removes marked where it is, only the
 * fields that change. Moved from pod admin (`stage-layer-model.ts`, which had
 * no unit test of its own) on 4 Dec 2026.
 */
import { describe, expect, it } from "vitest";
import { readStages, stageLayer } from "./object-stages.js";

const BEFORE = [
  { key: "plan", name: "Plan", goal: "A plan" },
  { key: "build", name: "Build", tools: ["git", "pnpm"] },
  { key: "ship", name: "Ship" },
];

describe("stageLayer: the steps as they will read, each marked against now", () => {
  it("marks a rewrite, an addition and a removal where they are", () => {
    const view = stageLayer(BEFORE, [
      { key: "plan", name: "Plan", goal: "A short plan" },
      { key: "build", name: "Build", tools: ["git", "pnpm"] },
      { key: "test", name: "Test", lessons: ["Run once", "Read the log"] },
    ]);
    expect(view.rows.map((r) => [r.key, r.mark])).toEqual([
      ["plan", "change"],
      ["build", "same"],
      // A removed step stays after the step that preceded it.
      ["ship", "remove"],
      ["test", "add"],
    ]);
    expect(view.rows[0]!.fields).toEqual([
      { key: "goal", mark: "change", before: "A plan", after: "A short plan" },
    ]);
    // A new step: its fields as it sets them, its name already the row's.
    expect(view.rows[3]!.fields).toEqual([
      {
        key: "lessons",
        mark: "add",
        before: null,
        after: "Run once\nRead the log",
      },
    ]);
    expect(view.changes).toBe(3);
  });

  it("a removed step stays after the step that preceded it", () => {
    const view = stageLayer(BEFORE, [
      { key: "ship", name: "Ship" },
      { key: "plan", name: "Plan", goal: "A plan" },
    ]);
    expect(view.rows.map((r) => [r.key, r.mark])).toEqual([
      ["ship", "same"],
      ["plan", "same"],
      ["build", "remove"],
    ]);
  });

  it("with no readable before, only what the request sets, unmarked", () => {
    const view = stageLayer(null, [{ key: "plan" }]);
    expect(view).toEqual({
      rows: [{ key: "plan", name: "Plan", mark: "same", fields: [] }],
      changes: 0,
    });
  });
});

describe("readStages", () => {
  it("keeps keyed steps once, in order; anything unreadable is left out", () => {
    expect(
      readStages([
        { key: "a" },
        { key: "a" },
        { name: "no key" },
        "x",
        null,
      ]).map((s) => s.key)
    ).toEqual(["a"]);
    expect(readStages("nope")).toEqual([]);
  });
});
