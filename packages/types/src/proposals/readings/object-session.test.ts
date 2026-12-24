/**
 * A pending session update drawn ON the session: its step, what counts as
 * done and what it owes, matched by KEY (decision D1), unchanged rows folded
 * in place. Moved from pod admin (`session-layer-model.ts`, which had no unit
 * test of its own) on 4 Dec 2026.
 */
import { describe, expect, it } from "vitest";
import {
  foldUnchangedRows,
  isUnchanged,
  sessionLayer,
  sessionUpdateChanges,
  updatedSessionId,
  type SessionLike,
} from "./object-session.js";
import type { SessionUpdateView } from "./session-update.js";

const view = (over: Partial<SessionUpdateView> = {}): SessionUpdateView => ({
  stage: null,
  stageKey: null,
  completes: [],
  completeKeys: [],
  withdraws: [],
  withdrawKeys: [],
  outputs: [],
  criteria: [],
  criteriaUnchanged: 0,
  goal: null,
  progress: null,
  roster: null,
  ...over,
});

const SESSION: SessionLike = {
  currentStage: "build",
  stages: [
    { key: "build", name: "Build it" },
    { key: "review", name: "Review it" },
  ],
  criteria: [
    { key: "tests", statement: "Tests pass" },
    { key: "docs", statement: "Docs updated", required: false },
    { key: "perf", statement: "Fast enough" },
  ],
  evaluations: [{ criterionKey: "tests", verdict: "pass" }],
  expectedOutputs: [
    { key: "pr", label: "Pull request" },
    { key: "brief", label: "Brief", status: "done" },
  ],
};

describe("sessionLayer: the update on the session's own shape", () => {
  it("names the step it moves from by the session's own name, and only when it moves", () => {
    expect(
      sessionLayer(view({ stage: "Review", stageKey: "review" }), SESSION).step
    ).toEqual({ from: "Build it", to: "Review" });
    expect(
      sessionLayer(view({ stage: "Build", stageKey: "build" }), SESSION).step
    ).toBeNull();
  });

  it("marks criteria in place by key; added ones follow; a rewrite keeps what it was", () => {
    const layer = sessionLayer(
      view({
        criteria: [
          {
            key: "docs",
            statement: "Docs and changelog",
            was: "Docs updated",
            change: "changed",
          },
          { key: "perf", statement: "Fast enough", change: "removed" },
          { key: "a11y", statement: "Keyboard works", change: "added" },
        ],
      }),
      SESSION
    );
    expect(layer.criteria.map((c) => [c.key, c.mark, c.verdict])).toEqual([
      ["tests", "same", "pass"],
      ["docs", "change", null],
      ["perf", "remove", null],
      ["a11y", "add", null],
    ]);
    expect(layer.criteria[1]).toMatchObject({
      statement: "Docs and changelog",
      was: "Docs updated",
      required: false,
    });
    expect(layer.changes).toBe(3);
  });

  it("marks outputs by key: renamed, added, completed, withdrawn, and one the session does not list", () => {
    const layer = sessionLayer(
      view({
        outputs: [
          {
            key: "pr",
            label: "Backend PR",
            kind: "pull_request",
            href: "https://x.test/1",
            change: "changed",
          },
          {
            key: "notes",
            label: "Notes",
            kind: null,
            href: null,
            change: "added",
          },
        ],
        completes: ["Brief"],
        completeKeys: ["brief"],
        withdraws: [],
        withdrawKeys: ["ghost"],
      }),
      SESSION
    );
    expect(
      layer.outputs.map((o) => [o.key, o.label, o.mark, o.act, o.done])
    ).toEqual([
      ["pr", "Backend PR", "change", null, false],
      ["brief", "Brief", "same", "complete", true],
      ["notes", "Notes", "add", null, false],
      ["ghost", "Ghost", "same", "withdraw", false],
    ]);
    expect(layer.outputs[0]).toMatchObject({
      was: "Pull request",
      href: "https://x.test/1",
    });
    expect(layer.outputs.filter(isUnchanged)).toHaveLength(0);
    expect(layer.changes).toBe(4);
  });

  it("counts the goal and the progress it sets", () => {
    const layer = sessionLayer(
      view({ goal: "Ship v2", progress: 40 }),
      SESSION
    );
    expect(layer).toMatchObject({ goal: "Ship v2", progress: 40, changes: 2 });
    expect(sessionUpdateChanges(view({ goal: "Ship v2", progress: 40 }))).toBe(
      2
    );
  });

  it("a hand-off is one change on the session: the agent it is handed to, or taken off", () => {
    const roster = {
      change: "removed" as const,
      agentId: "a1",
      agentName: "Codex",
    };
    const layer = sessionLayer(view({ roster }), SESSION);
    expect(layer).toMatchObject({ roster, changes: 1 });
    expect(sessionUpdateChanges(view({ roster }))).toBe(1);
  });
});

describe("updatedSessionId: the session the update rewrites", () => {
  const ID = "11111111-1111-4111-8111-111111111111";
  const TARGET = "22222222-2222-4222-8222-222222222222";
  it("the payload's id, else the row's target; never a non-session or a non-id", () => {
    expect(
      updatedSessionId({
        targetType: "focus_session",
        targetId: TARGET,
        payload: { id: ID },
      })
    ).toBe(ID);
    expect(
      updatedSessionId({
        targetType: "focus_session",
        targetId: TARGET,
        payload: { id: "x" },
      })
    ).toBe(TARGET);
    expect(
      updatedSessionId({
        targetType: "entity",
        targetId: TARGET,
        payload: { id: ID },
      })
    ).toBeNull();
    expect(
      updatedSessionId({
        targetType: "focus_session",
        targetId: "x",
        payload: null,
      })
    ).toBeNull();
  });
});

describe("foldUnchangedRows: unchanged runs fold in place, never dropped", () => {
  it("folds every run of unchanged rows, a lone one too", () => {
    const rows = ["a", "=", "=", "b", "=", "c"];
    expect(foldUnchangedRows(rows, (r) => r === "=")).toEqual([
      { kind: "row", row: "a" },
      { kind: "fold", rows: ["=", "="] },
      { kind: "row", row: "b" },
      { kind: "fold", rows: ["="] },
      { kind: "row", row: "c" },
    ]);
  });
});
