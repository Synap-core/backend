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
  recordUnreadable: false,
  partNotShown: false,
  recordOwnerDecides: false,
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
    own: boolean;
  }> = [
    {
      name: "the member who asked, pod-wide",
      proposal: { workspaceId: null, data: { sourceId: VIEWER } },
      f: facts({}),
      own: true,
    },
    {
      name: "the human who owns the asking agent, pod-wide",
      proposal: { workspaceId: null, data: {}, agentUserId: AGENT },
      f: facts({ agentCreatedByUserId: VIEWER }),
      own: true,
    },
    {
      name: "an editor under any_editor, in a space",
      proposal: { workspaceId: "ws-1", data: {} },
      f: facts({ policy: "any_editor", memberRole: "editor" }),
      own: false,
    },
    {
      name: "the editor who asked, in a space",
      proposal: { workspaceId: "ws-1", data: { sourceId: VIEWER } },
      f: facts({ memberRole: "editor" }),
      own: true,
    },
  ];

  it.each(admitted)(
    "$name: admitted on another proposal, refused on an install; their own, they may refuse",
    ({ proposal, f, own }) => {
      expect(decide(ENTITY, proposal, f)).toBe(true);
      expect(decide(INSTALL, proposal, f)).toBe(false);
      expect(decide(INSTALL, proposal, f, "reject")).toBe(own);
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
    "a space %s decides an install that stays in their space",
    (role) => {
      for (const data of [
        { sourceId: "someone", kind: "automation" },
        { sourceId: "someone", kind: "view" },
        { sourceId: "someone", kind: "cell" },
        { sourceId: "someone", kind: "capability", installReach: "space" },
        { sourceId: "someone", kind: "skill", installReach: "space" },
      ]) {
        const proposal = { workspaceId: "ws-1", data };
        expect(
          decide(INSTALL, proposal, facts({ memberRole: role })),
          data.kind
        ).toBe(true);
      }
    }
  );

  it("an agent never approves an install, even as a space owner", () => {
    const proposal = { workspaceId: "ws-1", data: { kind: "automation" } };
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

/**
 * EFFECTIVE SCOPE (finding 15f4851e): the rung decides on where the install
 * LANDS, never on the space the proposal names. Any member may create a
 * space and own it; a pod-wide install filed in it is still a pod admin's.
 */
describe("the install rung decides on the install's effective scope", () => {
  const OWNER = facts({ memberRole: "owner" });
  const POD_ADMIN = facts({ viewerIsPodAdmin: true });

  it.each([
    { kind: "renderer-bundle" },
    { kind: "agent" },
    { kind: "template" },
    { kind: "capability" },
    { kind: "capability", installReach: "pod" },
    { kind: "skill" },
    { kind: "skill", installReach: "pod" },
    { kind: "something-new", installReach: "space" },
    {},
  ])(
    "a pod-wide install ($kind, reach $installReach) filed in a space: its owner is refused, a pod admin decides",
    (data) => {
      const proposal = {
        workspaceId: "ws-1",
        data: { sourceId: VIEWER, ...data },
      };
      expect(decide(INSTALL, proposal, OWNER)).toBe(false);
      // They asked for it: their own no.
      expect(decide(INSTALL, proposal, OWNER, "reject")).toBe(true);
      expect(decide(INSTALL, proposal, POD_ADMIN)).toBe(true);
    }
  );

  it("the owner of the asking agent never approves its pod-wide install, even in their space", () => {
    const proposal = {
      workspaceId: "ws-1",
      data: { kind: "agent" },
      agentUserId: AGENT,
    };
    expect(
      decide(
        INSTALL,
        proposal,
        facts({ memberRole: "owner", agentCreatedByUserId: VIEWER })
      )
    ).toBe(false);
  });

  it("a proposal about a marketplace target with no type gets the install rung (the stricter verdict)", () => {
    const untyped = {
      targetType: "capability",
      proposalType: null,
      targetId: "market:agent:x",
    };
    expect(proposalInstallsPackage(untyped)).toBe(true);
    // The author, pod-wide: the owner rung would admit them.
    expect(
      computeCanReviewApprovalFromFacts({
        proposal: {
          ...untyped,
          workspaceId: null,
          data: { sourceId: VIEWER, kind: "agent" },
        },
        userId: VIEWER,
        purpose: "approve",
        facts: facts({}),
      }).allowed
    ).toBe(false);
    // A capability that is not a marketplace target stays with the ladder.
    expect(
      proposalInstallsPackage({
        targetType: "capability",
        proposalType: null,
        targetId: "cap-1",
      })
    ).toBe(false);
  });

  it("an installation request that adds a catalog capability is a pod admin's", () => {
    const request = { targetType: "installation", proposalType: "request" };
    const withCatalog = {
      workspaceId: null,
      data: { data: { catalog: { slug: "x", name: "X" } } },
      agentUserId: AGENT,
    };
    const owner = facts({ agentCreatedByUserId: VIEWER });
    expect(
      proposalInstallsPackage({ ...request, data: withCatalog.data })
    ).toBe(true);
    expect(decide(request, withCatalog, owner)).toBe(false);
    expect(
      decide(request, withCatalog, facts({ viewerIsPodAdmin: true }))
    ).toBe(true);
    // Without a catalog addition the person still approves their agent's ask.
    const plain = { ...withCatalog, data: { data: { capabilityKey: "x" } } };
    expect(decide(request, plain, owner)).toBe(true);
  });
});
