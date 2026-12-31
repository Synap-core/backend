/**
 * The event-driven pod-wide proposal fan-out + its idempotency guard.
 *
 * Two invariants are load-bearing and invisible to `tsc`:
 *
 * 1. SCOPE — the rule must fan out ONLY for `workspaceId === null` rows. A
 *    workspace proposal already notifies through `NotificationService.fromProposal`
 *    (`notifyProposalCreated`), so a rule that fired for it would double every
 *    workspace bell item in the pod.
 *
 * 2. IDEMPOTENCY — pod-wide proposals reach `notifyPodWideProposal` TWICE (the
 *    direct caller AND this rule, off the same `proposal.created` fact). The
 *    guard is a per-recipient existence check on the durable notification row,
 *    so it holds in EITHER order and at ANY delay — these tests assert exactly
 *    that, never an ordering.
 */
import { describe, expect, it, vi, beforeEach } from "vitest";
import type {
  ReactionDeclaration,
  ReactionFact,
} from "@synap/jobs/utils/reactions.js";

const {
  mockProposalFindFirst,
  mockNotificationFindMany,
  mockResolvePodAdmins,
  mockFromPodWideProposal,
} = vi.hoisted(() => ({
  mockProposalFindFirst: vi.fn(),
  mockNotificationFindMany: vi.fn(),
  mockResolvePodAdmins: vi.fn(),
  mockFromPodWideProposal: vi.fn(),
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@synap/database")>();
  return {
    ...actual,
    db: {
      query: {
        proposals: { findFirst: mockProposalFindFirst },
        notifications: { findMany: mockNotificationFindMany },
      },
    },
  };
});

vi.mock("@synap/events", () => ({ registerReactor: vi.fn() }));

vi.mock("../../services/capabilities/pod-owner.js", () => ({
  resolvePodAdminUserIds: mockResolvePodAdmins,
}));

vi.mock("../NotificationService.js", () => ({
  NotificationService: { fromPodWideProposal: mockFromPodWideProposal },
}));

const { tellPodAdminsReactionEffect } =
  await import("../../services/reactions/tell-pod-admins-effect.js");
const { BUILT_IN_REACTIONS, factReactionMatches } =
  await import("@synap/jobs/utils/reactions.js");
const { notifyPodWideProposal } =
  await import("../notify-pod-wide-proposal.js");

const PROPOSAL_ID = "11111111-1111-1111-1111-111111111111";

/** The rule's effect on the proposal's fact, as the reactions job runs it. */
async function hear(): Promise<void> {
  const fact = { subjectId: PROPOSAL_ID, userId: "user-1" } as ReactionFact;
  const rule = {} as ReactionDeclaration;
  for (const w of await tellPodAdminsReactionEffect.planFact!(fact, rule)) {
    await tellPodAdminsReactionEffect.apply(w, {} as never);
  }
}

function podWideRow(overrides: Record<string, unknown> = {}) {
  return {
    id: PROPOSAL_ID,
    workspaceId: null,
    status: "pending",
    targetType: "governance",
    proposalType: "governance.widen_lane",
    agentUserId: null,
    data: { agentUserId: "agent-9", targetPattern: "entity.create" },
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mockResolvePodAdmins.mockResolvedValue(["owner-1", "admin-2"]);
  mockNotificationFindMany.mockResolvedValue([]);
  mockFromPodWideProposal.mockResolvedValue(2);
});

describe("the rule", () => {
  it("hears proposal.created only", () => {
    const heardBy = (type: string) =>
      BUILT_IN_REACTIONS.filter(
        (r) =>
          r.do.effect === "tell_pod_admins" && factReactionMatches(r, { type })
      ).map((r) => r.id);
    expect(heardBy("proposal.created.completed")).toEqual([
      "builtin:pod-wide-proposal-told",
    ]);
    expect(heardBy("proposal.approved.completed")).toEqual([]);
    expect(heardBy("entity.create.completed")).toEqual([]);
  });
});

describe("its effect", () => {
  it("fans out to pod admins for a pending pod-wide proposal", async () => {
    mockProposalFindFirst.mockResolvedValue(podWideRow());

    await hear();

    expect(mockFromPodWideProposal).toHaveBeenCalledTimes(1);
    const arg = mockFromPodWideProposal.mock.calls[0][0];
    expect(arg.proposalId).toBe(PROPOSAL_ID);
    // Dotted proposalType is already fully qualified — never re-prefixed.
    expect(arg.proposalType).toBe("governance.widen_lane");
    expect(arg.description).toContain("entity.create");
    // Governance rows carry the subject agent in data, not agent_user_id.
    expect(arg.agentUserId).toBe("agent-9");
    expect(arg.recipientUserIds).toEqual(["owner-1", "admin-2"]);
  });

  it("composes ${targetType}.${proposalType} for a bare verb", async () => {
    // A pod-wide automation: nobody's own. (A new record in no space with no
    // reading is its person's, and pod admins are not told of it.)
    mockProposalFindFirst.mockResolvedValue(
      podWideRow({ targetType: "automation", proposalType: "create", data: {} })
    );

    await hear();

    expect(mockFromPodWideProposal.mock.calls[0][0].proposalType).toBe(
      "automation.create"
    );
  });

  it.each(["messaging", "library"])(
    "a %s request is told to its person alone, never to the admins",
    async (targetType) => {
      mockProposalFindFirst.mockResolvedValue(
        podWideRow({ targetType, subjectUserId: "person-7", data: {} })
      );
      await hear();
      expect(
        mockFromPodWideProposal.mock.calls.map((c) => c[0].recipientUserIds)
      ).toEqual([["person-7"]]);

      mockFromPodWideProposal.mockClear();
      mockProposalFindFirst.mockResolvedValue(
        podWideRow({ targetType, subjectUserId: null, data: {} })
      );
      await hear();
      expect(mockFromPodWideProposal).not.toHaveBeenCalled();
    }
  );

  it("does NOT fan out for a workspace-scoped proposal", async () => {
    mockProposalFindFirst.mockResolvedValue(
      podWideRow({ workspaceId: "ws-1" })
    );

    await hear();

    expect(mockFromPodWideProposal).not.toHaveBeenCalled();
  });

  it("does NOT fan out for an already-decided proposal", async () => {
    mockProposalFindFirst.mockResolvedValue(podWideRow({ status: "approved" }));

    await hear();

    expect(mockFromPodWideProposal).not.toHaveBeenCalled();
  });

  it("does NOT throw when the proposal row is gone", async () => {
    mockProposalFindFirst.mockResolvedValue(undefined);

    await expect(hear()).resolves.toBeUndefined();
    expect(mockFromPodWideProposal).not.toHaveBeenCalled();
  });
});

describe("notifyPodWideProposal idempotency", () => {
  it("skips entirely when every admin was already notified", async () => {
    mockNotificationFindMany.mockResolvedValue([
      { userId: "owner-1" },
      { userId: "admin-2" },
    ]);

    await notifyPodWideProposal({
      proposalId: PROPOSAL_ID,
      proposalType: "governance.widen_lane",
    });

    expect(mockFromPodWideProposal).not.toHaveBeenCalled();
  });

  it("repairs a PARTIAL fan-out — notifies only the missing recipient", async () => {
    mockNotificationFindMany.mockResolvedValue([{ userId: "owner-1" }]);

    await notifyPodWideProposal({
      proposalId: PROPOSAL_ID,
      proposalType: "governance.widen_lane",
    });

    expect(mockFromPodWideProposal).toHaveBeenCalledTimes(1);
    expect(mockFromPodWideProposal.mock.calls[0][0].recipientUserIds).toEqual([
      "admin-2",
    ]);
  });

  it("is order-independent: the rule after a direct caller is a no-op", async () => {
    mockProposalFindFirst.mockResolvedValue(podWideRow());

    // Direct caller (e.g. recommend-tighten / notifyProposalCreated) lands first.
    await notifyPodWideProposal({
      proposalId: PROPOSAL_ID,
      proposalType: "governance.widen_lane",
    });
    expect(mockFromPodWideProposal).toHaveBeenCalledTimes(1);

    // Its rows are now durable — the rule's later pass finds them.
    mockNotificationFindMany.mockResolvedValue([
      { userId: "owner-1" },
      { userId: "admin-2" },
    ]);
    await hear();

    expect(mockFromPodWideProposal).toHaveBeenCalledTimes(1);
  });

  it("throws for the rule when someone could not be told, so its job retries", async () => {
    mockProposalFindFirst.mockResolvedValue(podWideRow());
    mockFromPodWideProposal.mockRejectedValue(new Error("db down"));

    await expect(hear()).rejects.toThrow(/db down/);
    expect(mockFromPodWideProposal.mock.calls[0][0].rethrowFailure).toBe(true);
  });

  it("never throws for a writer when the recipient lookup fails", async () => {
    mockResolvePodAdmins.mockRejectedValue(new Error("db down"));

    await expect(
      notifyPodWideProposal({
        proposalId: PROPOSAL_ID,
        proposalType: "governance.widen_lane",
      })
    ).resolves.toBe(0);
  });
});
