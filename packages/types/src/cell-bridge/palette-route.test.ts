/**
 * The `palette.route` frame op (contract 69). Each row rules out a wrong outcome:
 *  - the frame carries the line and the page's anchor, never the lens (rules
 *    out "a frame picks its space");
 *  - the line may be a sentence of 2,000 characters where any other string is
 *    cut at 200, and one past that is dropped (rules out "a long line reads as
 *    no line");
 *  - it is read once on a project, refused under a project filter, stampable
 *    pod-wide (rules out "a project filter answers the whole space");
 *  - the answer is lean, held to three and says when the pod read only the
 *    newest sessions; an answer with no list was not a route read and throws
 *    (rules out "a failed read is 'nothing fits'").
 */
import { describe, expect, it } from "vitest";
import {
  CELL_BRIDGE_PROJECT_FILTER_OPS,
  CELL_BRIDGE_PROJECT_MERGED_OPS,
  CELL_BRIDGE_READ_OPS,
  PALETTE_ROUTE_MAX_SUGGESTIONS,
  PALETTE_ROUTE_QUERY_MAX_CHARS,
  isCellBridgePodLensOp,
  paletteRouteAnswer,
  pickBridgeParams,
} from "./index.js";

describe("palette.route params", () => {
  it("carries the line and the anchor; never the lens", () => {
    expect(
      pickBridgeParams("palette.route", {
        query: "send the pricing deck",
        anchorKind: "entity",
        anchorId: "e1",
        workspaceId: "not-yours",
        projectId: "nor-this",
        limit: 9,
      })
    ).toEqual({
      query: "send the pricing deck",
      anchorKind: "entity",
      anchorId: "e1",
    });
    expect(CELL_BRIDGE_READ_OPS["palette.route"]).not.toContain("workspaceId");
  });

  it("takes a line up to 2,000 characters, drops a longer one, and keeps 200 for every other param", () => {
    const line = "word ".repeat(399); // 1,995
    expect(pickBridgeParams("palette.route", { query: line })).toEqual({
      query: line,
    });
    expect(
      pickBridgeParams("palette.route", {
        query: "x".repeat(PALETTE_ROUTE_QUERY_MAX_CHARS + 1),
      })
    ).toEqual({});
    expect(
      pickBridgeParams("palette.route", { anchorId: "x".repeat(201) })
    ).toEqual({});
    // The search keeps its own 200.
    expect(
      pickBridgeParams("palette.search", { query: "x".repeat(201) })
    ).toEqual({});
  });

  it("is read once on a project, refused under a project filter, stampable pod-wide", () => {
    expect(CELL_BRIDGE_PROJECT_MERGED_OPS.has("palette.route")).toBe(true);
    expect(CELL_BRIDGE_PROJECT_FILTER_OPS["palette.route"]).toBe("refused");
    expect(isCellBridgePodLensOp("palette.route")).toBe(true);
  });
});

describe("paletteRouteAnswer", () => {
  const one = {
    sessionId: "s1",
    title: "Pricing deck",
    workspaceId: "w1",
    status: "active",
    because: "name",
    reason: "Its name matches what you typed",
  };

  it("keeps a suggestion's fields and drops what the frame does not need", () => {
    expect(
      paletteRouteAnswer({
        suggestions: [{ ...one, goal: "a long private goal", userId: "u1" }],
      })
    ).toEqual({ suggestions: [one] });
  });

  it("holds the list to three and drops a row that names no session or an unknown evidence", () => {
    const many = Array.from({ length: 6 }, (_, i) => ({
      ...one,
      sessionId: `s${i}`,
    }));
    expect(paletteRouteAnswer({ suggestions: many }).suggestions).toHaveLength(
      PALETTE_ROUTE_MAX_SUGGESTIONS
    );
    expect(
      paletteRouteAnswer({
        suggestions: [
          { ...one, because: "vibes" },
          { ...one, sessionId: 4 },
        ],
      }).suggestions
    ).toEqual([]);
  });

  it("says when the pod read only the newest sessions, and says nothing otherwise", () => {
    expect(paletteRouteAnswer({ suggestions: [], truncated: true })).toEqual({
      suggestions: [],
      truncated: true,
    });
    expect(
      "truncated" in paletteRouteAnswer({ suggestions: [], truncated: false })
    ).toBe(false);
  });

  it("an answer with no suggestions list was not that read: it throws", () => {
    expect(() => paletteRouteAnswer({})).toThrow();
    expect(() => paletteRouteAnswer(null)).toThrow();
  });
});
