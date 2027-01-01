/**
 * PARITY: the one rule (`who-may-approve.ts`) answers exactly what each of
 * the three former answers did. Each former body is frozen below, verbatim
 * in logic, as it stood on main before the rule (8021b98a18), and walked
 * against the new door over every input it reads. One `describe` per former
 * path, with one rule on top (founder): a request in a space is decided by
 * people who write there, so having asked for it counts with a seat that may.
 */

import { describe, expect, it } from "vitest";
import {
  canReviewProposal,
  computeCanReviewApprovalFromFacts,
  type ReviewAuthorityFacts,
} from "../../routers/proposals/review-authority.js";
import { assertCanApproveStructureGuideline } from "../guidelines/guideline-versions.js";
import {
  approvalPolicyOf,
  approverSeatRoles,
  mayApprove,
  type ProposalApprovalPolicy,
} from "./who-may-approve.js";

const POLICIES: ProposalApprovalPolicy[] = [
  "admins_only",
  "any_editor",
  "owner_and_admins",
];
const ROLES = [undefined, "viewer", "member", "editor", "admin", "owner"];

describe("former path 1: canReviewProposal (the ladder's role rung)", () => {
  // Frozen: routers/proposals/review-authority.ts canReviewProposal.
  const before = (a: {
    policy: ProposalApprovalPolicy;
    memberRole: string | undefined;
    isOwner: boolean;
  }) => {
    const isAdmin = a.memberRole === "admin" || a.memberRole === "owner";
    const isEditor = a.memberRole === "editor" || isAdmin;
    return a.policy === "admins_only"
      ? isAdmin
      : a.policy === "any_editor"
        ? isEditor
        : (a.isOwner &&
            ["owner", "admin", "editor"].includes(a.memberRole ?? "")) ||
          isAdmin;
  };

  it("answers as before for every policy, seat and ownership", () => {
    let walked = 0;
    for (const policy of POLICIES)
      for (const memberRole of ROLES)
        for (const isOwner of [false, true]) {
          const args = { policy, memberRole, isOwner };
          expect(canReviewProposal(args), JSON.stringify(args)).toBe(
            before(args)
          );
          walked++;
        }
    expect(walked).toBe(36);
  });

  // Frozen: the cell, install (space scope), purge, pod-wide and space
  // admissions of computeCanReviewApprovalFromFacts, which now ask the rule.
  const facts = (
    over: Partial<ReviewAuthorityFacts>
  ): ReviewAuthorityFacts => ({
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
  const KINDS = [
    { name: "cell", targetType: "cell", proposalType: "define" },
    { name: "purge", targetType: "entity", proposalType: "purge" },
    { name: "ordinary", targetType: "entity", proposalType: "update" },
  ] as const;
  const beforeLadder = (
    kind: (typeof KINDS)[number]["name"],
    inSpace: boolean,
    f: ReviewAuthorityFacts,
    isOwner: boolean
  ): { allowed: boolean; reason: string } => {
    const admin = { allowed: true, reason: "admin" };
    const no = { allowed: false, reason: "not-authorized" };
    if (kind === "cell") {
      if (!inSpace) return f.viewerIsPodAdmin ? admin : no;
      return f.memberRole === "owner" ||
        f.memberRole === "admin" ||
        f.viewerIsPodAdmin
        ? admin
        : no;
    }
    if (kind === "purge") return f.viewerIsPodAdmin ? admin : no;
    if (!inSpace) {
      if (isOwner) return { allowed: true, reason: "owner" };
      return f.viewerIsPodAdmin ? admin : no;
    }
    const allowed = before({
      policy: f.policy,
      memberRole: f.memberRole,
      isOwner,
    });
    if (!allowed && f.viewerIsPodAdmin) return admin;
    if (!allowed) return no;
    if (isOwner) return { allowed: true, reason: "owner" };
    return {
      allowed: true,
      reason:
        f.memberRole === "admin" || f.memberRole === "owner"
          ? "admin"
          : "editor",
    };
  };

  it("the ladder's admissions answer as before (cell, purge, pod-wide, space)", () => {
    let walked = 0;
    for (const kind of KINDS)
      for (const inSpace of [false, true])
        for (const policy of POLICIES)
          for (const memberRole of inSpace ? ROLES : [undefined])
            for (const viewerIsPodAdmin of [false, true])
              for (const isOwner of [false, true]) {
                const f = facts({ policy, memberRole, viewerIsPodAdmin });
                const got = computeCanReviewApprovalFromFacts({
                  proposal: {
                    workspaceId: inSpace ? "ws-1" : null,
                    data: { sourceId: isOwner ? "viewer" : "someone" },
                    agentUserId: null,
                    targetType: kind.targetType,
                    proposalType: kind.proposalType,
                  },
                  userId: "viewer",
                  purpose: "approve",
                  facts: f,
                });
                expect(
                  got,
                  JSON.stringify({ kind: kind.name, inSpace, f, isOwner })
                ).toEqual(beforeLadder(kind.name, inSpace, f, isOwner));
                walked++;
              }
    expect(walked).toBe(3 * (3 * 1 * 2 * 2 + 3 * ROLES.length * 2 * 2));
  });
});

describe("one's own request in a space", () => {
  const own = (seat: { role: string | undefined; held?: boolean }) =>
    mayApprove({
      rung: "policy",
      policy: "owner_and_admins",
      inSpace: true,
      seat,
      ownsIt: true,
      viewerIsPodAdmin: false,
    });

  it("the founder's rule: it counts with a seat that may write there, by a member's row or without one", () => {
    expect(own({ role: "editor" })).toBe("own");
    expect(own({ role: undefined })).toBeNull();
    expect(own({ role: undefined, held: false })).toBeNull();
    expect(own({ role: undefined, held: true })).toBe("own");
    // Who only reads asks; who writes decides.
    expect(own({ role: "viewer" })).toBeNull();
    expect(own({ role: "viewer", held: false })).toBeNull();
    expect(own({ role: "viewer", held: true })).toBe("own");
  });

  it("a seat adds nothing to somebody else's request", () => {
    expect(
      mayApprove({
        rung: "policy",
        policy: "owner_and_admins",
        inSpace: true,
        seat: { role: undefined, held: true },
        ownsIt: false,
        viewerIsPodAdmin: false,
      })
    ).toBeNull();
  });
});

describe("former path 2: the reviewer seats checkPermissionOrPropose looks up", () => {
  // Frozen: utils/permission-check.ts, the human member's propose branch.
  const before = (
    settings: { aiGovernance?: { proposalApprovalPolicy?: string } },
    cellLiveWrite: boolean
  ) => {
    const policy =
      settings?.aiGovernance?.proposalApprovalPolicy ?? "owner_and_admins";
    return cellLiveWrite
      ? ["owner", "admin"]
      : policy === "any_editor"
        ? ["owner", "admin", "editor"]
        : ["owner", "admin"];
  };

  it("looks up the same seats for every stored policy, unknown ones included", () => {
    const STORED = [undefined, ...POLICIES, "owner_only", ""];
    for (const stored of STORED)
      for (const cellLiveWrite of [false, true]) {
        const settings =
          stored === undefined
            ? {}
            : { aiGovernance: { proposalApprovalPolicy: stored } };
        const now = approverSeatRoles({
          rung: cellLiveWrite ? "space-manage" : "policy",
          policy: approvalPolicyOf(settings),
        });
        expect(
          [...now].sort(),
          JSON.stringify({ stored, cellLiveWrite })
        ).toEqual(before(settings, cellLiveWrite).sort());
      }
  });
});

describe("former path 3: the structure guideline approvers", () => {
  // Frozen: services/guidelines/guideline-versions.ts
  // assertCanApproveStructureGuideline, with the pod-admin lookups counted.
  const before = async (
    input: {
      userId: string;
      subjectUserId: string | null;
      workspaceId: string | null;
    },
    role: string | undefined,
    podAdmin: boolean
  ): Promise<{ ok: boolean; lookups: number }> => {
    let lookups = 0;
    const isPodAdmin = async () => {
      lookups++;
      return podAdmin;
    };
    if (input.workspaceId) {
      if (role && ["owner", "admin", "editor"].includes(role))
        return { ok: true, lookups };
      if (await isPodAdmin()) return { ok: true, lookups };
      return { ok: false, lookups };
    }
    if (input.subjectUserId && input.userId === input.subjectUserId)
      return { ok: true, lookups };
    if (await isPodAdmin()) return { ok: true, lookups };
    return { ok: false, lookups };
  };

  it("admits and refuses as before, with the same pod-admin lookups", async () => {
    let walked = 0;
    for (const workspaceId of [null, "ws-1"])
      for (const subjectUserId of [null, "viewer", "someone"])
        for (const role of ROLES)
          for (const podAdmin of [false, true]) {
            const input = { userId: "viewer", subjectUserId, workspaceId };
            const want = await before(input, role, podAdmin);
            let lookups = 0;
            const got = await assertCanApproveStructureGuideline(input, {
              isPodAdmin: async () => {
                lookups++;
                return podAdmin;
              },
              workspaceRole: async () => role,
            }).then(
              () => true,
              (e: { code?: string }) => {
                expect(e.code).toBe("FORBIDDEN");
                return false;
              }
            );
            const at = JSON.stringify({ input, role, podAdmin });
            expect(got, at).toBe(want.ok);
            expect(lookups, at).toBe(want.lookups);
            walked++;
          }
    expect(walked).toBe(2 * 3 * ROLES.length * 2);
  });
});
