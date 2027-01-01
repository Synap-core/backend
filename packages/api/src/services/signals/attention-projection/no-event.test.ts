import { describe, expect, it } from "vitest";
import { movesWithNoEvent } from "./no-event.js";

const row = (kind: string, attentionKey = "k") => ({ kind, attentionKey });

describe("movesWithNoEvent", () => {
  it("an ask, a review or a new request always has an event to miss", () => {
    for (const kind of ["owed-slot", "session-review", "proposal-cluster"])
      for (const how of ["missing", "extra"] as const)
        expect(movesWithNoEvent(row(kind), how)).toBe(false);
  });

  it("a new notification has one; reading it or waking it has none", () => {
    const notice = row("notification");
    expect(movesWithNoEvent(notice, "missing")).toBe(false);
    expect(movesWithNoEvent(notice, "extra")).toBe(true);
    expect(movesWithNoEvent(notice, "missing", { settledBefore: true })).toBe(
      true
    );
  });

  it("an access request by its part", () => {
    const part = (id: string) => row("access-request", `access:${id}|me`);
    // A wider key is decided by a fact, and asked for by none.
    expect(movesWithNoEvent(part("widen:1"), "extra")).toBe(false);
    expect(movesWithNoEvent(part("widen:1"), "missing")).toBe(true);
    // What an approval landed appears with it, and is turned on unheard.
    expect(movesWithNoEvent(part("landed:automation:1"), "missing")).toBe(
      false
    );
    expect(movesWithNoEvent(part("landed:automation:1"), "extra")).toBe(true);
    expect(movesWithNoEvent(part("connection:1"), "extra")).toBe(true);
  });

  it("a fold that time moves, and one it does not", () => {
    const ask = row("owed-slot");
    const moved = (a: string, b: string) =>
      movesWithNoEvent(ask, "moved", { folds: [a, b] });
    expect(moved("needs_you", "stopped")).toBe(true);
    expect(moved("working", "needs_you")).toBe(true);
    expect(moved("needs_you", "from_system")).toBe(false);
  });

  it("a request that only grew old, whose id names its fold", () => {
    const old = row("proposal-cluster", "cluster:x@review-later|me");
    expect(
      movesWithNoEvent(old, "missing", { opposite: new Set(["cluster:x|me"]) })
    ).toBe(true);
    expect(
      movesWithNoEvent(old, "missing", { opposite: new Set(["cluster:y|me"]) })
    ).toBe(false);
  });
});
