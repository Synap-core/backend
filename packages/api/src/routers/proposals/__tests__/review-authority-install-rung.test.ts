/**
 * THE INSTALL RUNG (decision 8ec6b558): a pod member's marketplace install is
 * a request (`personInstallsDirectly`, marketplace-install.ts), so the
 * `capability.install` proposal it becomes is decided by a POD ADMIN when it
 * is pod-wide and by an OWNER or ADMIN of its space when it names one —
 * whoever proposed it.
 *
 * The discriminating rows are the ones the ladder admitted BEFORE the rung:
 * the member who asked (owner rung, pod-wide), the human who owns the asking
 * agent (agent-owner rung), an editor under `any_editor`. Each is run on an
 * install (refused) and on the same proposal about something else (still
 * admitted), so the rung fires on installs and only on installs.
 *
 * NOT covered here: the fact resolvers (they resolve role and pod admin the
 * same way for every proposal; `list-viewer-can-review-one-ladder` pins the
 * two resolvers together).
 */

import { describe, expect, it } from "vitest";
import {
  computeCanReviewApprovalFromFacts,
  proposalInstallsPackage,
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
  ...over,
});

const INSTALL = {
  targetType: "capability",
  proposalType: "capability.install",
} as const;
const ENTITY = { targetType: "entity", proposalType: "update" } as const;

const decide = (
  kind: { targetType: string; proposalType: string | null },
  proposal: {
    workspaceId: string | null;
    data: unknown;
    agentUserId?: string | null;
  },
  f: ReviewAuthorityFacts,
  purpose: "approve" | "reject" = "approve"
) =>
  computeCanReviewApprovalFromFacts({
    proposal: { ...proposal, ...kind },
    userId: VIEWER,
    purpose,
    facts: f,
  }).allowed;

describe("the install rung: a member's install request never approves itself", () => {
  const admitted: Array<{
    name: string;
    proposal: {
      workspaceId: string | null;
      data: unknown;
      agentUserId?: string | null;
    };
    f: ReviewAuthorityFacts;
  }> = [
    {
      name: "the member who asked, pod-wide",
      proposal: { workspaceId: null, data: { sourceId: VIEWER } },
      f: facts({}),
    },
    {
      name: "the human who owns the asking agent, pod-wide",
      proposal: { workspaceId: null, data: {}, agentUserId: AGENT },
      f: facts({ agentCreatedByUserId: VIEWER }),
    },
    {
      name: "an editor under any_editor, in a space",
      proposal: { workspaceId: "ws-1", data: {} },
      f: facts({ policy: "any_editor", memberRole: "editor" }),
    },
    {
      name: "the editor who asked, in a space",
      proposal: { workspaceId: "ws-1", data: { sourceId: VIEWER } },
      f: facts({ memberRole: "editor" }),
    },
  ];

  it.each(admitted)(
    "$name: admitted on another proposal, refused on an install",
    ({ proposal, f }) => {
      expect(decide(ENTITY, proposal, f)).toBe(true);
      expect(decide(INSTALL, proposal, f)).toBe(false);
      expect(decide(INSTALL, proposal, f, "reject")).toBe(false);
    }
  );

  it("a pod admin decides a pod-wide install, whoever asked", () => {
    const proposal = { workspaceId: null, data: { sourceId: "someone" } };
    expect(decide(INSTALL, proposal, facts({ viewerIsPodAdmin: true }))).toBe(
      true
    );
    expect(decide(INSTALL, proposal, facts({}))).toBe(false);
  });

  it.each(["owner", "admin"])(
    "a space %s decides an install into their space",
    (role) => {
      const proposal = { workspaceId: "ws-1", data: { sourceId: "someone" } };
      expect(decide(INSTALL, proposal, facts({ memberRole: role }))).toBe(true);
    }
  );

  it("an agent never approves an install, even as a space owner", () => {
    const proposal = { workspaceId: "ws-1", data: {} };
    expect(
      decide(
        INSTALL,
        proposal,
        facts({ memberRole: "owner", viewerIsAgent: true })
      )
    ).toBe(false);
  });

  it("names its proposals, and says it requires an admin", () => {
    expect(proposalInstallsPackage(INSTALL)).toBe(true);
    expect(proposalInstallsPackage(ENTITY)).toBe(false);
    expect(reviewAuthorityRequirement("any_editor", INSTALL)).toBe("admin");
    expect(reviewAuthorityRequirement("any_editor", ENTITY)).toBe("editor");
  });
});
