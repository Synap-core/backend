/**
 * THE CELL RUNG (founder, 7 Dec 2026): a proposal that makes a cell version
 * live (`cell/define`, legacy `widget/register`) is decided by an OWNER or
 * ADMIN of its space, a POD ADMIN for a pod-wide one — whatever the space's
 * approval policy, and whoever proposed it.
 *
 * The discriminating rows are the ones the ladder admitted BEFORE the rung:
 * an editor under `any_editor`, the proposer under `owner_and_admins`, the
 * human who owns the proposing agent, the proposer of a pod-wide proposal.
 * Each is run on a cell proposal (refused) and on the same proposal about
 * something else (still admitted), so the rung is shown to fire on cells and
 * only on cells.
 *
 * NOT covered here: the fact resolvers (`review-authority` resolves role and
 * pod admin the same way for every proposal; `list-viewer-can-review-one-ladder`
 * pins the two resolvers together).
 */

import { describe, expect, it } from "vitest";
import {
  computeCanReviewApprovalFromFacts,
  proposalMakesCellLive,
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

const CELL = { targetType: "cell", proposalType: "define" } as const;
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

describe("the cell rung: only an owner or admin decides a cell version going live", () => {
  const cases: Array<{
    name: string;
    proposal: {
      workspaceId: string | null;
      data: unknown;
      agentUserId?: string | null;
    };
    f: ReviewAuthorityFacts;
    own: boolean;
  }> = [
    {
      name: "an editor under any_editor",
      proposal: { workspaceId: "ws-1", data: {} },
      f: facts({ policy: "any_editor", memberRole: "editor" }),
      own: false,
    },
    {
      name: "the editor who proposed it, under owner_and_admins",
      proposal: { workspaceId: "ws-1", data: { sourceId: VIEWER } },
      f: facts({ memberRole: "editor" }),
      own: true,
    },
    {
      name: "the editor who owns the proposing agent",
      proposal: {
        workspaceId: "ws-1",
        data: { sourceId: "someone" },
        agentUserId: AGENT,
      },
      f: facts({ memberRole: "editor", agentCreatedByUserId: VIEWER }),
      own: true,
    },
    {
      name: "the proposer of a pod-wide proposal who is no pod admin",
      proposal: { workspaceId: null, data: { sourceId: VIEWER } },
      f: facts({}),
      own: true,
    },
  ];

  it.each(cases)(
    "$name: admitted for another kind, refused for a cell; their own, they may refuse",
    ({ proposal, f, own }) => {
      expect(decide(ENTITY, proposal, f)).toBe(true);
      expect(decide(CELL, proposal, f)).toBe(false);
      expect(decide(CELL, proposal, f, "reject")).toBe(own);
      // The legacy payload the same executor applies.
      expect(
        decide({ targetType: "widget", proposalType: "register" }, proposal, f)
      ).toBe(false);
      // A cell proposal whose type is not given is judged by the rung too.
      expect(
        decide({ targetType: "cell", proposalType: null }, proposal, f)
      ).toBe(false);
    }
  );

  it.each(["owner", "admin"])(
    "a space %s decides it, under every policy",
    (role) => {
      for (const policy of [
        "owner_and_admins",
        "any_editor",
        "admins_only",
      ] as const) {
        expect(
          decide(
            CELL,
            { workspaceId: "ws-1", data: {} },
            facts({ policy, memberRole: role })
          )
        ).toBe(true);
      }
    }
  );

  it("a pod admin decides a pod-wide one; an agent never approves", () => {
    expect(
      decide(
        CELL,
        { workspaceId: null, data: {} },
        facts({ viewerIsPodAdmin: true })
      )
    ).toBe(true);
    // A pod admin decides a space one too, whatever their seat there (G1).
    expect(
      decide(
        CELL,
        { workspaceId: "ws-1", data: {} },
        facts({ memberRole: "viewer", viewerIsPodAdmin: true })
      )
    ).toBe(true);
    expect(
      decide(
        CELL,
        { workspaceId: "ws-1", data: {} },
        facts({
          memberRole: "owner",
          viewerIsAgent: true,
          viewerIsPodAdmin: true,
        })
      )
    ).toBe(false);
    expect(
      decide(
        CELL,
        { workspaceId: "ws-1", data: {} },
        facts({ memberRole: "owner", viewerIsAgent: true })
      )
    ).toBe(false);
  });

  it("other cell proposals are not on the rung (install, retire, a placement's config)", () => {
    for (const proposalType of ["install", "retire", "update"]) {
      expect(proposalMakesCellLive({ targetType: "cell", proposalType })).toBe(
        false
      );
    }
    expect(proposalMakesCellLive(CELL)).toBe(true);
  });

  it("the list names admin as the authority a cell proposal requires", () => {
    expect(reviewAuthorityRequirement("any_editor", CELL)).toBe("admin");
    expect(reviewAuthorityRequirement("any_editor", ENTITY)).toBe("editor");
  });
});
