/**
 * Security review, 24 Dec 2026: a table's separator row was read with
 * `^\s*\|?[\s:|-]+\|[\s:|-]*$`, which tries every split of a run of pipes, so
 * one note line of 50,000 "|" and an "x" held the API for about 10 s (every
 * line of every note goes through `sourceText`). `isTableSeparator` reads
 * the line once, and says what the pattern said.
 */
import { describe, it, expect } from "vitest";
import { isTableSeparator, sourceText } from "../extracted-records.js";

const PIPES = 200_000;
// Generous for a cold CI runner; the old pattern needs minutes at this size.
const BUDGET_MS = 1000;

const timed = (run: () => unknown): number => {
  const started = performance.now();
  run();
  return performance.now() - started;
};

describe("a table's separator row is read in linear time", () => {
  it("reads a note line of 200,000 pipes and a letter within the budget", () => {
    const line = `${"|".repeat(PIPES)}x`;
    expect(timed(() => sourceText(`| Name | API |\n${line}\n`))).toBeLessThan(
      BUDGET_MS
    );
    expect(timed(() => isTableSeparator(line))).toBeLessThan(BUDGET_MS);
  });

  it("knows a separator row from a table row", () => {
    expect(isTableSeparator("| --- | :-: |")).toBe(true);
    expect(isTableSeparator("|---|---|")).toBe(true);
    expect(isTableSeparator("  | :--- | ---: |  ")).toBe(true);
    expect(isTableSeparator("--- | ---")).toBe(true);
    expect(isTableSeparator("| a | b |")).toBe(false);
    expect(isTableSeparator("|")).toBe(false);
    expect(isTableSeparator("| --- | x")).toBe(false);
  });

  it("keeps a table's header as its rows' context, never the separator", () => {
    const source = sourceText(
      "## Services\n| Name | API |\n| --- | --- |\n| Hono | yes |\n"
    );
    expect(source.context?.get("| Hono | yes |")).toEqual([
      "Services",
      "| Name | API |",
    ]);
  });
});
