/**
 * A decision's passage is found in its note by one search in the note with its
 * whitespace collapsed, so a long note and a long passage stay fast, and the
 * span still lands on the passage as written (line breaks and all).
 */
import { describe, it, expect } from "vitest";
import { sourceText, wholeSentence } from "../extracted-records.js";

// Generous for a cold CI runner.
const BUDGET_MS = 1000;

describe("a passage is placed in its note in linear time", () => {
  it("places a 3,000-word passage that nearly matches a 100,000-word note within the budget", () => {
    const source = sourceText(`${"a ".repeat(100_000)}b.`);
    const passage = `${"a ".repeat(3_000)}c`;
    const started = performance.now();
    expect(wholeSentence(passage, source)).toBe(passage);
    expect(performance.now() - started).toBeLessThan(BUDGET_MS);
  });

  it("widens a passage to its whole sentence in the note as written", () => {
    const source = sourceText(
      "Intro line.\n\nWe chose   Hono\nfor the API. It is small.\n"
    );
    expect(wholeSentence("chose Hono for", source)).toBe(
      "We chose   Hono\nfor the API."
    );
  });

  it("places a passage after a decomposed accent in the note as written", () => {
    const source = sourceText(
      "Cafe\u0301 au lait. Second sentence here. Third."
    );
    expect(wholeSentence("Second sentence", source)).toBe(
      "Second sentence here."
    );
  });
});
