/**
 * POD-WIDE reject/reopen authority (security).
 *
 * `assertCanReviewProposal` — the gate `proposals.reject`, `proposals.reopen`
 * and `proposals.batchReject` share — used to open with
 * `if (!proposal.workspaceId) return;`: an UNCONDITIONAL ALLOW for every
 * pod-wide proposal, while its own doc comment claimed to mirror `approve`.
 * `approve` (`computeCanReviewApproval`) had since been hardened to
 * owner / agent-owner / pod-admin, so ANY authenticated pod user could reject —
 * or REOPEN (resurrect a rejected `cell/define` / `capability.install` back to
 * PENDING) — someone else's pod-wide proposal.
 *
 * These are EXECUTABLE (the module's DB access is mocked), so they fail on the
 * old `return;` and pass on the delegation to `computeCanReviewApproval`.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";

// ── DB stub ────────────────────────────────────────────────────────────────
// review-authority only ever runs `select(...).from(T).where(...).limit(1)`
// (users / workspaces) plus `getWorkspaceMembership`.
const usersRow: { createdByUserId: string | null }[] = [];
const workspacesRow: { settings: unknown }[] = [];
let membership: { role: string } | undefined;
let podAdmin = false;

// `importOriginal` + spread, NOT a total replacement: a total factory silently
// stops covering the module the moment the code under test imports a NEW name
// from it (the suite then dies at COLLECTION — zero tests, which reads as a
// pass in a summary). That happened here when the ladder was merged and
// review-authority.ts started importing `and` / `inArray` / `workspaceMembers`.
// Only `db` and `getWorkspaceMembership` are overridden; the real table objects
// are kept so the `from(table)` branch below can match on identity.
vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@synap/database")>();
  return {
    ...actual,
    db: {
      select: () => ({
        from: (table: unknown) => ({
          where: () => ({
            limit: async () =>
              table === actual.users ? usersRow : workspacesRow,
          }),
        }),
      }),
    },
    getWorkspaceMembership: async () => membership,
  };
});

vi.mock("../../../utils/workspace-role.js", () => ({
  isPodAdmin: async () => podAdmin,
}));

const { assertCanReviewProposal, computeCanReviewApproval } =
  await import("../review-authority.js");

const OWNER = "human-owner";
const STRANGER = "some-other-pod-user";
const AGENT = "agent-user-id";

beforeEach(() => {
  usersRow.length = 0;
  workspacesRow.length = 0;
  membership = undefined;
  podAdmin = false;
});

const podWide = (data: Record<string, unknown>, agentUserId?: string) => ({
  workspaceId: null,
  data,
  // A pod-wide request that is nobody's own (a new record in no space would
  // be its asker's alone: `personal-proposal-targets.ts`).
  targetType: "automation",
  targetId: null,
  sessionId: null,
  subjectUserId: null,
  // Who filed it, as the filing door records it.
  createdBy: agentUserId ?? (data.sourceId as string | undefined) ?? null,
  projectId: null,
  ...(agentUserId ? { agentUserId } : {}),
});

describe("pod-wide reject/reopen is gated (was an unconditional allow)", () => {
  for (const action of ["reject", "reopen"] as const) {
    it(`DENIES a stranger ${action}ing a pod-wide proposal`, async () => {
      await expect(
        assertCanReviewProposal({
          proposal: podWide({ sourceId: OWNER }),
          userId: STRANGER,
          action,
          roster: true,
        })
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
    });

    it(`ALLOWS the proposal's own author to ${action} it`, async () => {
      await expect(
        assertCanReviewProposal({
          proposal: podWide({ sourceId: OWNER }),
          userId: OWNER,
          action,
          roster: true,
        })
      ).resolves.toBeUndefined();
    });

    it(`ALLOWS the human who OWNS the acting agent to ${action} it`, async () => {
      // Agent-authored: `sourceId` is the agent, never the human.
      usersRow.push({ createdByUserId: OWNER });
      await expect(
        assertCanReviewProposal({
          proposal: podWide({ sourceId: AGENT }, AGENT),
          userId: OWNER,
          action,
          roster: true,
        })
      ).resolves.toBeUndefined();
    });

    it(`ALLOWS a pod-admin to ${action} it`, async () => {
      podAdmin = true;
      await expect(
        assertCanReviewProposal({
          proposal: podWide({ sourceId: OWNER }),
          userId: STRANGER,
          action,
          roster: true,
        })
      ).resolves.toBeUndefined();
    });
  }

  it("REOPEN is bounded by APPROVE — identical verdict for the same principal", async () => {
    // Reopen is the resurrection primitive: it returns a rejected proposal to
    // PENDING, where one further approval materializes the write. Anyone who
    // may approve can already cause that effect, and nobody else may reopen.
    const proposal = podWide({ sourceId: OWNER });
    const { allowed } = await computeCanReviewApproval({
      proposal,
      userId: STRANGER,
      purpose: "approve",
      roster: true,
    });
    expect(allowed).toBe(false);
    await expect(
      assertCanReviewProposal({
        proposal,
        userId: STRANGER,
        action: "reopen",
        roster: true,
      })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
  });
});

describe("workspace-scoped review is unchanged (same ladder as approve)", () => {
  it("admits a workspace admin", async () => {
    workspacesRow.push({ settings: {} });
    membership = { role: "admin" };
    await expect(
      assertCanReviewProposal({
        proposal: {
          workspaceId: "ws-1",
          data: { sourceId: OWNER },
          targetType: "entity",
          targetId: null,
          sessionId: null,
          subjectUserId: null,
          createdBy: null,
          projectId: null,
        },
        userId: STRANGER,
        action: "reject",
        roster: true,
      })
    ).resolves.toBeUndefined();
  });

  it("denies a plain viewer under the default owner_and_admins policy", async () => {
    workspacesRow.push({ settings: {} });
    membership = { role: "viewer" };
    await expect(
      assertCanReviewProposal({
        proposal: {
          workspaceId: "ws-1",
          data: { sourceId: OWNER },
          targetType: "entity",
          targetId: null,
          sessionId: null,
          subjectUserId: null,
          createdBy: null,
          projectId: null,
        },
        userId: STRANGER,
        action: "reject",
        roster: true,
      })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
  });
});

describe("a pod admin decides a member's SPACE proposal (G1, single-proposal path)", () => {
  const spaceProposal = {
    workspaceId: "ws-1",
    data: { sourceId: OWNER },
    targetType: "entity",
    targetId: null,
    sessionId: null,
    subjectUserId: null,
    createdBy: null,
    projectId: null,
  };

  it.each(["reject", "reopen"] as const)(
    "admits a pod admin with no seat in the space to %s",
    async (action) => {
      workspacesRow.push({ settings: {} });
      podAdmin = true;
      await expect(
        assertCanReviewProposal({
          proposal: spaceProposal,
          userId: STRANGER,
          action,
          roster: true,
        })
      ).resolves.toBeUndefined();
    }
  );

  it("admits a pod admin who is only a viewer of the space to approve", async () => {
    workspacesRow.push({ settings: {} });
    membership = { role: "viewer" };
    podAdmin = true;
    await expect(
      computeCanReviewApproval({
        proposal: spaceProposal,
        userId: STRANGER,
        purpose: "approve",
        roster: true,
      })
    ).resolves.toMatchObject({ allowed: true, reason: "admin" });
  });

  it("CONTROL: the same viewer without the pod-admin role is refused", async () => {
    workspacesRow.push({ settings: {} });
    membership = { role: "viewer" };
    await expect(
      computeCanReviewApproval({
        proposal: spaceProposal,
        userId: STRANGER,
        purpose: "approve",
        roster: true,
      })
    ).resolves.toMatchObject({ allowed: false });
  });
});
