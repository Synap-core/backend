/**
 * THE PURGE RUNG: an AI's request to delete a record for good
 * (`requestEntityPurge`, an `entity` proposal of type `purge`) is decided by a
 * POD ADMIN only, because its executor (`entity/purge`) refuses anyone else.
 * Before the rung the owner rungs handed the Approve button to the member who
 * asked (or who owns the asking AI), and their approval then failed.
 *
 * Each admitted-before row is run on a purge (refused for the member) and on
 * the same proposal about another update (still admitted), so the rung fires
 * on purges only. A pod admin decides a purge, whoever asked, in a space or
 * pod-wide.
 */

import { describe, expect, it } from "vitest";
import {
  computeCanReviewApprovalFromFacts,
  proposalPurgesRecord,
  reviewAuthorityRequirement,
  type ReviewAuthorityFacts,
} from "../review-authority.js";

const VIEWER = "user-viewer";
const AGENT = "agent-1";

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

const PURGE = { targetType: "entity", proposalType: "purge" } as const;
const UPDATE = { targetType: "entity", proposalType: "update" } as const;

type P = {
  workspaceId: string | null;
  data: unknown;
  agentUserId?: string | null;
};
const decide = (
  kind: { targetType: string; proposalType: string },
  proposal: P,
  f: ReviewAuthorityFacts,
  purpose: "approve" | "reject" = "approve"
) =>
  computeCanReviewApprovalFromFacts({
    proposal: { ...proposal, ...kind },
    userId: VIEWER,
    purpose,
    facts: f,
  }).allowed;

describe("the purge rung: a member's delete-for-good request is an admin's to decide", () => {
  const admittedBefore: Array<{
    name: string;
    proposal: P;
    f: ReviewAuthorityFacts;
  }> = [
    {
      name: "the member who asked their AI, in a space",
      proposal: {
        workspaceId: "ws-1",
        data: { sourceId: VIEWER },
        agentUserId: AGENT,
      },
      f: facts({ memberRole: "editor" }),
    },
    {
      name: "the human who owns the asking agent, pod-wide",
      proposal: { workspaceId: null, data: {}, agentUserId: AGENT },
      f: facts({ agentCreatedByUserId: VIEWER }),
    },
    {
      name: "an editor under any_editor",
      proposal: { workspaceId: "ws-1", data: {} },
      f: facts({ policy: "any_editor", memberRole: "editor" }),
    },
    {
      name: "a space admin who is not a pod admin",
      proposal: { workspaceId: "ws-1", data: {} },
      f: facts({ memberRole: "admin" }),
    },
  ];

  it.each(admittedBefore)(
    "$name: admitted on another update, refused on a purge (approve and reject)",
    ({ proposal, f }) => {
      expect(decide(UPDATE, proposal, f)).toBe(true);
      expect(decide(PURGE, proposal, f)).toBe(false);
      expect(decide(PURGE, proposal, f, "reject")).toBe(false);
    }
  );

  it("a pod admin decides a purge, in a space or pod-wide, whoever asked", () => {
    const admin = facts({ viewerIsPodAdmin: true });
    for (const workspaceId of ["ws-1", null]) {
      const proposal = { workspaceId, data: { sourceId: "someone" } };
      expect(decide(PURGE, proposal, admin)).toBe(true);
      expect(decide(PURGE, proposal, admin, "reject")).toBe(true);
    }
  });

  it("one's own record: its person refuses the request, a pod admin among them approves it", () => {
    const proposal = { workspaceId: null, data: {} };
    const own = facts({ personalOwner: VIEWER });
    expect(decide(UPDATE, proposal, own)).toBe(true);
    expect(decide(PURGE, proposal, own)).toBe(false);
    expect(decide(PURGE, proposal, own, "reject")).toBe(true);
    const admin = facts({ personalOwner: VIEWER, viewerIsPodAdmin: true });
    expect(decide(PURGE, proposal, admin)).toBe(true);
  });

  it("recognises a purge and nothing else; the requirement it names is admin", () => {
    expect(proposalPurgesRecord(PURGE)).toBe(true);
    expect(proposalPurgesRecord(UPDATE)).toBe(false);
    expect(
      proposalPurgesRecord({ targetType: "document", proposalType: "purge" })
    ).toBe(false);
    expect(reviewAuthorityRequirement("any_editor", PURGE)).toBe("admin");
    expect(reviewAuthorityRequirement("any_editor", UPDATE)).toBe("editor");
  });
});
