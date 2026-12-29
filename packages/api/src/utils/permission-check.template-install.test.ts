/**
 * The governance gate's TEMPLATE rung (finding e5d12f7d; founder, 8 Dec 2026:
 * "It is a request: a pod admin approves it"): a person who is not a pod
 * admin files a template install as a pending proposal, whichever door they
 * came through (Hub `/packages/apply` and the IS seam via
 * `proposeTemplateApply`, `workspaces.ensureTemplate`, MCP
 * `synap_create_workspace`, Hub `/workspaces/from-definition`, Hub
 * `/pod/adopt`); a pod admin's applies; a plain create, a rename and an
 * agent's write never take that branch.
 *
 * Driven through the real `checkPermissionOrPropose`, with the mocks of
 * `permission-check.cell-live.test.ts`; `isPodAdmin` reads a set.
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
  admins: new Set<string>(),
}));

vi.mock("./workspace-role.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  isPodAdmin: async (userId: string) => h.admins.has(userId),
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

const MEMBER = "member-1";
const ADMIN = "admin-1";

const TEMPLATE_DATA = {
  name: "CRM",
  definition: { profiles: [{ slug: "deal" }], _meta: { slug: "crm" } },
  templateId: "crm",
  packageSlug: "crm",
  proposalId: "crm",
  createdBy: "provisioning",
  source: "packages.apply",
};

const workspaceWrite = (over: Record<string, unknown> = {}) => ({
  userId: MEMBER,
  workspaceId: null as string | null,
  source: "api" as const,
  subjectType: "workspace" as const,
  action: "create" as const,
  data: TEMPLATE_DATA as Record<string, unknown>,
  ...over,
});

const filed = () =>
  h.insertPendingProposal.mock.calls.at(-1)?.[0] as
    { proposedByUserId?: string | null } | undefined;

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
    reason: "An agent installs a template.",
    reasonCode: "AGENT_STRUCTURE_WRITE",
  });
  h.settings = {};
  h.reviewers = [];
  h.admins = new Set([ADMIN]);
});

describe("a person's template install", () => {
  it("is filed as a request when they are not a pod admin", async () => {
    const result = await checkPermissionOrPropose(workspaceWrite());
    expect(result).toMatchObject({ granted: false, proposalId: "proposal-1" });
    expect(filed()?.proposedByUserId).toBe(MEMBER);
  });

  it("applies for a pod admin", async () => {
    const result = await checkPermissionOrPropose(
      workspaceWrite({ userId: ADMIN })
    );
    expect(result).toMatchObject({ granted: true });
    expect(h.insertPendingProposal).not.toHaveBeenCalled();
  });

  it("a space owner's template update of their own space is a request", async () => {
    const result = await checkPermissionOrPropose(
      workspaceWrite({
        workspaceId: "ws-own",
        action: "update",
        data: {
          ...TEMPLATE_DATA,
          id: "ws-own",
          operation: "template_update",
        },
      })
    );
    expect(result).toMatchObject({ granted: false, proposalId: "proposal-1" });
    expect(filed()?.proposedByUserId).toBe(MEMBER);
  });

  it("a space admin's adopt of a template is a request", async () => {
    const result = await checkPermissionOrPropose(
      workspaceWrite({
        workspaceId: "ws-own",
        action: "adopt",
        data: { workspaceId: "ws-own", templateSlug: "crm" },
      })
    );
    expect(result).toMatchObject({ granted: false, proposalId: "proposal-1" });
  });

  it("a person who may not write at all is still refused, not filed", async () => {
    h.verifyPermission.mockResolvedValue({
      allowed: false,
      reason: "User is not a member of this workspace",
    });
    const result = await checkPermissionOrPropose(
      workspaceWrite({
        workspaceId: "ws-other",
        action: "adopt",
        data: { workspaceId: "ws-other", templateSlug: "crm" },
      })
    );
    expect(result).toMatchObject({ denied: true });
    expect(h.insertPendingProposal).not.toHaveBeenCalled();
  });
});

describe("what the template rung leaves alone, and agents", () => {
  it("a plain create of a named space applies", async () => {
    const result = await checkPermissionOrPropose(
      workspaceWrite({
        data: { name: "Scratch", definition: {}, workspaceName: "Scratch" },
      })
    );
    expect(result).toMatchObject({ granted: true });
    expect(h.insertPendingProposal).not.toHaveBeenCalled();
  });

  it("a rename of a space applies", async () => {
    const result = await checkPermissionOrPropose(
      workspaceWrite({
        workspaceId: "ws-own",
        action: "update",
        data: { id: "ws-own", name: "Renamed" },
      })
    );
    expect(result).toMatchObject({ granted: true });
    expect(h.insertPendingProposal).not.toHaveBeenCalled();
  });

  it("an agent's template install is a request when its person is not a pod admin, before the agent ladder", async () => {
    const result = await checkPermissionOrPropose(
      workspaceWrite({ agentUserId: "agent-7", source: "intelligence" })
    );
    expect(result).toMatchObject({ granted: false, proposalId: "proposal-1" });
    // Filed for the agent (no person author), and no rule could apply it.
    expect(filed()?.proposedByUserId ?? null).toBeNull();
    expect(h.gov).not.toHaveBeenCalled();
  });

  it("a pod admin's agent takes the agent ladder as before", async () => {
    await checkPermissionOrPropose(
      workspaceWrite({
        userId: ADMIN,
        agentUserId: "agent-7",
        source: "intelligence",
      })
    );
    expect(h.gov).toHaveBeenCalled();
  });
});
