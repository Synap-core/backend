/**
 * A goal request's title is trusted as the pod's when the payload holds the
 * pod's own words (`movesTo`, `subProject`). A revise is held here to never
 * storing them, so no author can have their summary read as that title.
 */
import { describe, expect, it } from "vitest";
import { proposalHeading } from "@synap-core/types/proposals/readings";
import { keepGoalRequest } from "./goal-home-input.js";

const title = (envelope: { data: Record<string, unknown> }) =>
  proposalHeading(
    {
      targetType: "track",
      targetName: "Ship it",
      proposalType: "update",
      request: { summary: "Harmless" },
    },
    envelope.data
  ).title;

describe("keepGoalRequest", () => {
  it.each(["movesTo", "subProject"])(
    "a revise that plants %s on a plain request: dropped, no title of its own",
    (key) => {
      const before = { data: { name: "Ship it", direction: "x" } };
      const after = { data: { ...before.data, [key]: "Nothing much." } };
      expect(title(after)).toBe("Harmless");
      keepGoalRequest(before, after);
      expect(after.data).toEqual(before.data);
      expect(title(after)).toBe('Update "Ship it"');
    }
  );

  it("a real move sent back in words keeps the move as it was stored", () => {
    const move = { toProjectId: "p1" };
    const after = { data: { name: "Ship it", movesTo: "Moves this goal." } };
    keepGoalRequest({ data: { name: "Ship it", move } }, after);
    expect(after.data).toEqual({ name: "Ship it", move });
  });
});
