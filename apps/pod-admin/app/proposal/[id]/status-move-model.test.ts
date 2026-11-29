/**
 * A lifecycle move read as the move (founder, 29 Nov 2026: "To: merged ·
 * Property: changeStatus · Expected from: ready … doesn't mean anything").
 * The input is the pod's `statusMove` as `proposals.get` returns it.
 */
import { describe, expect, it } from "vitest";
import { LIFECYCLE_CATEGORY_TONE } from "@synap-core/types/lifecycle";
import { statusMoveView } from "./status-move-model";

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
