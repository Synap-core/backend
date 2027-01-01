/**
 * The pure half of `graph.neighbours`: scored rows to link candidates. The
 * vector SQL needs pgvector, which PGlite does not run, so the read itself is
 * left to the pod and CI's live gate; what is pinned here is the rule around
 * it: similarity is `1 - distance`, under `minSim` is dropped, `k` caps, and a
 * near-identical row is FLAGGED a possible duplicate, never dropped.
 */

import { describe, it, expect } from "vitest";
import {
  classifyNeighbours,
  POSSIBLE_DUPLICATE_AT,
} from "./entity-neighbours.js";

const row = (id: string, distance: number) => ({
  id,
  title: `title ${id}`,
  kind: "note",
  distance,
});

describe("classifyNeighbours", () => {
  it("scores 1 - distance at three decimals, keeping the order given", () => {
    const out = classifyNeighbours([row("a", 0.1234), row("b", 0.2)], {
      k: 10,
      minSim: 0.5,
    });
    expect(out.map((n) => [n.id, n.similarity])).toEqual([
      ["a", 0.877],
      ["b", 0.8],
    ]);
  });

  it("flags from the duplicate threshold up, and does not drop those rows", () => {
    expect(POSSIBLE_DUPLICATE_AT).toBe(0.92);
    const out = classifyNeighbours(
      [row("twin", 0.05), row("edge", 0.08), row("link", 0.15)],
      { k: 10, minSim: 0.5 }
    );
    expect(out.map((n) => [n.id, n.possibleDuplicate])).toEqual([
      ["twin", true],
      ["edge", true],
      ["link", false],
    ]);
  });

  it("drops rows under minSim", () => {
    const out = classifyNeighbours([row("a", 0.2), row("b", 0.4)], {
      k: 10,
      minSim: 0.7,
    });
    expect(out.map((n) => n.id)).toEqual(["a"]);
  });

  it("caps at k", () => {
    const rows = [row("a", 0.1), row("b", 0.2), row("c", 0.3)];
    expect(classifyNeighbours(rows, { k: 2, minSim: 0.5 })).toHaveLength(2);
  });

  it("answers an empty list for no rows", () => {
    expect(classifyNeighbours([], { k: 5, minSim: 0.7 })).toEqual([]);
  });
});
