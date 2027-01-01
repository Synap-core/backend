/**
 * POD-WIDE proposal approval must MATERIALIZE, not 403/400.
 *
 * THE BUG. `review-authority.ts` was made pod-wide-aware (a NULL-workspace
 * proposal is decided by owner / agent-owner / pod-admin), so the reviewer
 * passed the gate and saw the Approve button. The EXECUTORS — the write half —
 * were not:
 *
 *   · `entity/update` called `getWorkspaceMembership(db, proposal.workspaceId!, …)`.
 *     The `!` masked a runtime NULL, so the query became
 *     `eq(workspace_members.workspace_id, NULL)` — a predicate that can NEVER
 *     match — and every pod-wide approval threw FORBIDDEN "No workspace access".
 *     `entities.workspaceId` NULL means "global" (schema doctrine), so this is
 *     the single most common pod-wide object there is.
 *   · `project/update` threw BAD_REQUEST "Pod-wide projects cannot be updated
 *     through a proposal (workspaceProcedure requires a workspace)" — a premise
 *     that is stale: `projectsRouter.update` and `setAutomationMembership` are
 *     both `podProcedure` and handle a NULL workspace explicitly.
 *
 * Either way the proposal was stuck PENDING forever with no path forward.
 *
 * WHAT AUTHORIZES A POD-WIDE APPROVAL AFTER THE FIX — and why removing the
 * membership lookup does NOT widen anything:
 *   1. `computeCanReviewApproval` (review-authority.ts) runs in BOTH approve
 *      doors BEFORE `applyProposalApproval` dispatches to any executor, and for
 *      a NULL workspace it admits ONLY the proposal's owner, the human who owns
 *      the acting agent, or a pod-admin. Pinned below + in
 *      `review-authority-podwide.test.ts`.
 *   2. `project/update` asks the approver's own right on the project itself:
 *      a writing seat in its space or, in none, that it is theirs.
 *   3. The replayed router mutation re-applies its OWN floor as the write
 *      executes — `entities.update` via `entityWriteVisibleWhere(userId)`,
 *      `projects.update` via `loadVisibleProject` + `ProjectRepository.update`'s
 *      `eq(projects.userId, …)` ownership predicate.
 * The membership row was a THIRD gate that could only ever speak "workspace";
 * for a pod-wide row it denied everyone, including the two authorities above.
 *
 * These are EXECUTABLE (the module's DB + router access is mocked) — they fail
 * on the old `!`/BAD_REQUEST and pass on the branch.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import { readFileSync } from "fs";
import { fileURLToPath } from "url";
import path from "path";
import type {
  ProposalExecutorArgs,
  ProposalExecutorDeps,
} from "../execution-registry.js";

// ── mutable fixture state the mocks read ───────────────────────────────────
let membership: { role: string } | undefined;
let membershipCalls: Array<string | null | undefined> = [];
let projectRow:
  { id: string; workspaceId: string | null; userId: string } | undefined;
let selectRows: Array<{ status: string }> = [];
const proposalUpdates: Array<Record<string, unknown>> = [];
const entityUpdateCalls: Array<{ ctx: CallerCtx; args: unknown }> = [];
const projectUpdateCalls: Array<{ ctx: CallerCtx; args: unknown }> = [];
/**
 * Workspaces the fake caller treats as ARCHIVED: a caller built with one of
 * them as its lens refuses, as `podProcedure` does ("This workspace has been
 * archived."). A fake of that one guard — the real middleware is in trpc.ts.
 */
const archivedLens = new Set<string>();

interface CallerCtx {
  userId: string;
  workspaceId: string | null | undefined;
  workspaceRole: string | undefined;
}

// ── module mocks ───────────────────────────────────────────────────────────
const dbStub = {
  // The proposal door's one statement (`WITH … UPDATE`).
  $with: () => ({ as: () => ({}) }),
  with() {
    return this;
  },
  query: {
    entities: { findFirst: async () => undefined },
    projects: { findFirst: async () => projectRow },
  },
  select: () => ({ from: () => ({ where: async () => selectRows }) }),
  update: () => ({
    set: (values: Record<string, unknown>) => ({
      where: async () => {
        proposalUpdates.push(values);
      },
    }),
  }),
};

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  // A total vi.mock REPLACES the module wholesale, so any export the source
  // chain newly imports becomes undefined and every test in this file dies.
  // That has happened repeatedly here (store-entity-source-blob.js pulled in
  // a large transitive graph). The Proxy below returns a benign stub for any
  // export not explicitly listed, so a new import upstream cannot silently
  // break this file; explicit entries still win.
  const base: Record<string, unknown> = {
    db: dbStub,
    // The real status door: it writes through the `db` it is handed (the
    // stub above), so the executor's flip still lands in `proposalUpdates`.
    transitionProposal: actual.transitionProposal,
    // Pulled in transitively via store-entity-source-blob.js (source-file
    // staging on approval). A total vi.mock replaces the module wholesale,
    // so every export the source chain imports must be declared here.
    DocumentRepository: class {},
    EntityRepository: class {},
    eventRepository: { record: async () => null },
    documentVersionSnapshotFromUpload: () => ({}),
    automationRuns: { __table: "automation_runs" },
    focusSessions: { __table: "focus_sessions" },
    channels: { __table: "channels" },
    governanceRules: { __table: "governance_rules" },
    governanceCeilings: { __table: "governance_ceilings" },
    ne: () => ({}),
    createGuideline: async () => null,
    linkEntityToProject: async () => null,
    resolveProjectPlacement: async () => null,
    setChannelBranchPurpose: async () => null,
    storedVersionValues: () => ({}),
    uploadDocumentVersionSnapshot: async () => ({}),
    ChannelFirewallImmutableError: class extends Error {},
    proposals: { __table: "proposals" },
    projects: { __table: "projects" },
    entities: { __table: "entities" },
    links: { __table: "links" },
    workspaces: { __table: "workspaces" },
    relations: { __table: "relations" },
    projectMembers: { __table: "project_members" },
    // Read at module load (`artifacts.kind.enumValues`,
    // record-session-artifact.ts), so a callable stub cannot stand in for it.
    artifacts: actual.artifacts,
    eq: () => ({}),
    and: () => ({}),
    isNull: () => ({}),
    sql: {},
    drizzleSql: Object.assign(() => ({}), {
      raw: () => ({}),
      join: () => ({}),
    }),
    getWorkspaceMembership: async (_db: unknown, wsId: string | null) => {
      membershipCalls.push(wsId);
      return membership;
    },
    // Nobody here owns a space without a seat in it.
    ownsSpace: async () => false,
    ProjectRepository: class {},
    EventRepository: class {},
    ProfileResolutionService: class {},
    PropertyIndexService: class {},
    mergeEntities: async () => ({}),
    resolveMaterializedEntityWorkspaceId: async () => null,
    isDomainHomeWorkspace: async () => false,
    DOMAIN_INTO_NON_DOMAIN_HOME_MESSAGE: "domain-home",
  };
  return new Proxy(base, {
    get(target, key) {
      if (typeof key === "symbol" || key in target)
        return target[key as string];
      // `then` MUST stay undefined: a module namespace exposing a callable
      // `then` is treated as a thenable, so `await import(...)` never
      // resolves and the whole file hangs instead of failing.
      if (key === "then" || key === "__esModule") return undefined;
      const stub = (() => ({})) as unknown as Record<string, unknown>;
      stub.__table = String(key);
      return stub;
    },
    has: () => true,
  });
});

vi.mock("@synap/database/schema", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  ProposalStatus: { APPROVED: "approved", PENDING: "pending" },
}));

vi.mock("@synap/events", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  // Durable events: a door owes its fact in its write; not under test here.
  oweEvent: async () => ({
    id: "owed-1",
    at: new Date(),
    type: "x",
    duplicate: false,
  }),
  dispatchOwed: async () => 1,
}));

vi.mock("../../entities.js", () => ({
  entitiesRouter: {
    createCaller: (ctx: CallerCtx) => ({
      update: async (args: unknown) => {
        entityUpdateCalls.push({ ctx, args });
        return {};
      },
      delete: async () => ({}),
      create: async () => ({}),
    }),
  },
  mergeSystemData: (a: unknown, b: unknown) => ({
    ...(a as object),
    ...(b as object),
  }),
}));

vi.mock("../../projects.js", () => ({
  projectsRouter: {
    createCaller: (ctx: CallerCtx) => ({
      update: async (args: unknown) => {
        if (ctx.workspaceId && archivedLens.has(ctx.workspaceId)) {
          throw Object.assign(new Error("This workspace has been archived."), {
            code: "FORBIDDEN",
          });
        }
        projectUpdateCalls.push({ ctx, args });
        return {};
      },
      create: async () => ({}),
      setAutomationMembership: async (args: unknown) => {
        projectUpdateCalls.push({ ctx, args });
        return {};
      },
    }),
  },
}));

// W5c: `project/instantiate_from_playbook` replays through `startTrack`
// directly; its module pulls the access registry, which this file's total
// schema mock cannot satisfy. Not exercised here — stubbed at the seam.
vi.mock("../../../services/tracks/tracks-service.js", () => ({
  startTrack: async () => ({ status: "started" }),
}));

vi.mock("../../../services/proposals/reconcile-proposal-properties.js", () => ({
  reconcileApprovedProperties: async (a: { properties: unknown }) => ({
    properties: a.properties,
  }),
}));

vi.mock("../../../services/proposals/complete-knowledge-proposal.js", () => ({
  completeKnowledgeProposalProperties: async (p: unknown) => p,
}));

vi.mock("../../../utils/audit-log.js", () => ({ auditLog: async () => null }));

const { proposalExecRegistry } = await import("../execution-registry.js");
const { registerEntityExecutors } = await import("../executors/entity.js");
const { registerProjectExecutors } = await import("../executors/project.js");

registerEntityExecutors();
registerProjectExecutors();

const APPROVER = "human-approver";
const OTHER_MEMBER = "some-other-member";

const deps = {
  db: dbStub,
  emitProposalReviewed: () => {},
  reportProposalOutcome: () => {},
  stampProjectMembership: async () => {},
  resolveMessagingAccountForPlatform: async () => null,
} as unknown as ProposalExecutorDeps;

function runArgs(
  proposal: { workspaceId: string | null; data: unknown; targetId?: string },
  userId = APPROVER
): ProposalExecutorArgs {
  return {
    proposal: {
      id: "prop-1",
      targetType: "entity",
      targetId: proposal.targetId ?? "target-1",
      proposalType: "update",
      workspaceId: proposal.workspaceId,
      sessionId: null,
      projectId: null,
      agentUserId: null,
      sourceMessageId: null,
      data: proposal.data,
    },
    payload: null,
    userId,
    input: { proposalId: "prop-1" },
    ctx: {} as ProposalExecutorArgs["ctx"],
    deps,
  };
}

function executor(key: string) {
  const ref = proposalExecRegistry.resolveExact(key);
  if (!ref) throw new Error(`no executor registered for ${key}`);
  return ref;
}

beforeEach(() => {
  membership = undefined;
  membershipCalls = [];
  projectRow = undefined;
  selectRows = [];
  proposalUpdates.length = 0;
  entityUpdateCalls.length = 0;
  projectUpdateCalls.length = 0;
  archivedLens.clear();
});

describe("entity/update — pod-wide (NULL workspaceId) approval", () => {
  it("MATERIALIZES a pod-wide entity update instead of throwing FORBIDDEN", async () => {
    const result = await executor("entity/update").execute(
      runArgs({ workspaceId: null, data: { data: { id: "e-1", title: "T" } } })
    );

    expect(result).toEqual({ success: true });
    expect(entityUpdateCalls).toHaveLength(1);
    // Ran at POD scope, as the approver.
    expect(entityUpdateCalls[0].ctx).toMatchObject({
      userId: APPROVER,
      workspaceId: null,
      workspaceRole: "owner",
    });
    // The membership lookup that can never match NULL is not even attempted.
    expect(membershipCalls).toEqual([]);
    expect(proposalUpdates[0]).toMatchObject({
      status: "approved",
      reviewedBy: APPROVER,
    });
  });

  it("c-kind-convert: an approved KIND CHANGE reaches the write (it was dropped)", async () => {
    await executor("entity/update").execute(
      runArgs({
        workspaceId: null,
        data: { data: { id: "e-1", profileSlug: "decision" } },
      })
    );
    expect(entityUpdateCalls).toHaveLength(1);
    expect(entityUpdateCalls[0].args).toMatchObject({
      id: "e-1",
      profileSlug: "decision",
    });
  });

  it("workspace-scoped: UNCHANGED — verifies membership and carries its role", async () => {
    membership = { role: "editor" };

    await executor("entity/update").execute(
      runArgs({
        workspaceId: "ws-1",
        data: { data: { id: "e-1", title: "T" } },
      })
    );

    expect(membershipCalls).toEqual(["ws-1"]);
    expect(entityUpdateCalls[0].ctx).toMatchObject({
      userId: APPROVER,
      workspaceId: "ws-1",
      workspaceRole: "editor",
    });
  });

  it("workspace-scoped NEGATIVE: a non-member is still REJECTED and nothing is written", async () => {
    membership = undefined;

    await expect(
      executor("entity/update").execute(
        runArgs({ workspaceId: "ws-1", data: { data: { id: "e-1" } } })
      )
    ).rejects.toMatchObject({ code: "FORBIDDEN" });

    expect(entityUpdateCalls).toEqual([]);
    expect(proposalUpdates).toEqual([]);
  });
});

// Live 2026-10-20 (proposal 118fd1c2): moving a project's home OUT of its
// archived space into a live one failed on approval with "This workspace has
// been archived." — the replay ran under the ARCHIVED source as its lens. The
// target is still checked (live + writable) by `resolveProjectHomeChange`.
describe("project/update — moving the home OUT of an archived space", () => {
  it("a home move replays at pod scope, so an archived SOURCE does not block it", async () => {
    projectRow = {
      id: "p-1",
      workspaceId: "ws-archived",
      userId: OTHER_MEMBER,
    };
    membership = { role: "owner" };
    archivedLens.add("ws-archived");

    const result = await executor("project/update").execute(
      runArgs({
        workspaceId: "ws-archived",
        targetId: "p-1",
        data: { data: { id: "p-1", homeWorkspaceId: "ws-live" } },
      })
    );

    expect(result).toMatchObject({ success: true });
    expect(projectUpdateCalls).toHaveLength(1);
    expect(projectUpdateCalls[0].args).toMatchObject({
      id: "p-1",
      homeWorkspaceId: "ws-live",
    });
    // The approver writes in the space it leaves, and in the one it joins.
    expect(membershipCalls).toEqual(["ws-archived", "ws-live"]);
  });

  it("any OTHER update of a project homed in an archived space is still refused", async () => {
    projectRow = {
      id: "p-1",
      workspaceId: "ws-archived",
      userId: OTHER_MEMBER,
    };
    membership = { role: "owner" };
    archivedLens.add("ws-archived");

    await expect(
      executor("project/update").execute(
        runArgs({
          workspaceId: "ws-archived",
          targetId: "p-1",
          data: { data: { id: "p-1", name: "Renamed" } },
        })
      )
    ).rejects.toThrow(/archived/);
    expect(projectUpdateCalls).toEqual([]);
  });
});

describe("project/update — pod-personal (NULL workspaceId) approval", () => {
  it("MATERIALIZES a pod-personal project update for its own person", async () => {
    projectRow = { id: "p-1", workspaceId: null, userId: APPROVER };

    const result = await executor("project/update").execute(
      runArgs({
        workspaceId: null,
        targetId: "p-1",
        data: { data: { id: "p-1", name: "Renamed" } },
      })
    );

    expect(result).toMatchObject({ success: true });
    expect(projectUpdateCalls).toHaveLength(1);
    // Executes as the project's OWNER (ProjectRepository.update gates on
    // `projects.userId`) at pod scope — the same identity choice the
    // workspace path and `project/archive` already make.
    expect(projectUpdateCalls[0].ctx).toMatchObject({
      userId: APPROVER,
      workspaceId: undefined,
    });
    expect(membershipCalls).toEqual([]);
  });

  it("a person's own project, in no space, is nobody else's to change", async () => {
    projectRow = { id: "p-1", workspaceId: null, userId: OTHER_MEMBER };
    await expect(
      executor("project/update").execute(
        runArgs({
          workspaceId: null,
          targetId: "p-1",
          data: { data: { id: "p-1", name: "Renamed" } },
        })
      )
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(projectUpdateCalls).toEqual([]);
    expect(proposalUpdates).toEqual([]);
  });

  it("a member who only reads its space does not change it", async () => {
    projectRow = { id: "p-1", workspaceId: "ws-9", userId: OTHER_MEMBER };
    membership = { role: "viewer" };
    await expect(
      executor("project/update").execute(
        runArgs({
          workspaceId: "ws-9",
          targetId: "p-1",
          data: { data: { id: "p-1", name: "Renamed" } },
        })
      )
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(projectUpdateCalls).toEqual([]);
  });

  it("workspace-scoped: UNCHANGED — verifies membership on the PROJECT ROW's workspace", async () => {
    projectRow = { id: "p-1", workspaceId: "ws-9", userId: OTHER_MEMBER };
    membership = { role: "admin" };

    await executor("project/update").execute(
      runArgs({
        workspaceId: "ws-1",
        targetId: "p-1",
        data: { data: { id: "p-1", name: "Renamed" } },
      })
    );

    // The row's workspace, never the proposal's.
    expect(membershipCalls).toEqual(["ws-9"]);
    expect(projectUpdateCalls[0].ctx).toMatchObject({
      userId: OTHER_MEMBER,
      workspaceId: "ws-9",
    });
  });

  it("workspace-scoped NEGATIVE: a non-member is still REJECTED and nothing is written", async () => {
    projectRow = { id: "p-1", workspaceId: "ws-9", userId: OTHER_MEMBER };
    membership = undefined;

    await expect(
      executor("project/update").execute(
        runArgs({
          workspaceId: "ws-1",
          targetId: "p-1",
          data: { data: { id: "p-1", name: "Renamed" } },
        })
      )
    ).rejects.toMatchObject({ code: "FORBIDDEN" });

    expect(projectUpdateCalls).toEqual([]);
    expect(proposalUpdates).toEqual([]);
  });

  it("D6: an approved HOME change replays homeWorkspaceId (target re-checked by update)", async () => {
    projectRow = { id: "p-1", workspaceId: "ws-9", userId: OTHER_MEMBER };
    membership = { role: "admin" };

    await executor("project/update").execute(
      runArgs({
        workspaceId: "ws-9",
        targetId: "p-1",
        data: { data: { id: "p-1", homeWorkspaceId: "ws-market" } },
      })
    );

    expect(projectUpdateCalls).toHaveLength(1);
    expect(projectUpdateCalls[0].args).toEqual({
      id: "p-1",
      homeWorkspaceId: "ws-market",
    });
  });
});

/**
 * The executors no longer carry an authorization check for the pod-wide case —
 * by design (it was structurally incapable of admitting anyone). That is only
 * safe while the ONE predicate that IS pod-wide-aware runs first, in both
 * approve doors. Pin the ORDER in the source, so deleting or reordering the
 * gate fails here rather than silently making the executors the only gate.
 */
describe("the pod-wide authority gate runs BEFORE any executor dispatch", () => {
  const ROUTER = readFileSync(
    path.resolve(
      path.dirname(fileURLToPath(import.meta.url)),
      "../../proposals.ts"
    ),
    "utf-8"
  );

  it("approve: computeCanReviewApproval precedes applyProposalApproval", () => {
    // Within the `approve` procedure, and blind to the statement around each
    // call (the apply was `return await …` until #365 made it
    // `const approved = await …`): the ORDER of the two calls is the invariant.
    // That a refused gate never reaches the apply is pinned behaviourally in
    // approve-acting-agent-floor.test.ts.
    const start = ROUTER.indexOf("\n  approve: protectedProcedure");
    const end = ROUTER.indexOf("\n  revise: protectedProcedure", start);
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    const approve = ROUTER.slice(start, end);
    const gate = approve.indexOf("await computeCanReviewApproval(");
    const apply = approve.indexOf("await applyProposalApproval(");
    expect(gate).toBeGreaterThan(-1);
    expect(apply).toBeGreaterThan(-1);
    expect(gate).toBeLessThan(apply);
  });

  it("BOTH approve doors dispatch only through applyProposalApproval", () => {
    expect(ROUTER.match(/await applyProposalApproval\(/g)?.length).toBe(2);
    // FOUR shared-ladder call sites, raised from 3 on 2026-09-07 when `revert`
    // was converted. It had inlined its OWN copy —
    // `canReviewProposal({..., isOwner: proposalData?.sourceId === userId})`
    // wrapped in `if (proposal.workspaceId)` — which meant no agent-class floor
    // (data.sourceId IS the acting agent on the dev-approval / stage-gate doors)
    // and NO authority check at all for pod-wide proposals. Hub REST had blocked
    // agents on revert all along; tRPC had not.
    //
    // ⚠️ This number may only go UP by CONVERSION, never by a new inline ladder.
    // If it rises, confirm the new call site replaced a hand-rolled copy; if it
    // falls, a door has stopped using the shared gate — investigate, do not
    // simply re-pin. The four are: approve, revise, batchApprove, revert.
    // SIX since 2026-10-29 (decision fa6c8833): `repairOptions` and `repair`
    // are NEW doors that read the SAME shared ladder, not inline copies.
    // SEVEN since 2026-12-06 (pod health W2, backend#1618): `revertItem`
    // undoes ONE item of a cleanup pack with the reviewer's authority, so it
    // asks the SAME shared ladder `revert` asks (purpose "approve", the
    // agent-class floor) — a new door on the shared gate, not an inline copy.
    expect(ROUTER.match(/await computeCanReviewApproval\(/g)?.length).toBe(7);
    // Non-vacuity: a renamed helper would make BOTH counts zero and the
    // assertions above trivially unsatisfiable rather than silently true.
    expect(ROUTER.length).toBeGreaterThan(1000);
  });
});
