/**
 * THE POD RUNG: a change for the whole pod is a pod admin's to approve, in no
 * space or naming one, whoever made it; one's own, one may refuse.
 * Each row may approve another proposal and not these kinds, so the rung fires
 * on them and only there. What the doors and the executors do with it:
 * `pod-wide-change.pglite.test.ts`.
 */
import { describe, expect, it } from "vitest";
import { POD_WIDE_KINDS } from "../../../services/proposals/pod-wide-change.js";
import {
  computeCanReviewApprovalFromFacts,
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
interface Asked {
  workspaceId: string | null;
  data: unknown;
  agentUserId?: string | null;
}
const decide = (kind: string, proposal: Asked, f: ReviewAuthorityFacts) => {
  const [targetType, proposalType] = kind.split("/") as [string, string];
  return (["approve", "reject"] as const).map(
    (purpose) =>
      computeCanReviewApprovalFromFacts({
        proposal: { ...proposal, targetType, proposalType },
        userId: VIEWER,
        purpose,
        facts: f,
      }).allowed
  );
};

/** Who, on what, with which facts, and whether the request is their own. */
const ADMITTED: Array<[string, Asked, ReviewAuthorityFacts, boolean]> = [
  [
    "the member who asked, in no space",
    { workspaceId: null, data: { sourceId: VIEWER } },
    facts({}),
    true,
  ],
  [
    "the person of the agent that asked",
    { workspaceId: null, data: {}, agentUserId: AGENT },
    facts({ agentCreatedByUserId: VIEWER }),
    true,
  ],
  [
    "the owner of the space it names",
    { workspaceId: "ws-1", data: { sourceId: "someone" } },
    facts({ memberRole: "owner" }),
    false,
  ],
  [
    "an editor there, where any may approve",
    { workspaceId: "ws-1", data: {} },
    facts({ policy: "any_editor", memberRole: "editor" }),
    false,
  ],
];

describe.each([...POD_WIDE_KINDS, "command/execute"])("%s", (kind) => {
  it.each(ADMITTED)("is not approved by %s", (_who, proposal, f, own) => {
    expect(decide("entity/update", proposal, f)).toEqual([true, true]);
    expect(decide(kind, proposal, f)).toEqual([false, own]);
  });

  it("is not approved by its maker in a space they own", () => {
    const proposal = { workspaceId: "ws-1", data: { sourceId: VIEWER } };
    expect(decide(kind, proposal, facts({ memberRole: "owner" }))).toEqual([
      false,
      true,
    ]);
  });

  it.each([null, "ws-1"])("is a pod admin's (space: %s)", (workspaceId) => {
    const proposal = { workspaceId, data: { sourceId: "someone" } };
    expect(decide(kind, proposal, facts({ viewerIsPodAdmin: true }))).toEqual([
      true,
      true,
    ]);
  });

  it("says it asks for an admin", () => {
    const [targetType, proposalType] = kind.split("/") as [string, string];
    expect(
      reviewAuthorityRequirement("any_editor", { targetType, proposalType })
    ).toBe("admin");
  });
});
