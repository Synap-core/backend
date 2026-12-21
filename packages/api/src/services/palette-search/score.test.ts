/**
 * The one score. Each row rules out a wrong outcome:
 *  - exact title 1, a title starting with the words above one that merely
 *    holds them (rules out "position never matters");
 *  - a typed prefix and one typo still match (the index forgave them);
 *  - words that match nothing cannot pass the floor on the source's rank
 *    alone (rules out "the index's best is always an answer").
 */
import { describe, expect, it } from "vitest";
import { lexicalScore, passesFloor, rowScore, wordsOf } from "./score.js";

describe("score", () => {
  it("ranks exact, then starts-with, then contains", () => {
    const t = wordsOf("acme");
    const exact = lexicalScore(t, "Acme");
    const starts = lexicalScore(t, "Acme Corp");
    const holds = lexicalScore(t, "The Acme deal");
    expect(exact).toBe(1);
    expect(starts).toBeGreaterThan(holds);
    expect(exact).toBeGreaterThan(starts);
  });

  it("a prefix and a one-typo word still match; a stranger does not", () => {
    expect(lexicalScore(["acm"], "Acme")).toBeGreaterThan(0.7);
    expect(lexicalScore(["acem"], "Acme")).toBeGreaterThan(0.5);
    expect(lexicalScore(["acme"], "Zebra herd")).toBe(0);
  });

  it("a short word is not typo-forgiven (cat is not car)", () => {
    expect(lexicalScore(["cat"], "car")).toBe(0);
  });

  it("the source's rank alone never passes the floor", () => {
    expect(
      passesFloor(rowScore({ terms: ["acme"], title: "Zebra", signal: 1 }))
    ).toBe(false);
  });

  it("a body match passes the floor but ranks under the same title match", () => {
    const body = rowScore({
      terms: ["acme"],
      title: "Notes",
      snippet: "about acme",
      signal: 0.5,
    });
    const title = rowScore({ terms: ["acme"], title: "Acme", signal: 0.5 });
    expect(passesFloor(body)).toBe(true);
    expect(title).toBeGreaterThan(body);
  });

  it("is within 0..1", () => {
    const s = rowScore({ terms: ["acme"], title: "Acme", signal: 5 });
    expect(s).toBeLessThanOrEqual(1);
    expect(s).toBeGreaterThanOrEqual(0);
  });
});
