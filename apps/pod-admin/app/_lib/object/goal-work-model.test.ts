import { describe, expect, it } from "vitest";
import {
  GOAL_WORK_GROUP_CAP,
  NO_WAIT,
  goalWork,
  type GoalWorkInput,
} from "./goal-work-model";

const row = (
  id: string,
  over: Partial<GoalWorkInput> & { wait?: string } = {}
): GoalWorkInput => {
  const { wait, ...rest } = over;
  return {
    id,
    status: "active",
    title: `Session ${id}`,
    unitFacts: { owedFromYou: 0, pendingDecisions: 0 },
    holder: wait
      ? { status: "ok", holder: { waitKind: wait } }
      : { status: "ok", holder: { waitKind: null } },
    ...rest,
  };
};

describe("goalWork", () => {
  it("puts a session that needs the person under Needs you only", () => {
    const w = goalWork(
      [
        row("a", { unitFacts: { owedFromYou: 2, pendingDecisions: 0 } }),
        row("b", { wait: "ci" }),
      ],
      "no wait"
    );
    expect(w.needsYou.map((r) => r.id)).toEqual(["a"]);
    // It waits on the person, and says so: never the session's "Active".
    expect(w.needsYou[0]!.status).toEqual({
      kind: "stale",
      label: "Waiting on you",
    });
    expect(w.moving.flatMap((g) => g.rows.map((r) => r.id))).toEqual(["b"]);
  });

  it("a pending decision and a finished-awaiting-review session need the person too", () => {
    const w = goalWork(
      [
        row("d", { unitFacts: { owedFromYou: 0, pendingDecisions: 1 } }),
        row("r", {
          unitFacts: {
            owedFromYou: 0,
            pendingDecisions: 0,
            awaitingReview: true,
          },
        }),
      ],
      "no wait"
    );
    expect(w.needsYou.map((r) => r.id).sort()).toEqual(["d", "r"]);
    expect(w.moving).toEqual([]);
  });

  it("leaves a closed session out of both", () => {
    const w = goalWork([row("x", { status: "done" })], "no wait");
    expect(w.needsYou).toEqual([]);
    expect(w.moving).toEqual([]);
    expect(w.open).toBe(0);
  });

  it("groups Moving by wait kind in the vocabulary's order, no named wait last", () => {
    const w = goalWork(
      [row("n1"), row("m", { wait: "merge_queue" }), row("c", { wait: "ci" })],
      "no wait"
    );
    expect(w.moving.map((g) => g.key)).toEqual(["ci", "merge_queue", NO_WAIT]);
    expect(w.moving[2].label).toBe("no wait");
  });

  it("a holder that could not be read is no named wait, never a dropped session", () => {
    const w = goalWork(
      [row("u", { holder: { status: "unavailable" } })],
      "no wait"
    );
    expect(w.moving.map((g) => g.key)).toEqual([NO_WAIT]);
    expect(w.moving[0].rows).toHaveLength(1);
  });

  it("a row with no facts read is Moving, not claimed to need you", () => {
    const w = goalWork([row("f", { unitFacts: null })], "no wait");
    expect(w.needsYou).toEqual([]);
    expect(w.moving[0].rows).toHaveLength(1);
  });

  it("keeps every row of a group (the page caps what it draws)", () => {
    const rows = Array.from({ length: GOAL_WORK_GROUP_CAP + 3 }, (_, i) =>
      row(`s${i}`, { wait: "ci" })
    );
    const w = goalWork(rows, "no wait");
    expect(w.moving[0].rows).toHaveLength(GOAL_WORK_GROUP_CAP + 3);
  });

  it("names why each ask needs the person, in read order, for the page's one verb", () => {
    const w = goalWork(
      [
        row("a", { unitFacts: { owedFromYou: 0, pendingDecisions: 2 } }),
        row("b", { unitFacts: { owedFromYou: 1, pendingDecisions: 0 } }),
        row("c", { wait: "ci" }),
      ],
      "no wait"
    );
    expect(w.asks).toEqual([
      { sessionId: "a", reason: "decision" },
      { sessionId: "b", reason: "owed" },
    ]);
  });

  it("lists Moving as ONE flat run in read order, each row with its wait", () => {
    const w = goalWork(
      [
        row("a", { wait: "ci" }),
        row("b", { wait: "answer" }),
        row("c"),
        row("d", { status: "done" }),
      ],
      "no wait"
    );
    expect(w.movingRows.map((r) => [r.id, r.wait])).toEqual([
      ["a", "ci"],
      ["b", "answer"],
      ["c", NO_WAIT],
    ]);
  });
});
