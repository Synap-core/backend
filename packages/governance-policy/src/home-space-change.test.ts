/**
 * An AI filing a record into a space is forced to review by the entity door,
 * with its own reason: it changes where the record shows, not its kind.
 * Words only: the verdict is the force's, and no rule reaches it.
 */
import { describe, expect, it } from "vitest";
import { PROPOSE_REASON, decideAgentPolicy } from "./index.js";
// Test-only SOURCE imports, as in `set-off-automation.test.ts`.
import { governanceReasonMark } from "../../types/src/proposals/governance-policy-sentences.js";
import { ruleCanReachReason } from "../../types/src/trust-ladder/index.js";

describe("HOME_SPACE_CHANGE", () => {
  it("still waits for a person, and says it changes where it shows", () => {
    expect(
      decideAgentPolicy({
        subjectType: "entity",
        action: "update",
        forcePropose: true,
        forcedForMemberReason: "HOME_SPACE_CHANGE",
      })
    ).toEqual({
      verdict: "propose",
      reason: PROPOSE_REASON.HOME_SPACE_CHANGE,
      reasonCode: "HOME_SPACE_CHANGE",
    });
    expect(governanceReasonMark("HOME_SPACE_CHANGE")?.label).toBe(
      "Changes where it shows"
    );
    expect(ruleCanReachReason("HOME_SPACE_CHANGE")).toBe(false);
  });
});
