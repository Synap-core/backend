/**
 * THE ONE CAUSE RECORD (reactions plan R1): an automation's hop, carried on
 * the wire under its older names (`AutomationChainCause`), reads as the same
 * `TransitionCause` a reaction's move carries.
 */
import { describe, expect, it } from "vitest";

import {
  causeOfAutomationChain,
  isReactionCause,
  type AutomationChainCause,
  type TransitionCause,
} from "./index.js";

describe("causeOfAutomationChain", () => {
  it("names every link of a hop in the record's words", () => {
    const hop: AutomationChainCause = {
      automationRunId: "run-2",
      automationId: "auto-b",
      chainDepth: 2,
      rootRunId: "run-1",
      chainAutomationIds: ["auto-a", "auto-b"],
    };
    expect(causeOfAutomationChain(hop)).toEqual({
      by: "automation",
      automationId: "auto-b",
      transitionId: "run-2",
      chainId: "run-1",
      depth: 2,
      seenAutomationIds: ["auto-a", "auto-b"],
    } satisfies TransitionCause);
  });

  it("a hop with no root run is its own chain's root; one with no list has seen none", () => {
    expect(
      causeOfAutomationChain({
        automationRunId: "run-1",
        automationId: "auto-a",
        chainDepth: 1,
      })
    ).toEqual({
      by: "automation",
      automationId: "auto-a",
      transitionId: "run-1",
      chainId: "run-1",
      depth: 1,
      seenAutomationIds: [],
    });
  });
});

describe("isReactionCause", () => {
  it("a reaction's cause, stored with or without `by`, is a reaction's; an automation's hop is not", () => {
    const base = { transitionId: "t-1", chainId: "t-1", depth: 1 };
    expect(isReactionCause({ ...base, reactionId: "r" })).toBe(true);
    expect(isReactionCause({ ...base, by: "reaction", reactionId: "r" })).toBe(
      true
    );
    expect(
      isReactionCause(
        causeOfAutomationChain({
          automationRunId: "run-1",
          automationId: "auto-a",
          chainDepth: 1,
        })
      )
    ).toBe(false);
    // A Wait that fired (Waits plan W1) names its row, and is no reaction's.
    expect(isReactionCause({ ...base, by: "wait", waitId: "w-1" })).toBe(false);
  });
});
