/**
 * The whole graph's skeleton (frame contract 20, decision 2329f2e0): the
 * pure fold the server packs its rows with, and the parse a frame reads it
 * with. Each case rules out a wrong outcome:
 *  - a relation to a thing not in the answer never crosses (a hidden thing,
 *    or one the ceiling left out): rules out "an edge reveals a thing";
 *  - above the ceiling the answer is cut and says how many there are:
 *    rules out "a silent cut";
 *  - kinds and relations are tables, indexed, most used first;
 *  - a malformed answer throws: rules out "an empty graph for a failed read".
 */
import { describe, expect, it } from "vitest";
import {
  CELL_BRIDGE_PROJECT_FILTER_OPS,
  CELL_BRIDGE_PROJECT_MERGED_OPS,
  CELL_BRIDGE_PROJECT_SPACE_OPS,
  CELL_BRIDGE_READ_OPS,
  CELL_BRIDGE_SPACE_READ_OPS,
  GRAPH_SKELETON_TITLE_MAX,
  MAP_SELECTION_TYPES,
  graphSkeletonAnswer,
  graphSkeletonTitle,
  isWholeGraphCellKey,
  parseGraphSkeleton,
  parseMapSelection,
} from "./index.js";

const row = (id: string, type: string, title: string | null = id) => ({
  id,
  type,
  title,
});
const rel = (s: string | null, d: string | null, type: string) => ({
  sourceEntityId: s,
  targetEntityId: d,
  type,
});

describe("graph.skeleton in the op table", () => {
  it("takes only the version the host holds; one read on a project; narrowed by a project filter", () => {
    expect(CELL_BRIDGE_READ_OPS["graph.skeleton"]).toEqual(["version"]);
    expect(CELL_BRIDGE_SPACE_READ_OPS.has("graph.skeleton")).toBe(false);
    expect(CELL_BRIDGE_PROJECT_SPACE_OPS.has("graph.skeleton")).toBe(false);
    expect(CELL_BRIDGE_PROJECT_MERGED_OPS.has("graph.skeleton")).toBe(true);
    expect(CELL_BRIDGE_PROJECT_FILTER_OPS["graph.skeleton"]).toBe("filters");
  });

  it("a thing is a map selection a host can read", () => {
    expect(MAP_SELECTION_TYPES).toContain("entity");
    expect(
      parseMapSelection({ mapSelection: { type: "entity", id: "e1" } })
    ).toEqual({ type: "entity", id: "e1" });
  });
});

describe("graphSkeletonAnswer", () => {
  it("packs the things in columns, kinds and relations as tables, most used first", () => {
    const a = graphSkeletonAnswer({
      entities: [
        row("a", "note", "Alpha"),
        row("b", "person", "Bea"),
        row("c", "note", null),
      ],
      relations: [
        rel("a", "b", "mentions"),
        rel("c", "b", "mentions"),
        rel("a", "c", "relates_to"),
      ],
      total: 3,
    });
    expect(a.kinds).toEqual(["note", "person"]);
    expect(a.nodes).toEqual({
      id: ["a", "b", "c"],
      kind: [0, 1, 0],
      title: ["Alpha", "Bea", ""],
    });
    expect(a.relations).toEqual(["mentions", "relates_to"]);
    expect(a.links).toEqual([0, 1, 0, 2, 1, 0, 0, 2, 1]);
    expect(a.total).toBe(3);
    expect(a.cut).toBe(false);
  });

  it("keeps a relation only when both its ends are things of the answer", () => {
    const a = graphSkeletonAnswer({
      entities: [row("a", "note"), row("b", "note")],
      relations: [
        rel("a", "b", "relates_to"),
        rel("a", "hidden", "knows"),
        rel("hidden", "b", "knows"),
        rel(null, "b", "knows"),
        rel("a", "a", "self"),
        rel("a", "b", "relates_to"),
      ],
      total: 2,
    });
    expect(a.links).toEqual([0, 1, 0]);
    expect(a.relations).toEqual(["relates_to"]);
    expect(JSON.stringify(a)).not.toContain("hidden");
    expect(JSON.stringify(a)).not.toContain("knows");
  });

  it("above the ceiling keeps the first things, drops their links to the rest, and says it was cut", () => {
    const a = graphSkeletonAnswer({
      entities: [row("a", "note"), row("b", "note"), row("c", "task")],
      relations: [rel("a", "b", "r"), rel("a", "c", "r")],
      total: 7,
      maxNodes: 2,
    });
    expect(a.nodes.id).toEqual(["a", "b"]);
    expect(a.kinds).toEqual(["note"]);
    expect(a.links).toEqual([0, 1, 0]);
    expect(a.total).toBe(7);
    expect(a.cut).toBe(true);
  });

  it("is cut when the relations read reached its ceiling", () => {
    const a = graphSkeletonAnswer({
      entities: [row("a", "note"), row("b", "note")],
      relations: [rel("a", "b", "r"), rel("b", "a", "r")],
      total: 2,
      maxLinks: 1,
    });
    expect(a.links).toEqual([0, 1, 0]);
    expect(a.cut).toBe(true);
  });

  it("an empty floor is an empty graph, not a failure", () => {
    expect(
      graphSkeletonAnswer({ entities: [], relations: [], total: 0 })
    ).toEqual({
      kinds: [],
      relations: [],
      nodes: { id: [], kind: [], title: [] },
      links: [],
      total: 0,
      cut: false,
    });
  });
});

describe("graphSkeletonTitle", () => {
  it("is one line, cut, and never half a character", () => {
    expect(graphSkeletonTitle("  a\n\tb  ")).toBe("a b");
    expect(graphSkeletonTitle(null)).toBe("");
    expect(graphSkeletonTitle("x".repeat(200))).toHaveLength(
      GRAPH_SKELETON_TITLE_MAX
    );
    const emoji = "x".repeat(GRAPH_SKELETON_TITLE_MAX - 1) + "😀";
    const cut = graphSkeletonTitle(emoji);
    expect(cut).toBe("x".repeat(GRAPH_SKELETON_TITLE_MAX - 1));
  });
});

describe("parseGraphSkeleton", () => {
  const good = {
    ...graphSkeletonAnswer({
      entities: [row("a", "note"), row("b", "person")],
      relations: [rel("a", "b", "r")],
      total: 2,
    }),
    version: "v1",
  };

  it("reads the data and the unchanged answer", () => {
    expect(parseGraphSkeleton(good)).toEqual(good);
    expect(parseGraphSkeleton({ unchanged: true, version: "v1" })).toEqual({
      unchanged: true,
      version: "v1",
    });
  });

  it("throws on an answer that is not one, never an empty graph", () => {
    const bad: unknown[] = [
      null,
      [],
      { ...good, version: "" },
      { ...good, nodes: { ...good.nodes, kind: [0] } },
      { ...good, nodes: { ...good.nodes, kind: [0, 9] } },
      { ...good, links: [0, 1] },
      { ...good, links: [0, 5, 0] },
      { ...good, links: [0, 1, 3] },
      { ...good, total: "2" },
      { version: "v1" },
    ];
    for (const answer of bad) {
      expect(() => parseGraphSkeleton(answer)).toThrow(
        "The graph could not be read."
      );
    }
  });
});

describe("isWholeGraphCellKey", () => {
  it("is the active bundle's entity-graph cell, nothing else", () => {
    expect(
      isWholeGraphCellKey(
        "cell:synap-renderers:entity-graph",
        "synap-renderers"
      )
    ).toBe(true);
    for (const [key, slug] of [
      // Another package's cell with the same name (a marketplace install).
      ["cell:my-pack:entity-graph", "synap-renderers"],
      ["cell:synap-renderers:data-map", "synap-renderers"],
      ["generated:entity-graph", "synap-renderers"],
      ["cell:synap-renderers:entity-graph", null],
      ["cell::entity-graph", ""],
    ] as const) {
      expect(isWholeGraphCellKey(key, slug), key).toBe(false);
    }
  });
});
