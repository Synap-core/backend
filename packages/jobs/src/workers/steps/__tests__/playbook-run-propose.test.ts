import { describe, it, expect, beforeEach, vi } from "vitest";
import { databaseMock } from "@synap/database/testing";

/**
 * PROPOSE MODE — a `playbook_run` node with `mode: "propose"` files ONE
 * governed `playbook/run` proposal and starts NOTHING.
 *
 *  1. The step: the runner (where the agent kickoff lives) and the scheduler
 *     (the other place a session is born) are never called; the proposal door
 *     receives the rule, the playbook, the resolved params and the subject.
 *  2. The door (`proposeRulePlaybookRun`): a second fire on the same (rule,
 *     subject) while the first proposal waits returns that proposal (deduped)
 *     and inserts nothing; otherwise it inserts the row shape the existing
 *     `playbook/run` approval executor reads (`data.data.playbookId` /
 *     `params` / `subjectId`).
 */

const h = vi.hoisted(() => ({
  runnerMock: vi.fn(async () => ({
    run: { id: "run-1", status: "running" },
    session: { id: "sess-run", channelId: "chan-1" },
  })),
  schedulerMock: vi.fn(),
  entityFindFirstMock: vi.fn(async () => ({
    id: "ent-1",
    workspaceId: "ws-1",
  })),
  // select() chain results, consumed in order: [pending lookup, owner lookup]
  selectResults: [] as unknown[][],
  insertPendingProposalMock: vi.fn(async () => ({
    proposal: { id: "prop-new" },
    deduped: false,
  })),
  guardMock: vi.fn(),
  readinessMock: vi.fn(
    async (): Promise<{ ready: true } | { ready: false; message: string }> => ({
      ready: true,
    })
  ),
  // The run in flight on (playbook, subject), if any (`run-in-flight.ts`).
  inFlightMock: vi.fn(
    async (_input: {
      playbookId: string;
      subjectId: string;
    }): Promise<{ id: string; status: string; title: string | null } | null> =>
      null
  ),
}));

vi.mock("../../../utils/run-in-flight.js", () => ({
  findInFlightRunSession: h.inFlightMock,
}));

function chain(result: unknown[]) {
  const c: Record<string, unknown> = {};
  for (const k of ["from", "where", "orderBy", "limit", "for"]) c[k] = () => c;
  (c as { then: unknown }).then = (res: (v: unknown) => unknown) => res(result);
  return c;
}

// The run floor is SQL; this suite stubs the database.
vi.mock("../../entity-query-scope.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../entity-query-scope.js")>()),
  runEntityVisibilityWhere: () => undefined,
  runReadWhere: async () => undefined,
}));
vi.mock("@synap/database", (importOriginal) =>
  databaseMock(importOriginal, {
    db: {
      query: { entities: { findFirst: h.entityFindFirstMock } },
      select: () => chain(h.selectResults.shift() ?? []),
      // Filing about one subject runs under a lock, in a transaction.
      transaction: (run: (tx: unknown) => unknown) =>
        run({
          execute: async () => undefined,
          select: () => chain(h.selectResults.shift() ?? []),
        }),
    },
    eq: vi.fn(),
    and: vi.fn(),
    drizzleSql: vi.fn(),
    isNull: vi.fn(),
    entities: {},
    events: {},
    proposals: {},
    // The filing check reads who started the run.
    automationRuns: {},
    automations: {},
    ProposalStatus: { PENDING: "pending" },
    insertPendingProposal: h.insertPendingProposalMock,
    deriveProposalProjectId: vi.fn(),
    verifyPermission: vi.fn(),
  })
);
vi.mock("@synap/database/schema", () => ({ users: {} }));
vi.mock("@synap/database/agent-governance", () => ({
  resolveAgentGovernanceDecision: h.guardMock,
}));
vi.mock("@synap/governance-policy", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@synap/governance-policy")>()),
  requiredPermissionFor: vi.fn(() => "write"),
}));
vi.mock("@synap/events", () => ({}));
vi.mock("../../../utils/realtime-broadcast.js", () => ({
  broadcastNotification: vi.fn(async () => undefined),
}));
vi.mock("@synap-core/core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@synap-core/core")>()),
  createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() }),
}));

import { executePlaybookRun } from "../playbook-run.js";
import {
  registerPlaybookReadinessGate,
  registerPlaybookRunner,
  registerSessionScheduler,
} from "../../capability-dispatch.js";
import type { StepContext } from "../../automation-executor-types.js";

const context = (payload: Record<string, unknown> = {}) =>
  ({
    trigger: { payload },
    steps: {},
    automation: { id: "auto-1", state: {} },
  }) as unknown as StepContext;

const AUTOMATION = {
  automationRunId: "arun-1",
  automationId: "auto-1",
  chainDepth: 1,
};

beforeEach(() => {
  h.runnerMock.mockClear();
  h.schedulerMock.mockClear();
  h.insertPendingProposalMock.mockClear();
  h.guardMock.mockClear();
  h.selectResults.length = 0;
  h.readinessMock.mockClear();
  h.readinessMock.mockResolvedValue({ ready: true });
  h.inFlightMock.mockClear();
  h.inFlightMock.mockResolvedValue(null);
  registerPlaybookRunner(h.runnerMock as never);
  registerPlaybookReadinessGate(h.readinessMock);
  registerSessionScheduler(h.schedulerMock as never);
});

describe("playbook_run — propose mode files a proposal and starts nothing", () => {
  it("files ONE playbook/run proposal carrying rule, playbook, params and subject", async () => {
    h.selectResults.push([]);
    const out = await executePlaybookRun(
      {
        playbookId: "pb-1",
        mode: "propose",
        paramsMapping: { topic: "{{trigger.payload.title}}" },
      },
      context({ subjectId: "ent-1", title: "Acme" }),
      "ws-1",
      "user-1",
      AUTOMATION as never,
      // An agent produced the event: in propose mode nothing launches, so the
      // confused-deputy guard is not consulted (a person decides).
      "agent-9",
      { nodeId: "n-1", stepRunId: "sr-1" }
    );

    expect(h.runnerMock).not.toHaveBeenCalled();
    expect(h.schedulerMock).not.toHaveBeenCalled();
    expect(h.guardMock).not.toHaveBeenCalled();
    expect(out).toEqual({ status: "proposed", proposalId: "prop-new" });

    expect(h.insertPendingProposalMock).toHaveBeenCalledTimes(1);
    const row = (
      h.insertPendingProposalMock.mock.calls as unknown[][]
    )[0][0] as {
      targetType: string;
      proposalType: string;
      targetId: string;
      createdBy: string;
      agentUserId: string | null;
      stepRunId: string;
      nodeId: string;
      data: { automationId: string; data: Record<string, unknown> };
    };
    // The EXISTING approval type — `playbook/run` → playbooks.run → runPlaybook.
    expect(row.targetType).toBe("playbook");
    expect(row.proposalType).toBe("run");
    expect(row.targetId).toBe("pb-1");
    expect(row.createdBy).toBe("user-1");
    // A human-owned rule carries no agent attribution.
    expect(row.agentUserId).toBeNull();
    expect(row.data.automationId).toBe("auto-1");
    expect(row.data.data).toEqual({
      playbookId: "pb-1",
      params: { topic: "Acme" },
      subjectId: "ent-1",
    });
    // Step attribution, so proposals.list({ automationId }) finds it.
    expect(row.stepRunId).toBe("sr-1");
    expect(row.nodeId).toBe("n-1");
  });

  it("the node's project/track ride with the proposal (replayed by the approval executor)", async () => {
    h.selectResults.push([]);
    await executePlaybookRun(
      {
        playbookId: "pb-1",
        mode: "propose",
        projectId: "proj-1",
        trackId: "trk-1",
      },
      context({ subjectId: "ent-1" }),
      "ws-1",
      "user-1",
      AUTOMATION as never
    );
    const row = (
      h.insertPendingProposalMock.mock.calls as unknown[][]
    )[0][0] as { data: { data: Record<string, unknown> } };
    expect(row.data.data.projectId).toBe("proj-1");
    expect(row.data.data.trackId).toBe("trk-1");
  });

  it("a second fire on the same (rule, subject) while one waits → skipped / already_proposed, no insert", async () => {
    h.selectResults.push([{ id: "prop-waiting", status: "pending" }]);
    const out = await executePlaybookRun(
      { playbookId: "pb-1", mode: "propose" },
      context({ subjectId: "ent-1" }),
      "ws-1",
      "user-1",
      AUTOMATION as never
    );
    expect(h.insertPendingProposalMock).not.toHaveBeenCalled();
    expect(h.runnerMock).not.toHaveBeenCalled();
    expect(out).toEqual({
      status: "skipped",
      reason: "already_proposed",
      proposalId: "prop-waiting",
    });
  });

  it("the rule's own goal (mustache resolved now) and agent ride with the proposal", async () => {
    h.selectResults.push([]);
    await executePlaybookRun(
      {
        playbookId: "pb-1",
        mode: "propose",
        goalOverride: "Qualify {{trigger.payload.title}} as a lead",
        agentType: "sales",
      },
      context({ subjectId: "ent-1", title: "Acme" }),
      "ws-1",
      "user-1",
      AUTOMATION as never
    );
    const row = (
      h.insertPendingProposalMock.mock.calls as unknown[][]
    )[0][0] as { data: { data: Record<string, unknown> } };
    // Resolved against THIS trigger — the approval replay has no context.
    expect(row.data.data.goalOverride).toBe("Qualify Acme as a lead");
    expect(row.data.data.agentType).toBe("sales");
  });

  it("an agent-authored rule proposes AS that agent, for the person who owns it", async () => {
    h.selectResults.push([]);
    await executePlaybookRun(
      { playbookName: "Qualify a lead", mode: "propose" },
      context({}),
      "ws-1",
      "person-1",
      { ...AUTOMATION, actorAgentUserId: "agent-1" } as never
    );
    const row = (
      h.insertPendingProposalMock.mock.calls as unknown[][]
    )[0][0] as {
      agentUserId: string | null;
      data: { data: Record<string, unknown> };
    };
    expect(row.agentUserId).toBe("agent-1");
    expect((row as { subjectUserId?: string }).subjectUserId).toBe("person-1");
    // Name-only node: the approval executor resolves it through the ONE door.
    expect(row.data.data.playbookName).toBe("Qualify a lead");
    expect(row.data.data.playbookId).toBeUndefined();
  });

  it("skills off → the spine's readiness rule refuses: NO run proposal, the reason fails the step", async () => {
    // The rule the manual door enforces: a run nobody could approve into a
    // working session is the enable request (filed by the gate), not a card.
    h.readinessMock.mockResolvedValue({
      ready: false,
      message:
        'Nothing ran: "Research a Question" uses skills that are not enabled yet (source-triage). A request to enable them is waiting for the owner\'s review: https://pod/open/p-1',
    });
    h.selectResults.push([]);
    await expect(
      executePlaybookRun(
        { playbookName: "Research a Question", mode: "propose" },
        context({ subjectId: "ent-1" }),
        "ws-1",
        "user-1",
        AUTOMATION as never
      )
    ).rejects.toThrow(/^Nothing ran: "Research a Question" uses skills/);
    // Asked about THIS playbook, as the rule's owner, in the rule's space.
    expect(h.readinessMock).toHaveBeenCalledWith({
      playbookId: undefined,
      playbookName: "Research a Question",
      workspaceId: "ws-1",
      userId: "user-1",
    });
    expect(h.insertPendingProposalMock).not.toHaveBeenCalled();
    expect(h.runnerMock).not.toHaveBeenCalled();
  });

  it("refuses to file an unattributable proposal (no owning automation)", async () => {
    await expect(
      executePlaybookRun(
        { playbookId: "pb-1", mode: "propose" },
        context({}),
        "ws-1",
        "user-1"
      )
    ).rejects.toThrow(/needs the automation that owns it/);
    expect(h.runnerMock).not.toHaveBeenCalled();
    expect(h.insertPendingProposalMock).not.toHaveBeenCalled();
  });

  it("absent mode still RUNS (every pre-existing node)", async () => {
    h.guardMock.mockResolvedValue({ decision: "not-agent" });
    await executePlaybookRun(
      { playbookId: "pb-1" },
      context({}),
      "ws-1",
      "user-1"
    );
    expect(h.runnerMock).toHaveBeenCalledTimes(1);
    expect(h.insertPendingProposalMock).not.toHaveBeenCalled();
  });
});

describe("propose mode — one run per (playbook, subject) at a time", () => {
  // Live 9 Nov 2026: run 12dbd086 moved post Video 01 back to "Briefed"; the
  // "enters Briefed" activator fired again and filed 100d7d65, a second
  // Produce Content run for a post a run was still working on.
  const PB = "368aae92-1562-4862-9d51-897918d98117";

  it("a run still in flight on the subject → skipped / run_in_flight, NO proposal, naming the run", async () => {
    h.inFlightMock.mockResolvedValue({
      id: "sess-open",
      status: "active",
      title: "Produce Content · Video 01",
    });
    const out = await executePlaybookRun(
      { playbookId: PB, mode: "propose" },
      context({ subjectId: "ent-1" }),
      "ws-1",
      "user-1",
      AUTOMATION as never,
      null,
      { nodeId: "n-1", stepRunId: "sr-1" }
    );
    expect(out).toEqual({
      status: "skipped",
      reason: "run_in_flight",
      sessionId: "sess-open",
    });
    expect(h.inFlightMock).toHaveBeenCalledWith({
      playbookId: PB,
      subjectId: "ent-1",
    });
    expect(h.insertPendingProposalMock).not.toHaveBeenCalled();
    expect(h.runnerMock).not.toHaveBeenCalled();
  });

  it("no run in flight → the proposal is filed as before", async () => {
    h.selectResults.push([]);
    const out = await executePlaybookRun(
      { playbookId: PB, mode: "propose" },
      context({ subjectId: "ent-1" }),
      "ws-1",
      "user-1",
      AUTOMATION as never,
      null,
      { nodeId: "n-1", stepRunId: "sr-1" }
    );
    expect(out).toEqual({ status: "proposed", proposalId: "prop-new" });
    expect(h.insertPendingProposalMock).toHaveBeenCalledTimes(1);
  });

  it("no subject → nothing to ask (a run over nothing is not a duplicate)", async () => {
    h.selectResults.push([]);
    await executePlaybookRun(
      { playbookId: PB, mode: "propose" },
      context({}),
      "ws-1",
      "user-1",
      AUTOMATION as never,
      null,
      { nodeId: "n-1", stepRunId: "sr-1" }
    );
    expect(h.inFlightMock).not.toHaveBeenCalled();
  });
});
