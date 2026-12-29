/**
 * The governance gate holds the cell rule for a PERSON (founder, 7 Dec 2026,
 * `services/cells/cell-live-rule.ts`): a person makes a cell version live
 * only as an owner or admin of its space.
 *
 *  - `cell/define` asks `manage` of a person (owner, admin), `write` of an
 *    agent (it always proposes: rung 2.09) and of every other write;
 *  - an editor's own `cell/define` is FILED as their proposal, and the
 *    "someone else can approve it" probe counts only owners and admins, even
 *    under `any_editor`;
 *  - with nobody else to approve it, the editor reads who can and the route;
 *  - `personRequestsReview` files a person's own write as a proposal even
 *    when their role could apply it (`cells.versions.sendForReview`); an
 *    agent's write never takes that branch.
 *
 * Driven through the real `checkPermissionOrPropose`; RBAC
 * (`verifyPermission`), the engine and the write seams are mocked, as in
 * `permission-check.cell-fingerprint.test.ts`.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";

const h = vi.hoisted(() => ({
  gov: vi.fn(),
  verifyPermission: vi.fn(),
  insertPendingProposal: vi.fn(),
  values: vi.fn(),
  settings: {} as Record<string, unknown>,
  reviewers: [] as Array<{ userId: string }>,
  inArrayCalls: [] as unknown[][],
}));

// The team-role write check reads the person's team role; this file pins other
// rungs, so nobody's role says anything. The check itself:
// team-role-writes.real-gate.pglite.test.ts.
vi.mock("./team-role-write-check.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  teamRoleWriteDenial: async () => null,
}));
vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@synap/database")>();
  const select = () => {
    const b: Record<string, unknown> = {
      from: vi.fn(() => b),
      where: vi.fn(() => b),
      orderBy: vi.fn(() => b),
      leftJoin: vi.fn(() => b),
      // The reviewer probe reads 5 rows; every other read here reads one
      // (the space's settings, the stored cell the fingerprint stamp reads).
      limit: vi.fn(async (n: number) =>
        n === 5 ? h.reviewers : [{ settings: h.settings }]
      ),
      then: (res: (v: unknown) => unknown, rej: (e: unknown) => unknown) =>
        Promise.resolve([]).then(res, rej),
    };
    return b;
  };
  return {
    ...actual,
    db: {
      insert: vi.fn(() => ({ values: h.values })),
      select,
      transaction: async (cb: (tx: unknown) => unknown) =>
        cb({ insert: vi.fn(() => ({ values: h.values })) }),
      query: {
        focusSessions: { findFirst: vi.fn().mockResolvedValue(undefined) },
      },
    },
    inArray: (col: unknown, vals: unknown[]) => {
      h.inArrayCalls.push(vals);
      return actual.inArray(col as never, vals as never);
    },
    insertPendingProposal: h.insertPendingProposal,
    resolveAgentProposalSessionOnce: vi.fn().mockResolvedValue(null),
    resolveOrCreateAgentProposalSession: vi.fn().mockResolvedValue(null),
    deriveAgentProposalSessionGoal: vi.fn(() => "goal"),
    deriveProposalProjectId: vi.fn(async () => null),
    findExistingPendingDuplicate: vi.fn().mockResolvedValue(null),
    verifyPermission: h.verifyPermission,
  };
});

vi.mock("@synap/database/agent-governance", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@synap/database/agent-governance")
  >()),
  resolveAgentGovernanceDecision: h.gov,
  resolveGovernanceRule: vi.fn().mockResolvedValue(null),
}));

vi.mock("@synap/jobs", () => ({
  broadcastNotification: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("@synap/events", () => ({}));
vi.mock("../notifications/NotificationService.js", () => ({
  NotificationService: { fromProposal: vi.fn().mockResolvedValue(undefined) },
}));
vi.mock("../notifications/notify-pod-wide-proposal.js", () => ({
  notifyPodWideProposal: vi.fn(),
}));
vi.mock("../lib/event-helpers.js", () => ({
  logRequested: vi.fn().mockResolvedValue("event-1"),
}));

import { checkPermissionOrPropose } from "./permission-check.js";
import { cellLiveRuleMessage } from "../services/cells/cell-live-rule.js";

const SOURCE = "export default function Cell() { return null; }";
const PERSON = "user-abc";

const cellDefine = (over: Record<string, unknown> = {}) => ({
  userId: PERSON,
  workspaceId: "ws-123",
  source: "api" as const,
  subjectType: "cell" as const,
  action: "define" as const,
  data: { name: "My Cell", rendererSource: SOURCE },
  ...over,
});

const askedPermission = () =>
  (h.verifyPermission.mock.calls.at(-1)?.[0] as { requiredPermission: string })
    .requiredPermission;
const filedBy = () =>
  (
    h.insertPendingProposal.mock.calls.at(-1)?.[0] as
      { proposedByUserId?: string | null } | undefined
  )?.proposedByUserId;

beforeEach(() => {
  vi.clearAllMocks();
  h.values.mockReturnValue({
    returning: vi.fn().mockResolvedValue([{ id: "receipt-1" }]),
  });
  h.insertPendingProposal.mockResolvedValue({
    proposal: { id: "proposal-1" },
    deduped: false,
  });
  h.verifyPermission.mockResolvedValue({ allowed: true, role: "owner" });
  h.gov.mockResolvedValue({
    decision: "propose",
    reason: "An agent defines a cell.",
    reasonCode: "AGENT_STRUCTURE_WRITE",
  });
  h.settings = {};
  h.reviewers = [];
  h.inArrayCalls.length = 0;
});

describe("cell/define asks manage of a person", () => {
  it("a person's cell write asks manage; an owner's applies", async () => {
    const result = await checkPermissionOrPropose(cellDefine());
    expect(askedPermission()).toBe("manage");
    expect(result).toMatchObject({ granted: true });
    expect(h.insertPendingProposal).not.toHaveBeenCalled();
  });

  it("an agent's cell write asks write (it proposes on the agent ladder)", async () => {
    await checkPermissionOrPropose(
      cellDefine({ agentUserId: "agent-7", source: "intelligence" })
    );
    expect(askedPermission()).toBe("write");
  });

  it("another write of a person asks write", async () => {
    await checkPermissionOrPropose(
      cellDefine({ subjectType: "view", action: "create" })
    );
    expect(askedPermission()).toBe("write");
  });
});

describe("an editor's own cell write is filed, never applied", () => {
  beforeEach(() => {
    h.verifyPermission.mockResolvedValue({
      allowed: false,
      reason: "Insufficient workspace permissions (role: editor)",
      role: "editor",
    });
  });

  it("is filed as their proposal; only owners and admins count as reviewers, even under any_editor", async () => {
    h.settings = { aiGovernance: { proposalApprovalPolicy: "any_editor" } };
    h.reviewers = [{ userId: "owner-1" }];
    const result = await checkPermissionOrPropose(cellDefine());
    expect(result).toMatchObject({ granted: false, proposalId: "proposal-1" });
    expect(filedBy()).toBe(PERSON);
    expect(h.inArrayCalls).toContainEqual(["owner", "admin"]);
    expect(h.inArrayCalls).not.toContainEqual(["owner", "admin", "editor"]);
  });

  it("with nobody else to approve it, reads who can and the route", async () => {
    h.reviewers = [{ userId: PERSON }];
    const result = await checkPermissionOrPropose(cellDefine());
    expect(result).toEqual({
      denied: true,
      reason: cellLiveRuleMessage("space"),
    });
    expect(h.insertPendingProposal).not.toHaveBeenCalled();
  });
});

describe("personRequestsReview", () => {
  it("files an owner's own write as a proposal instead of applying it", async () => {
    const result = await checkPermissionOrPropose(
      cellDefine({ personRequestsReview: true })
    );
    expect(result).toMatchObject({ granted: false, proposalId: "proposal-1" });
    expect(filedBy()).toBe(PERSON);
  });

  it("still refuses a person who may not write at all", async () => {
    h.verifyPermission.mockResolvedValue({
      allowed: false,
      reason: "User is not a member of this workspace",
    });
    const result = await checkPermissionOrPropose(
      cellDefine({ personRequestsReview: true })
    );
    expect(result).toMatchObject({ denied: true });
    expect(h.insertPendingProposal).not.toHaveBeenCalled();
  });

  it("an agent's write never takes the person's branch", async () => {
    await checkPermissionOrPropose(
      cellDefine({
        agentUserId: "agent-7",
        source: "intelligence",
        personRequestsReview: true,
      })
    );
    expect(filedBy() ?? null).toBeNull();
  });
});
