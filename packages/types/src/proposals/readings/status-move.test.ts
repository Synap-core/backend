/**
 * A lifecycle move read as the move (founder, 29 Nov 2026: "To: merged ·
 * Property: changeStatus · Expected from: ready … doesn't mean anything").
 * The input is the pod's `statusMove` as `proposals.get` returns it.
 */
import { describe, expect, it } from "vitest";
import { LIFECYCLE_CATEGORY_TONE } from "../../lifecycle/index.js";
import { statusMoveView } from "./status-move.js";

const MERGE = {
  property: "changeStatus",
  from: { key: "ready", label: "Ready", category: "active" },
  to: { key: "merged", label: "Merged", category: "done" },
  subjectKind: "dev_flow_lab_change",
  subjectName: "lab/dev-flow-lab#7 Lane K dry-run change",
};

describe("statusMoveView", () => {
  it("reads from and to as the kind's options, toned by category", () => {
    const v = statusMoveView(MERGE)!;
    expect(v.from).toEqual({
      key: "ready",
      label: "Ready",
      category: "active",
      tone: LIFECYCLE_CATEGORY_TONE.active,
    });
    expect(v.to.label).toBe("Merged");
    expect(v.to.tone).toBe(LIFECYCLE_CATEGORY_TONE.done);
  });

  it("a move into done or lost is final; anything else is not", () => {
    expect(statusMoveView(MERGE)!.final).toBe(true);
    expect(
      statusMoveView({
        ...MERGE,
        to: { key: "lost", label: "Lost", category: "lost" },
      })!.final
    ).toBe(true);
    expect(
      statusMoveView({
        ...MERGE,
        to: { key: "review", label: "In review", category: "active" },
      })!.final
    ).toBe(false);
  });

  it("an option the lifecycle does not know stays muted and is never final", () => {
    const v = statusMoveView({
      ...MERGE,
      to: { key: "zombie", label: "Zombie" },
    })!;
    expect(v.to.category).toBeNull();
    expect(v.to.tone).toBe("textMuted");
    expect(v.final).toBe(false);
  });

  it("no from (an initial status, an older row) draws only the destination", () => {
    expect(statusMoveView({ ...MERGE, from: null })!.from).toBeNull();
    expect(statusMoveView({ to: MERGE.to })!.from).toBeNull();
  });

  it("no move: null, never a guessed one", () => {
    expect(statusMoveView(undefined)).toBeNull();
    expect(statusMoveView({ from: MERGE.from })).toBeNull();
    expect(statusMoveView({ to: { label: "x" } })).toBeNull();
  });
});

/*
 * Forward moves (founder, 4 Dec 2026, request 4520800f): the card's words for
 * a request whose thing moved since, and the two verbs of a path.
 */
describe("statusMoveView — moved since, and a path", () => {
  const FIXING = { key: "fixing", label: "Fixing", category: "active" };
  const FIXED = { key: "fixed", label: "Fixed", category: "done" };
  const VERIFIED = { key: "verified", label: "Verified", category: "done" };
  const LOST = { key: "wont_fix", label: "Won’t fix", category: "lost" };

  it("moved forward: says where it is and what approving now does", () => {
    const v = statusMoveView({
      from: FIXING,
      to: VERIFIED,
      movedSince: { now: FIXED, applies: true, remaining: ["verified"] },
    })!;
    expect(v.movedSince).toMatchObject({ applies: true, refusal: null });
    expect(v.movedSince!.line).toBe(
      "Moved since to Fixed · approving moves it Fixed → Verified"
    );
    expect(v.pathChoice).toBeNull();
  });

  it("a real conflict: says why it can’t, and what to do", () => {
    const back = statusMoveView({
      from: FIXED,
      to: VERIFIED,
      movedSince: { now: FIXING, applies: false, refusal: "moved_back" },
    })!;
    expect(back.movedSince!.line).toBe(
      "Moved back since to Fixing · approving can’t move it to Verified any more. Reject it, or ask for it again."
    );
    const lost = statusMoveView({
      from: FIXING,
      to: VERIFIED,
      movedSince: { now: LOST, applies: false, refusal: "other_branch" },
    })!;
    expect(lost.movedSince!.line).toContain("off these steps");
    const past = statusMoveView({
      from: FIXING,
      to: FIXED,
      movedSince: {
        now: VERIFIED,
        applies: false,
        refusal: "at_or_past_target",
      },
    })!;
    expect(past.movedSince!.line).toBe(
      "Moved since to Verified, already at or past Fixed · nothing is left to approve. Reject it."
    );
  });

  it("a path: the step on the way, Approve to the end or Stop at it", () => {
    const v = statusMoveView({
      from: FIXING,
      to: VERIFIED,
      path: [FIXED, VERIFIED],
    })!;
    expect(v.via.map((s) => s.key)).toEqual(["fixed"]);
    expect(v.pathChoice).toEqual({
      approve: { key: "verified", label: "Approve to Verified" },
      stops: [{ key: "fixed", label: "Stop at Fixed" }],
    });
  });

  it("a path moved past its stop: no Stop at, a plain approve from now", () => {
    const v = statusMoveView({
      from: FIXING,
      to: VERIFIED,
      path: [FIXED, VERIFIED],
      movedSince: { now: FIXED, applies: true, remaining: ["verified"] },
    })!;
    expect(v.via.map((s) => s.key)).toEqual(["fixed"]);
    expect(v.pathChoice).toBeNull();
  });

  it("one step, nothing moved: no via, no line, no path verbs", () => {
    const v = statusMoveView(MERGE)!;
    expect(v.via).toEqual([]);
    expect(v.movedSince).toBeNull();
    expect(v.pathChoice).toBeNull();
  });
});
