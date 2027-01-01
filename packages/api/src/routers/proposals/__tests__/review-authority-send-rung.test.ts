/**
 * THE SEND RUNG: an asks-first automation's planned send (`automation.send`)
 * goes out with its owner's saved secrets, and its executor refuses anyone but
 * the automation's owner. Before the rung the pod-wide rung showed a pod admin
 * an Approve button; their click was refused and marked the request failed.
 *
 * The owner decides it (approve and reject), which rules out a rung that locks
 * them out too; a pod admin does not. The same pod-wide proposal of another
 * type still lets a pod admin decide, so the rung fires on sends only. An
 * agent is refused by the class floor above the rung, not tested here.
 */

import { describe, expect, it } from "vitest";
import {
  computeCanReviewApprovalFromFacts,
  proposalSendsAsOwner,
  reviewAuthorityRequirement,
  type ReviewAuthorityFacts,
} from "../review-authority.js";

const OWNER = "user-owner";
const ADMIN = "user-pod-admin";

const facts = (over: Partial<ReviewAuthorityFacts>): ReviewAuthorityFacts => ({
  policy: "owner_and_admins",
  memberRole: undefined,
  viewerIsAgent: false,
  viewerIsPodAdmin: false,
  agentCreatedByUserId: undefined,
  subjectSessionUnreadable: false,
  recordUnreadable: false,
  partNotShown: false,
  recordOwnerDecides: false,
  ...over,
});

const SEND = {
  targetType: "webhook",
  proposalType: "automation.send",
} as const;
const OTHER = { targetType: "webhook", proposalType: "update" } as const;

const decide = (
  kind: { targetType: string; proposalType: string },
  userId: string,
  f: ReviewAuthorityFacts,
  purpose: "approve" | "reject" = "approve"
) =>
  computeCanReviewApprovalFromFacts({
    proposal: {
      workspaceId: null,
      data: { sourceId: OWNER },
      agentUserId: OWNER,
      ...kind,
    },
    userId,
    purpose,
    facts: f,
  });

describe("the send rung: only the automation's owner decides its planned send", () => {
  it("names automation.send and nothing else", () => {
    expect(proposalSendsAsOwner(SEND)).toBe(true);
    expect(proposalSendsAsOwner(OTHER)).toBe(false);
    expect(proposalSendsAsOwner({ proposalType: null })).toBe(false);
  });

  it.each(["approve", "reject"] as const)("the owner may %s it", (purpose) => {
    const verdict = decide(SEND, OWNER, facts({}), purpose);
    expect(verdict).toEqual({ allowed: true, reason: "owner" });
  });

  it.each(["approve", "reject"] as const)(
    "a pod admin who is not the owner may not %s it",
    (purpose) => {
      const f = facts({ viewerIsPodAdmin: true });
      expect(decide(SEND, ADMIN, f, purpose).allowed).toBe(false);
      // The same pod-wide request of another type is still a pod admin's.
      expect(decide(OTHER, ADMIN, f, purpose).allowed).toBe(true);
    }
  );

  it("a refusal says the owner decides it", () => {
    expect(reviewAuthorityRequirement("owner_and_admins", SEND)).toBe("owner");
  });
});
