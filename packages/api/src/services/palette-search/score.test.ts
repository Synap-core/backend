/**
 * The one score. Each row rules out a wrong outcome:
 *  - exact title 1, a title starting with the words above one that merely
 *    holds them (rules out "position never matters");
 *  - a typed prefix and one typo still match (the index forgave them);
 *  - words that match nothing cannot pass the floor on the source's rank
 *    alone (rules out "the index's best is always an answer");
 *  - the words scored are the WANTED ones the grammar read: an excluded
 *    `-word` is never scored as wanted (rules out "`pricing -principles`
 *    drops the rows that only say pricing"), a phrase's words are.
 */
import { describe, expect, it } from "vitest";
import { PALETTE_NAME_MATCH_FLOOR } from "@synap-core/types/cell-bridge";
import { parseSearchQuery } from "@synap-core/types/vocabulary";
import { lexicalScore, passesFloor, rowScore, wantedWords } from "./score.js";

describe("score", () => {
  it("ranks exact, then starts-with, then contains", () => {
    const t = ["acme"];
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

describe("the wanted words", () => {
  const wanted = (q: string) => wantedWords(parseSearchQuery(q, []));

  it("an excluded word is not wanted; a phrase's words are", () => {
    expect(wanted("pricing -principles")).toEqual(["pricing"]);
    expect(wanted('-"old plan" acme')).toEqual(["acme"]);
    expect(wanted('"road map" acme')).toEqual(["acme", "road", "map"]);
    expect(wanted("-principles")).toEqual([]);
  });

  it("a title with only the wanted word scores as if the excluded word was never typed", () => {
    const signal = 0.2;
    const asTyped = rowScore({
      terms: wanted("pricing -principles"),
      title: "Pricing",
      signal,
    });
    expect(asTyped).toBe(
      rowScore({ terms: wanted("pricing"), title: "Pricing", signal })
    );
    expect(passesFloor(asTyped)).toBe(true);
    // The excluded word lifts nothing.
    expect(
      rowScore({
        terms: wanted("pricing -principles"),
        title: "Principles",
        signal,
      })
    ).toBeLessThan(0.3);
  });

  it("a row that misses a typed word fails the floor (zebra plan vs plan)", () => {
    const miss = rowScore({
      terms: ["zebra", "plan"],
      title: "Plan: roadmap",
      signal: 1,
    });
    expect(passesFloor(miss)).toBe(false);
    const hit = rowScore({
      terms: ["zebra", "plan"],
      title: "Zebra plan",
      signal: 1,
    });
    expect(passesFloor(hit)).toBe(true);
    // a single word is never starved
    expect(
      passesFloor(
        rowScore({ terms: ["plan"], title: "Plan: roadmap", signal: 1 })
      )
    ).toBe(true);
  });

  it("the name-match floor sits between a snippet-only match and a title match", () => {
    // Best a row can do through its snippet alone (perfect match, full signal)
    // is 0.8 * 0.6 + 0.2 = 0.68; a full title match with no signal is 0.8.
    const snippetOnly = rowScore({
      terms: ["acme"],
      title: "Weekly rollout",
      snippet: "acme",
      signal: 1,
    });
    const titleOnly = rowScore({ terms: ["acme"], title: "Acme", signal: 0 });
    expect(snippetOnly).toBe(0.68);
    expect(snippetOnly).toBeLessThan(PALETTE_NAME_MATCH_FLOOR);
    expect(titleOnly).toBeGreaterThanOrEqual(PALETTE_NAME_MATCH_FLOOR);
  });
});
