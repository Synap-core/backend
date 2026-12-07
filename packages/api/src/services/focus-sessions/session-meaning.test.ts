/**
 * The meaning rule (`session-meaning.ts`), pure: cosine similarity, and which
 * sessions a topic means (the recall floor, the band around the best, the
 * per-topic cap). The read itself (candidates, one batch, degrade) runs for
 * real in `work-graph.query.pglite.test.ts`.
 */
import { describe, it, expect } from "vitest";
import {
  cosineSimilarity,
  matchSessionsByMeaning,
  sessionMeaningText,
  SESSION_MEANING_PER_TOPIC,
  SESSION_MEANING_TEXT_MAX,
} from "./session-meaning.js";

describe("cosineSimilarity", () => {
  it("is 1 for the same direction, 0 for orthogonal or empty vectors", () => {
    expect(cosineSimilarity([1, 2], [2, 4])).toBeCloseTo(1, 6);
    expect(cosineSimilarity([1, 0], [0, 1])).toBe(0);
    expect(cosineSimilarity([], [])).toBe(0);
    expect(cosineSimilarity([0, 0], [1, 1])).toBe(0);
    // Vectors of different lengths are never compared.
    expect(cosineSimilarity([1, 1], [1, 1, 1])).toBe(0);
  });
});

describe("matchSessionsByMeaning", () => {
  const topic = [1, 0, 0];
  const at = (similarity: number) => [
    similarity,
    Math.sqrt(1 - similarity * similarity),
    0,
  ];

  it("keeps the most similar first, within the band of the best", () => {
    const [matches] = matchSessionsByMeaning(
      [topic],
      [
        { id: "far", vector: at(0.8) },
        { id: "best", vector: at(0.95) },
        { id: "near", vector: at(0.9) },
      ]
    );
    // 0.8 is 0.15 below the best: outside the band.
    expect(matches).toEqual([
      { sessionId: "best", similarity: 0.95 },
      { sessionId: "near", similarity: 0.9 },
    ]);
  });

  it("drops what is under the recall floor, even when it is the best", () => {
    const [matches] = matchSessionsByMeaning(
      [topic],
      [{ id: "noise", vector: at(0.2) }]
    );
    expect(matches).toEqual([]);
  });

  it("keeps at most a few per topic, and answers each topic on its own", () => {
    const many = Array.from({ length: 6 }, (_, i) => ({
      id: `s${i}`,
      vector: at(0.9),
    }));
    const [first, second] = matchSessionsByMeaning([topic, [0, 0, 1]], many);
    expect(first).toHaveLength(SESSION_MEANING_PER_TOPIC);
    expect(second).toEqual([]);
  });
});

describe("sessionMeaningText", () => {
  it("joins the title and the goal, clipped", () => {
    expect(
      sessionMeaningText({ title: " Lane 3 ", goal: "Draw a room." })
    ).toBe("Lane 3\nDraw a room.");
    expect(sessionMeaningText({ title: null, goal: null })).toBe("");
    expect(
      sessionMeaningText({ goal: "x".repeat(SESSION_MEANING_TEXT_MAX + 50) })
    ).toHaveLength(SESSION_MEANING_TEXT_MAX);
  });
});
