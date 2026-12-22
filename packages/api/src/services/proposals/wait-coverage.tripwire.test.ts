/**
 * Tripwire: every proposal class (`PROPOSAL_CLASSES`) has a wait coverage
 * entry. The pure check is proven to fail for an undeclared class in
 * `@synap-core/types` (`waits/coverage.tripwire.test.ts`).
 */
import { describe, expect, it } from "vitest";
import { undeclaredOpenThings } from "@synap-core/types/waits";
import { PROPOSAL_CLASSES } from "./proposal-class.js";

describe("wait coverage of proposal classes", () => {
  it("every class is declared", () => {
    expect(
      undeclaredOpenThings({
        proposalClasses: PROPOSAL_CLASSES,
        subjectTypes: [],
      })
    ).toEqual([]);
  });
  it("a class nobody declared is caught", () => {
    expect(
      undeclaredOpenThings({
        proposalClasses: [...PROPOSAL_CLASSES, "fakeClass"],
        subjectTypes: [],
      })
    ).toEqual(["proposal.fakeClass"]);
  });
});
