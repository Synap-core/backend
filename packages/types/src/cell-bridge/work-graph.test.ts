/**
 * `work.graph` (frame contract 21): the fold of the pod's work graph to what
 * a map of goals and sessions draws.
 *
 * Rows, each ruling out a wrong outcome:
 *  - the op table: one param (`trackId`), read once on a project, refused
 *    under a project filter (rules out "the frame names its own lens");
 *  - a goal keeps where it sits (`parentGoalId`) and the main goal is marked
 *    (rules out "a sub-goal has no parent to be drawn under");
 *  - a session is an allowlist: its name, status, goal and parent, never its
 *    outputs, metadata or next move (rules out "a row field leaks");
 *  - a parent that is not in the answer reads null (rules out "an id of a
 *    session the answer does not hold");
 *  - an edge of a kind a map does not draw, or with an end the answer does
 *    not hold (a thing, a hidden goal), is dropped;
 *  - `live`: true or false by the working rule, null when not read (rules
 *    out "not read reads as not working");
 *  - a part the graph could not read stays `unavailable` with its reason
 *    (rules out "a failed read is an empty graph");
 *  - a graph that is not a graph throws.
 */
import { describe, expect, it } from "vitest";
import {
  CELL_BRIDGE_PROJECT_FILTER_OPS,
  CELL_BRIDGE_PROJECT_MERGED_OPS,
  CELL_BRIDGE_PROJECT_SPACE_OPS,
  CELL_BRIDGE_READ_OPS,
  CELL_BRIDGE_SPACE_READ_OPS,
} from "./read-ops.js";
import {
  WORK_GRAPH_FRAME_TITLE_MAX,
  workGraphFrameAnswer,
} from "./work-graph.js";

const NOW = Date.parse("2026-12-09T12:00:00.000Z");
const ok = { status: "ok" };

function graph(over: Record<string, unknown> = {}) {
  return {
    nodes: [
      {
        id: "s-root",
        title: "Ship the map",
        goal: "g",
        status: "active",
        trackId: "g-sub",
        parentSessionId: null,
        inWindow: true,
        live: { turnInFlight: true, since: null, lastAt: null },
        expectedOutputs: [{ key: "secret-output" }],
        metadata: { secret: "meta" },
        nextMove: { kind: "act", label: "secret move" },
        userId: "u-1",
      },
      {
        id: "s-child",
        title: null,
        goal: "Draw the goals map\nwith a second line",
        status: "paused",
        trackId: null,
        parentSessionId: "s-root",
        inWindow: true,
        live: {
          turnInFlight: false,
          since: null,
          lastAt: "2026-12-01T00:00:00.000Z",
        },
      },
      {
        id: "s-far",
        title: "Far end",
        goal: "g",
        status: "closed",
        trackId: null,
        // Its parent is not in this answer.
        parentSessionId: "s-not-held",
        inWindow: false,
        live: null,
      },
    ],
    edges: [
      { kind: "spawned_from", from: "s-child", to: "s-root" },
      { kind: "blocked_by", from: "s-root", to: "s-far" },
      { kind: "serves", from: "s-root", to: "g-sub", toKind: "track" },
      {
        kind: "serves",
        from: "g-sub",
        fromKind: "track",
        to: "g-main",
        toKind: "track",
        criterionKey: "secret-criterion",
      },
      {
        kind: "blocked_by",
        from: "g-sub",
        fromKind: "track",
        to: "g-main",
        toKind: "track",
      },
      // Not drawn by a map: other kinds, a thing, an end not held.
      { kind: "orchestrated_by", from: "s-child", to: "s-root" },
      { kind: "waits_on_output", from: "s-child", to: "s-root", entityId: "e" },
      { kind: "blocked_by", from: "s-root", to: "e-1", toKind: "entity" },
      { kind: "serves", from: "s-root", to: "g-hidden", toKind: "track" },
      { kind: "blocked_by", from: "s-root", to: "s-not-held" },
    ],
    goals: [
      {
        id: "g-main",
        name: "Fund Synap",
        status: "active",
        projectId: "p-1",
        parentGoalId: null,
        playbookId: "pb-secret",
        stages: [{ key: "secret-stage" }],
      },
      {
        id: "g-sub",
        name: "Close the seed",
        status: "paused",
        projectId: "p-1",
        parentGoalId: "g-main",
      },
    ],
    pullRequests: [{ id: "secret-pr" }],
    decisions: [{ id: "secret-decision" }],
    sections: {
      blockedBy: ok,
      farEnds: ok,
      goals: ok,
      crossKind: ok,
      serves: ok,
      pullRequests: ok,
    },
    window: {
      since: "2026-12-06T12:00:00.000Z",
      hours: 72,
      allSettled: false,
      ceiling: 300,
      truncated: true,
      omitted: 4,
      omittedByGrant: 1,
    },
    ...over,
  };
}

describe("work.graph in the op table", () => {
  it("takes one goal's id, reads a project once, and is refused under a project filter", () => {
    expect(CELL_BRIDGE_READ_OPS["work.graph"]).toEqual(["trackId"]);
    expect(CELL_BRIDGE_SPACE_READ_OPS.has("work.graph")).toBe(false);
    expect(CELL_BRIDGE_PROJECT_SPACE_OPS.has("work.graph")).toBe(false);
    expect(CELL_BRIDGE_PROJECT_MERGED_OPS.has("work.graph")).toBe(true);
    expect(CELL_BRIDGE_PROJECT_FILTER_OPS["work.graph"]).toBe("refused");
  });
});

describe("workGraphFrameAnswer", () => {
  it("keeps each goal with the goal it sits under, and marks the main goal", () => {
    const a = workGraphFrameAnswer(graph(), { mainGoalId: "g-main", now: NOW });
    expect(a.goals).toEqual([
      {
        id: "g-main",
        name: "Fund Synap",
        status: "active",
        projectId: "p-1",
        parentGoalId: null,
        isMain: true,
      },
      {
        id: "g-sub",
        name: "Close the seed",
        status: "paused",
        projectId: "p-1",
        parentGoalId: "g-main",
      },
    ]);
  });

  it("keeps a session's name, status, goal and parent, and nothing else of its row", () => {
    const a = workGraphFrameAnswer(graph(), { now: NOW });
    expect(a.sessions).toEqual([
      {
        id: "s-root",
        title: "Ship the map",
        status: "active",
        goalId: "g-sub",
        parentSessionId: null,
        inWindow: true,
        live: true,
      },
      {
        id: "s-child",
        // No title: the goal's first line.
        title: "Draw the goals map",
        status: "paused",
        goalId: null,
        parentSessionId: "s-root",
        inWindow: true,
        // Last activity eight days before `now`: not working.
        live: false,
      },
      {
        id: "s-far",
        title: "Far end",
        status: "closed",
        goalId: null,
        // A parent the answer does not hold is never named.
        parentSessionId: null,
        inWindow: false,
        // Not read: null, never false.
        live: null,
      },
    ]);
    expect(JSON.stringify(a)).not.toContain("secret");
    expect(JSON.stringify(a)).not.toContain("s-not-held");
  });

  it("cuts a long name", () => {
    const a = workGraphFrameAnswer(
      graph({
        nodes: [{ id: "s", title: "x".repeat(500), status: "active" }],
        edges: [],
      })
    );
    expect(a.sessions[0]!.title.length).toBe(WORK_GRAPH_FRAME_TITLE_MAX);
  });

  it("keeps only the edges a map draws, between two ends it holds", () => {
    const a = workGraphFrameAnswer(graph(), { now: NOW });
    expect(a.edges).toEqual([
      { kind: "spawned_from", from: "s-child", to: "s-root" },
      { kind: "blocked_by", from: "s-root", to: "s-far" },
      { kind: "serves", from: "s-root", to: "g-sub", toKind: "track" },
      {
        kind: "serves",
        from: "g-sub",
        fromKind: "track",
        to: "g-main",
        toKind: "track",
      },
      {
        kind: "blocked_by",
        from: "g-sub",
        fromKind: "track",
        to: "g-main",
        toKind: "track",
      },
    ]);
  });

  it("says a part that could not be read, with its reason, and what the window left out", () => {
    const a = workGraphFrameAnswer(
      graph({
        goals: [],
        sections: {
          blockedBy: ok,
          farEnds: ok,
          goals: {
            status: "unavailable",
            reason: "The goals could not be read.",
          },
          crossKind: ok,
          // A section the graph did not send was not read.
        },
      }),
      { goalsOmitted: 7, now: NOW }
    );
    expect(a.goals).toEqual([]);
    expect(a.sections).toEqual({
      blockedBy: ok,
      farEnds: ok,
      goals: { status: "unavailable", reason: "The goals could not be read." },
      crossKind: ok,
      serves: {
        status: "unavailable",
        reason: "This part could not be read.",
      },
    });
    expect(a.window).toEqual({
      since: "2026-12-06T12:00:00.000Z",
      hours: 72,
      allSettled: false,
      ceiling: 300,
      truncated: true,
      omitted: 4,
      omittedByGrant: 1,
      goalsOmitted: 7,
    });
  });

  it("throws on an answer that is not a work graph: never an empty graph", () => {
    expect(() => workGraphFrameAnswer(null)).toThrow(/could not be read/);
    expect(() => workGraphFrameAnswer(graph({ nodes: undefined }))).toThrow(
      /sessions could not be read/
    );
    expect(() => workGraphFrameAnswer(graph({ goals: "none" }))).toThrow(
      /goals could not be read/
    );
    expect(() => workGraphFrameAnswer(graph({ edges: null }))).toThrow(
      /links could not be read/
    );
    expect(() => workGraphFrameAnswer(graph({ window: undefined }))).toThrow(
      /window could not be read/
    );
  });
});
