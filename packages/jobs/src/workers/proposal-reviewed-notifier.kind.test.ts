import { describe, it, expect, vi } from "vitest";
import { databaseMock } from "@synap/database/testing";

// The worker module reads the database at call time only; the pure helpers
// under test never touch it.
vi.mock("@synap/database", (importOriginal) =>
  databaseMock(importOriginal, { db: {} })
);

import {
  proposalReviewedLine,
  reviewedProposalKind,
} from "./proposal-reviewed-notifier.js";

describe("the room line names the proposal's own kind, never its target type", () => {
  it("a deploy, a plan and a hand-off read as themselves", () => {
    expect(
      reviewedProposalKind({
        proposalType: "dev.deploy_approval",
        targetType: "focus_session",
      })
    ).toBe("Deploy");
    expect(
      reviewedProposalKind({
        proposalType: "dev.plan_approval",
        targetType: "focus_session",
      })
    ).toBe("Plan");
    expect(
      reviewedProposalKind({
        proposalType: "assign_agent",
        targetType: "focus_session",
      })
    ).toBe("Hand-off");
    expect(proposalReviewedLine("Deploy", "approved")).toBe(
      "Deploy approved. You may continue your work."
    );
  });

  it("never prints the raw target type", () => {
    for (const proposalType of [
      "create",
      "update",
      "run",
      "capability.install",
    ]) {
      const kind = reviewedProposalKind({
        proposalType,
        targetType: "focus_session",
      });
      expect(kind).not.toMatch(/focus_session/);
      expect(kind.length).toBeGreaterThan(0);
    }
    expect(reviewedProposalKind({ proposalType: null, targetType: null })).toBe(
      "Change"
    );
  });

  it("a status with an underscore reads in words", () => {
    expect(proposalReviewedLine("Hand-off", "auto_approved")).toBe(
      "Hand-off auto approved. You may continue your work."
    );
  });
});
