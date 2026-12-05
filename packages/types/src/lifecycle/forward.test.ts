/**
 * Forward moves (founder, 4 Dec 2026, request 4520800f): an approval applies
 * from where the thing stands when it moved FORWARD since; every other move
 * meanwhile stays refused, each with its reason. The finding lifecycle the
 * founder hit, plus a pause declared mid-path and an odd declaration that
 * lists a done option before an active one.
 */
import { describe, it, expect } from "vitest";
import {
  decideForwardMove,
  mergeMovePath,
  movePathOf,
  planPathApproval,
  type LifecycleDeclaration,
} from "./index.js";

const FINDING: LifecycleDeclaration = {
  propertySlug: "status",
  options: [
    { key: "open", category: "open" },
    { key: "fixing", category: "active" },
    { key: "on_hold", category: "paused" },
    { key: "fixed", category: "done" },
    { key: "verified", category: "done" },
    { key: "wont_fix", category: "lost", humanOnly: true },
  ],
};

/** Declared out of category order: "forward" by index alone would reopen. */
const ODD: LifecycleDeclaration = {
  propertySlug: "status",
  options: [
    { key: "new", category: "open" },
    { key: "shipped", category: "done" },
    { key: "polishing", category: "active" },
  ],
};

const decide = (filedFrom: string | null, current: string | null, to: string) =>
  decideForwardMove(FINDING, { filedFrom, current, to });

describe("decideForwardMove", () => {
  it("nothing moved: as filed", () => {
    expect(decide("fixing", "fixing", "verified")).toEqual({
      kind: "as_filed",
    });
  });

  it("moved forward and the target is still ahead: applies from now", () => {
    expect(decide("fixing", "fixed", "verified")).toEqual({
      kind: "forward",
      from: "fixed",
    });
    expect(decide("open", "fixing", "verified")).toEqual({
      kind: "forward",
      from: "fixing",
    });
  });

  it("moved back: refused", () => {
    expect(decide("fixed", "fixing", "verified")).toEqual({
      kind: "refused",
      reason: "moved_back",
    });
  });

  it("moved to another branch (lost, paused, undeclared, none): refused", () => {
    for (const current of ["wont_fix", "on_hold", "gone", null]) {
      expect(decide("fixing", current, "verified")).toEqual({
        kind: "refused",
        reason: "other_branch",
      });
    }
    // Filed from no status at all: nothing to call forward from.
    expect(decide(null, "fixing", "verified")).toEqual({
      kind: "refused",
      reason: "other_branch",
    });
  });

  it("already at or past the target: refused", () => {
    expect(decide("open", "fixed", "fixed")).toEqual({
      kind: "refused",
      reason: "at_or_past_target",
    });
    expect(decide("open", "verified", "fixed")).toEqual({
      kind: "refused",
      reason: "at_or_past_target",
    });
  });

  it("a target off the path, or a step the categories do not allow: refused", () => {
    expect(decide("open", "fixing", "wont_fix")).toEqual({
      kind: "refused",
      reason: "not_declared",
    });
    // shipped (done) → polishing (active) comes later in the list but is a
    // reopen: never forward.
    expect(
      decideForwardMove(ODD, {
        filedFrom: "new",
        current: "shipped",
        to: "polishing",
      })
    ).toEqual({ kind: "refused", reason: "not_declared" });
  });
});

describe("planPathApproval", () => {
  const path = ["fixed", "verified"];

  it("as filed: every step, from the filed status", () => {
    expect(
      planPathApproval(FINDING, {
        filedFrom: "fixing",
        current: "fixing",
        path,
      })
    ).toEqual({ ok: true, from: "fixing", steps: ["fixed", "verified"] });
  });

  it("Stop at: only the steps up to it", () => {
    expect(
      planPathApproval(FINDING, {
        filedFrom: "fixing",
        current: "fixing",
        path,
        stopAt: "fixed",
      })
    ).toEqual({ ok: true, from: "fixing", steps: ["fixed"] });
  });

  it("moved forward: the steps still ahead, from now", () => {
    expect(
      planPathApproval(FINDING, { filedFrom: "fixing", current: "fixed", path })
    ).toEqual({ ok: true, from: "fixed", steps: ["verified"] });
  });

  it("a stop already reached, or a stop not on the path: refused", () => {
    expect(
      planPathApproval(FINDING, {
        filedFrom: "fixing",
        current: "fixed",
        path,
        stopAt: "fixed",
      })
    ).toEqual({ ok: false, reason: "at_or_past_target" });
    expect(
      planPathApproval(FINDING, {
        filedFrom: "fixing",
        current: "fixing",
        path,
        stopAt: "open",
      })
    ).toEqual({ ok: false, reason: "not_declared" });
  });
});

describe("mergeMovePath", () => {
  it("chains a later target after the pending one, filed from the same status", () => {
    expect(
      mergeMovePath(
        FINDING,
        { filedFrom: "fixing", path: ["fixed"] },
        { filedFrom: "fixing", to: "verified" }
      )
    ).toEqual(["fixed", "verified"]);
  });

  it("never chains back, off the path, or across two beliefs", () => {
    expect(
      mergeMovePath(
        FINDING,
        { filedFrom: "fixing", path: ["verified"] },
        { filedFrom: "fixing", to: "fixed" }
      )
    ).toBeNull();
    expect(
      mergeMovePath(
        FINDING,
        { filedFrom: "fixing", path: ["fixed"] },
        { filedFrom: "fixing", to: "wont_fix" }
      )
    ).toBeNull();
    expect(
      mergeMovePath(
        FINDING,
        { filedFrom: "open", path: ["fixing"] },
        { filedFrom: "fixing", to: "fixed" }
      )
    ).toBeNull();
  });
});

describe("movePathOf", () => {
  it("reads a well-formed path ending at `to`, else the one move", () => {
    expect(movePathOf({ to: "verified", path: ["fixed", "verified"] })).toEqual(
      ["fixed", "verified"]
    );
    expect(movePathOf({ to: "verified", path: ["fixed"] })).toEqual([
      "verified",
    ]);
    expect(movePathOf({ to: "verified", path: [1, "verified"] })).toEqual([
      "verified",
    ]);
    expect(movePathOf({ to: "verified" })).toEqual(["verified"]);
  });
});
