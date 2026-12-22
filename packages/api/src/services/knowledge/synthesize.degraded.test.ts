/**
 * The degraded-retrieval warning is one plain sentence a person reads, never a
 * raw tag like "semantic:vector-down" (review 86f14e8d, K21).
 */
import { describe, expect, it } from "vitest";
import { degradedSentence } from "./synthesize.js";

describe("degradedSentence", () => {
  it("says the vector outage in words, without the code", () => {
    const s = degradedSentence(["semantic:vector-down"]);
    expect(s).not.toMatch(/semantic|vector|DEGRADED|:/);
    expect(s.split(/[.!?]\s/).length).toBe(1);
  });
  it("says any other outage in words too", () => {
    const s = degradedSentence(["library:text-down", "catalog:partial"]);
    expect(s).not.toMatch(/library:|catalog:|DEGRADED/);
  });
});
