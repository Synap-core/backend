/**
 * The `palette.search` frame op (contract 51). Each row rules out a wrong outcome:
 *  - the frame carries the words, the kinds and view types (as lists) and a
 *    limit, never the lens (rules out "a frame picks its space");
 *  - the project lens reads it once, the filter refuses it (rules out "a
 *    project filter answers the whole space");
 *  - the answer is lean: rows are trimmed to their fields (rules out "the
 *    indexed body reaches the frame");
 *  - an answer with no rows or no sources was not a search and throws (rules
 *    out "a failed read is 'nothing matched'").
 */
import { describe, expect, it } from "vitest";
import {
  CELL_BRIDGE_PROJECT_FILTER_OPS,
  CELL_BRIDGE_PROJECT_MERGED_OPS,
  CELL_BRIDGE_READ_OPS,
  comparePaletteRows,
  PALETTE_NAME_MATCH_FLOOR,
  isCellBridgePodLensOp,
  paletteSearchAnswer,
  pickBridgeParams,
} from "./index.js";

describe("palette.search params", () => {
  it("carries words, kinds, view types and a limit; never the lens", () => {
    expect(
      pickBridgeParams("palette.search", {
        query: "road",
        kinds: ["finding", "task"],
        viewTypes: ["kanban"],
        limit: 12,
        workspaceId: "not-yours",
        projectId: "nor-this",
      })
    ).toEqual({
      query: "road",
      kinds: "finding,task",
      viewTypes: "kanban",
      limit: 12,
    });
    expect(CELL_BRIDGE_READ_OPS["palette.search"]).not.toContain("workspaceId");
  });

  it("is read once on a project, refused under a project filter, stampable pod-wide", () => {
    expect(CELL_BRIDGE_PROJECT_MERGED_OPS.has("palette.search")).toBe(true);
    expect(CELL_BRIDGE_PROJECT_FILTER_OPS["palette.search"]).toBe("refused");
    expect(isCellBridgePodLensOp("palette.search")).toBe(true);
  });
});

describe("paletteSearchAnswer", () => {
  it("keeps a kind's count, 0 included, and leaves an unread one absent", () => {
    const a = paletteSearchAnswer({
      rows: [],
      kinds: [
        { slug: "task", name: "Tasks", score: 1, count: 12 },
        { slug: "person", name: "People", score: 1, count: 0 },
        { slug: "finding", name: "Findings", score: 1 },
        { slug: "note", name: "Notes", score: 1, count: "3" },
      ],
      sources: [{ source: "counts", state: "failed", error: "down" }],
    });
    expect(a.kinds.map((k) => k.count)).toEqual([12, 0, undefined, undefined]);
    expect(a.kinds[2]).not.toHaveProperty("count");
    expect(a.sources).toEqual([
      { source: "counts", state: "failed", error: "down" },
    ]);
  });

  const good = {
    kinds: [{ slug: "finding", name: "Findings", score: 1, extra: "x" }],
    rows: [
      {
        id: "a",
        kind: "entity",
        title: "Road map",
        profileSlug: "task",
        score: 0.876,
        from: "index",
        document: { body: "SECRET" },
      },
    ],
    top: null,
    nothingMatched: false,
    sources: [
      { source: "index", state: "ok" },
      { source: "find", state: "failed", error: "boom" },
      { source: "nope", state: "ok" },
    ],
    understood: { kinds: ["finding"], viewTypes: [], rest: "road" },
  };

  it("answers lean: fields trimmed, scores on 0..1 in hundredths, unknown sources dropped", () => {
    const a = paletteSearchAnswer(good);
    expect(a.rows[0]).toEqual({
      id: "a",
      kind: "entity",
      title: "Road map",
      profileSlug: "task",
      viewType: null,
      workspaceId: null,
      snippet: null,
      score: 0.88,
      from: "index",
    });
    expect(a.kinds[0]).toEqual({ slug: "finding", name: "Findings", score: 1 });
    expect(a.sources).toEqual([
      { source: "index", state: "ok" },
      { source: "find", state: "failed", error: "boom" },
    ]);
    expect(JSON.stringify(a)).not.toContain("SECRET");
  });

  it("keeps what the grammar applied, and leaves it absent from an older pod", () => {
    const a = paletteSearchAnswer({
      ...good,
      understood: {
        kinds: ["task"],
        viewTypes: [],
        rest: "acme",
        filters: { status: ["open"], tags: [] },
        excludeFilters: { status: ["done"], tags: ["old", 7] },
        phrases: ["road map"],
        exclude: ["draft"],
      },
    });
    expect(a.understood).toEqual({
      kinds: ["task"],
      viewTypes: [],
      rest: "acme",
      filters: { status: ["open"], tags: [] },
      excludeFilters: { status: ["done"], tags: ["old"] },
      phrases: ["road map"],
      exclude: ["draft"],
    });
    // A pod before the grammar read none of them: absent, never an empty list.
    const old = paletteSearchAnswer(good).understood;
    expect(old).toEqual({ kinds: ["finding"], viewTypes: [], rest: "road" });
    expect(old).not.toHaveProperty("filters");
    expect(old).not.toHaveProperty("exclude");
  });

  it("an answer without rows or sources was not a search: it throws", () => {
    expect(() => paletteSearchAnswer({})).toThrow();
    expect(() =>
      paletteSearchAnswer({ ...good, sources: undefined })
    ).toThrow();
    expect(() => paletteSearchAnswer({ ...good, rows: "x" })).toThrow();
  });
});

describe("comparePaletteRows: name matches first, kind order breaks ties", () => {
  const sort = (rows: Array<{ kind: string; score: number }>) =>
    [...rows].sort(comparePaletteRows).map((r) => `${r.kind}:${r.score}`);

  it("a name match of a smaller kind beats a description-only bigger one", () => {
    expect(PALETTE_NAME_MATCH_FLOOR).toBe(0.7);
    expect(
      sort([
        { kind: "project", score: 0.61 },
        { kind: "space", score: 1 },
      ])
    ).toEqual(["space:1", "project:0.61"]);
  });

  it("two name matches: the bigger kind first, then the score", () => {
    expect(
      sort([
        { kind: "entity", score: 1 },
        { kind: "space", score: 0.8 },
        { kind: "project", score: 0.75 },
        { kind: "entity", score: 0.9 },
      ])
    ).toEqual(["project:0.75", "space:0.8", "entity:1", "entity:0.9"]);
  });
});
