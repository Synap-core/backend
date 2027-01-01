/**
 * proposals.revert — planner unit tests
 *
 * Exercises the PURE inverse-planner (`planProposalRevert`) that decides, from a
 * proposal's own stored data, whether a revert is supported and what rows to
 * delete. This is the fail-loud gate: update/delete proposals (no before-state)
 * and creates with no recorded ids must be `unsupported`.
 *
 * Pure logic only — no DB. The heavy router (entity/relation/document callers)
 * is mocked away so importing the module under test stays cheap & deterministic.
 */

import { describe, it, expect, vi } from "vitest";

// proposals.ts imports many DB-backed routers at module load. Stub the ones that
// would otherwise pull in postgres/storage so the pure planner is importable in
// isolation. The planner itself touches none of these.
vi.mock("../services/proposals/record-gate.js", (importOriginal) =>
  import("../__tests__/open-record-gate.js").then((m) =>
    m.openRecordGate(importOriginal)
  )
);
vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@synap/database")>();
  return {
    ...actual,
    db: {
      // The proposal door's one statement (`WITH … UPDATE`).
      $with: () => ({ as: () => ({}) }),
      with() {
        return this;
      },
      query: {
        proposals: { findFirst: vi.fn() },
        entities: { findFirst: vi.fn() },
        // `revert` now routes through the SHARED `computeCanReviewApproval`
        // ladder rather than a fourth inline copy, so it reaches `isPodAdmin`
        // (utils/workspace-role.ts), which reads both of these. Without them the
        // door dies with "Cannot read properties of undefined (reading
        // 'findFirst')" — a total `vi.mock` that stops covering what the module
        // under test actually calls.
        //
        // `undefined` from the workspaces lookup makes `isPodAdmin` return
        // false, which is the correct default for these fixtures: they assert
        // revert BEHAVIOUR for an authorized workspace member, not pod-admin
        // escalation. Authority itself is covered by
        // `routers/proposals/__tests__/agent-self-approval-floor.test.ts`.
        workspaces: { findFirst: vi.fn().mockResolvedValue(undefined) },
        workspaceMembers: { findFirst: vi.fn().mockResolvedValue(undefined) },
        users: { findFirst: vi.fn().mockResolvedValue(undefined) },
      },
      select: vi.fn(),
      update: vi.fn(),
      insert: vi.fn(),
      delete: vi.fn(),
      transaction: vi.fn(async (fn: (tx: unknown) => unknown) =>
        fn({
          // The proposal door's one statement (`WITH … UPDATE`).
          $with: () => ({ as: () => ({}) }),
          with() {
            return this;
          },
          query: { entities: { findFirst: vi.fn() } },
          select: vi.fn(),
          update: vi.fn(),
          insert: vi.fn(),
          delete: vi.fn(),
        })
      ),
    },
    getWorkspaceMembership: vi.fn().mockResolvedValue({ role: "admin" }),
    mergeEntities: vi.fn(),
    unmergeEntities: vi.fn(),
    // Keep real assertUnmergeable so planProposalRevert full-unmerge gate works.
    PropertyIndexService: class {
      reindexEntity = vi.fn();
    },
  };
});
vi.mock("@synap/database/schema", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@synap/database/schema")>();
  return {
    ...actual,
    // Keep real table symbols so access/registry can register visibility rules
    // when proposals.ts loads; only override status enums if needed.
    ProposalStatus: {
      PENDING: "pending",
      APPROVED: "approved",
      REJECTED: "rejected",
      AUTO_APPROVED: "auto_approved",
      REVERTED: "reverted",
    },
  };
});
vi.mock("@synap/storage", () => ({ storage: {} }));
// The door owes its facts (`oweEvent`) and delivers them (`dispatchOwed`);
// both are captured here (the db is a fake, so the real door cannot run).
const { oweEventSpy } = vi.hoisted(() => ({
  oweEventSpy: vi.fn(
    async (_tx: unknown, f: { subjectType: string; action: string }) => ({
      id: "owed-1",
      at: new Date(),
      type: `${f.subjectType}.${f.action}.completed`,
      duplicate: false,
    })
  ),
}));
vi.mock("@synap/events", () => ({
  oweEvent: oweEventSpy,
  dispatchOwed: vi.fn(async () => 1),
}));
vi.mock("./channels.js", () => ({ channelsRouter: {} }));
// Shared spy on the entity delete caller so a test can assert whether the
// revert inverse was (or was NOT) attempted.
const { entityDeleteSpy } = vi.hoisted(() => ({ entityDeleteSpy: vi.fn() }));
vi.mock("./entities.js", () => ({
  entitiesRouter: { createCaller: () => ({ delete: entityDeleteSpy }) },
}));
vi.mock("./relations.js", () => ({
  relationsRouter: { createCaller: () => ({ delete: vi.fn() }) },
}));
vi.mock("./documents.js", () => ({
  documentsRouter: { createCaller: () => ({ delete: vi.fn() }) },
}));
vi.mock("../utils/audit-log.js", () => ({ auditLog: vi.fn() }));
vi.mock("../utils/split-brain-service.js", () => ({
  isPodReadOnly: vi.fn().mockResolvedValue(false),
}));
vi.mock("../utils/event-backed-proposal.js", () => ({
  createEventBackedProposal: vi.fn(),
}));
vi.mock("../utils/materialize-composite.js", () => ({
  materializeCompositeGraph: vi.fn(),
}));
// The inverse of a create now runs through the one undo engine
// (`revertProposalCreations` → `safeRevert`), which this DB-free suite cannot
// execute — its behaviour is pinned on real Postgres in
// `services/reversibility/__tests__/run-revert.pglite.test.ts`. Here it is a
// spy that reports every planned row undone, so these tests keep asserting
// what they own: reopen vs terminal status, and that a stranded REVERTED
// proposal never re-runs the inverse.
const { revertCreationsSpy } = vi.hoisted(() => ({
  revertCreationsSpy: vi.fn(
    async ({
      plan,
    }: {
      plan: { entityIds: string[]; relationIds: string[] };
    }) => ({
      undone: { entityIds: plan.entityIds, relationIds: plan.relationIds },
      skipped: [],
      remaining: { entityIds: [], relationIds: [] },
    })
  ),
}));
vi.mock(
  "../services/proposals/revert-creations.js",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("../services/proposals/revert-creations.js")
    >()),
    revertProposalCreations: revertCreationsSpy,
  })
);
vi.mock("../utils/intelligence-routing.js", () => ({
  getDefaultActiveService: vi.fn(),
}));
vi.mock("../utils/chat-realtime-broadcast.js", () => ({
  emitChatEvent: vi.fn(),
}));
vi.mock("@synap-core/core", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  createLogger: () => ({
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  }),
}));

import { db } from "@synap/database";
import { proposalsRouter } from "./proposals.js";
import { planProposalRevert, buildProposalChanges } from "./proposals.js";

describe("planProposalRevert", () => {
  it("revert of a single-entity create soft-deletes the created entity (from materialized)", () => {
    const plan = planProposalRevert({
      status: "approved",
      targetType: "entity",
      targetId: "00000000-0000-0000-0000-0000000000aa", // proposal target (a placeholder)
      proposalType: "create",
      data: {
        materialized: { entityIds: ["11111111-1111-1111-1111-111111111111"] },
      },
    });
    expect(plan.kind).toBe("delete-creations");
    if (plan.kind === "delete-creations") {
      expect(plan.entityIds).toEqual(["11111111-1111-1111-1111-111111111111"]);
      expect(plan.relationIds).toEqual([]);
      expect(plan.documentIds).toEqual([]);
    }
  });

  it("revert of a composite create deletes every materialized entity id", () => {
    const plan = planProposalRevert({
      status: "approved",
      targetType: "entity",
      targetId: "t-0",
      proposalType: "create_composite",
      data: {
        operations: [
          { op: "create_entity", profileSlug: "question", title: "Q" },
          { op: "create_entity", profileSlug: "note", title: "N" },
          {
            op: "create_relation",
            type: "answers",
            sourceRef: "$op1",
            targetRef: "$op0",
          },
        ],
        materialized: {
          entityIds: ["aaa", "bbb"],
          relationIds: ["rel-1"],
        },
      },
    });
    expect(plan.kind).toBe("delete-creations");
    if (plan.kind === "delete-creations") {
      expect(plan.entityIds).toEqual(["aaa", "bbb"]);
      expect(plan.relationIds).toEqual(["rel-1"]);
    }
  });

  it("falls back to targetId for a generic create with no materialized record", () => {
    const plan = planProposalRevert({
      status: "auto_approved",
      targetType: "entity",
      targetId: "22222222-2222-2222-2222-222222222222",
      proposalType: "create",
      data: {
        requestId: "r1",
        targetType: "entity",
        changeType: "create",
        data: { id: "22222222-2222-2222-2222-222222222222" },
      },
    });
    expect(plan.kind).toBe("delete-creations");
    if (plan.kind === "delete-creations") {
      expect(plan.entityIds).toEqual(["22222222-2222-2222-2222-222222222222"]);
    }
  });

  it("FAILS LOUD on an update proposal (no before-snapshot)", () => {
    const plan = planProposalRevert({
      status: "approved",
      targetType: "entity",
      targetId: "33333333-3333-3333-3333-333333333333",
      proposalType: "update",
      data: {
        requestId: "r2",
        targetType: "entity",
        changeType: "update",
        data: { id: "33333333-3333-3333-3333-333333333333", title: "new" },
      },
    });
    expect(plan.kind).toBe("unsupported");
    if (plan.kind === "unsupported") {
      expect(plan.reason).toMatch(/before-snapshot/i);
    }
  });

  it("plans a restore for an entity delete proposal (entity deletes are soft-deletes)", () => {
    const plan = planProposalRevert({
      status: "approved",
      targetType: "entity",
      targetId: "44444444-4444-4444-4444-444444444444",
      proposalType: "delete",
      data: {
        requestId: "r3",
        targetType: "entity",
        changeType: "delete",
        data: { id: "44444444-4444-4444-4444-444444444444" },
      },
    });
    expect(plan).toEqual({
      kind: "restore-delete",
      entityId: "44444444-4444-4444-4444-444444444444",
    });
  });

  it("FAILS LOUD on a non-entity delete proposal (relation/document deletes are hard deletes)", () => {
    const plan = planProposalRevert({
      status: "approved",
      targetType: "relation",
      targetId: "66666666-6666-6666-6666-666666666666",
      proposalType: "delete",
      data: {
        requestId: "r5",
        targetType: "relation",
        changeType: "delete",
        data: { id: "66666666-6666-6666-6666-666666666666" },
      },
    });
    expect(plan.kind).toBe("unsupported");
    if (plan.kind === "unsupported") {
      expect(plan.reason).toMatch(/delete/i);
    }
  });

  it("FAILS LOUD on a create with no created ids and no recoverable target", () => {
    const plan = planProposalRevert({
      status: "approved",
      targetType: "relation", // not entity/document → no targetId fallback
      targetId: "55555555-5555-5555-5555-555555555555",
      proposalType: "create",
      data: { requestId: "r4", targetType: "relation", changeType: "create" },
    });
    expect(plan.kind).toBe("unsupported");
  });

  it("merge with legacy stamp (only loserId) → restore-delete that id", () => {
    const loserId = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
    const plan = planProposalRevert({
      status: "approved",
      targetType: "entity",
      targetId: "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb", // winner
      proposalType: "merge",
      data: {
        // Prefer approve stamp path: only materialized.merge.loserId (no top-level)
        materialized: { merge: { loserId } },
      },
    });
    expect(plan).toEqual({
      kind: "restore-delete",
      entityId: loserId,
    });
  });

  it("merge with full invertibility stamp + snapshot → unmerge plan", () => {
    const winnerId = "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb";
    const loserId = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
    const plan = planProposalRevert({
      status: "approved",
      targetType: "entity",
      targetId: winnerId,
      proposalType: "merge",
      data: {
        winnerId,
        loserId,
        previousWinnerSnapshot: {
          title: "Winner",
          properties: { email: "a@x.com" },
          documentId: null,
        },
        previousLoserSnapshot: {
          title: "Loser",
          properties: { email: "b@x.com" },
        },
        materialized: {
          merge: {
            winnerId,
            loserId,
            movedSignalIds: ["sig-1"],
            movedExternalLinkIds: [],
            movedFacetIds: [],
            rewiredRelations: [
              {
                id: "rel-1",
                previousSourceEntityId: loserId,
                previousTargetEntityId: "cccccccc-cccc-cccc-cccc-cccccccccccc",
              },
            ],
            documentMoved: false,
          },
        },
      },
    });
    expect(plan).toEqual({
      kind: "unmerge",
      winnerId,
      loserId,
    });
  });

  it("merge with incomplete stamp (no rewiredRelations) falls back to restore-delete", () => {
    const winnerId = "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb";
    const loserId = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
    const plan = planProposalRevert({
      status: "approved",
      targetType: "entity",
      targetId: winnerId,
      proposalType: "merge",
      data: {
        previousWinnerSnapshot: { title: "W", properties: {} },
        materialized: {
          merge: {
            winnerId,
            loserId,
            // legacy bare ids only — assertUnmergeable rejects
            rewiredRelationIds: ["rel-1"],
            documentMoved: true,
          },
        },
      },
    });
    expect(plan).toEqual({
      kind: "restore-delete",
      entityId: loserId,
    });
  });

  it("FAILS LOUD on merge without loserId stamp", () => {
    const plan = planProposalRevert({
      status: "approved",
      targetType: "entity",
      targetId: "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb",
      proposalType: "merge",
      data: {
        winnerId: "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb",
        // no top-level loserId and no materialized.merge.loserId
        materialized: {},
      },
    });
    expect(plan.kind).toBe("unsupported");
    if (plan.kind === "unsupported") {
      expect(plan.reason).toMatch(/loserId|stamp/i);
    }
  });
});

describe("proposalsRouter.revert — restoring an approved delete proposal", () => {
  const entityId = "77777777-7777-7777-7777-777777777777";
  const proposalId = "88888888-8888-8888-8888-888888888888";

  function makeUpdateChain(returningRows: Array<{ id: string }>) {
    // `db.update(...).set(...).where(...)` is awaited directly by the entity
    // restore (no `.returning()` call); the proposal status flip additionally
    // calls `.returning()`. A promise with a `.returning()` property satisfies
    // both call shapes with one mock.
    const whereResult = Promise.resolve(undefined) as Promise<unknown> & {
      returning: () => Promise<Array<{ id: string }>>;
    };
    whereResult.returning = vi.fn().mockResolvedValue(returningRows);
    return { set: vi.fn(() => ({ where: vi.fn(() => whereResult) })) };
  }

  function setUpMocks(entityDeletedAt: Date | null) {
    (db as any).query.proposals.findFirst = vi.fn().mockResolvedValue({
      id: proposalId,
      status: "approved",
      targetType: "entity",
      targetId: entityId,
      proposalType: "delete",
      // NOT NULL on the row; the revert write compare-and-sets on it.
      updatedAt: new Date("2026-09-13T08:00:00.000Z"),
      // Pod-wide; `sourceId` authorizes the caller as the proposal's owner —
      // the shared ladder's pod-wide branch (owner or pod-admin). Revert no
      // longer skips the check for pod-wide proposals.
      workspaceId: null,
      // Who filed it, and whose it is, as the filing door records them: a
      // change to their own record in no space is theirs.
      createdBy: "user-1",
      subjectUserId: null,
      data: {
        actsWithAccountOf: "user-1",
        sourceId: "user-1",
        requestId: "r-revert-1",
        targetType: "entity",
        changeType: "delete",
        data: { id: entityId },
      },
    });
    (db as any).select = vi.fn(() => ({
      from: vi.fn(() => ({
        where: vi.fn(() => ({
          limit: vi
            .fn()
            .mockResolvedValue([{ id: entityId, deletedAt: entityDeletedAt }]),
        })),
      })),
    }));
    (db as any).update = vi.fn(() => makeUpdateChain([{ id: proposalId }]));
    // The entity restore runs in its own transaction (it owes its fact
    // there): its writes go through the same `db.update` spy.
    (db as any).transaction = vi.fn(async (fn: (tx: unknown) => unknown) =>
      fn({ update: (...a: unknown[]) => (db as any).update(...a) })
    );
    oweEventSpy.mockClear();
  }

  it("clears deletedAt on the target entity and flips the proposal to reverted", async () => {
    setUpMocks(new Date("2026-01-01T00:00:00Z"));

    const caller = proposalsRouter.createCaller({
      authenticated: true,
      userId: "user-1",
    } as any);

    const result = await caller.revert({ proposalId });

    expect(result.success).toBe(true);
    expect((result as any).restoredEntityId).toBe(entityId);

    // The entity restore is the FIRST db.update call; the proposal status
    // flip is the second.
    const updateCalls = (db.update as unknown as { mock: { calls: unknown[] } })
      .mock.calls;
    expect(updateCalls.length).toBe(2);
    const restoreSetCalls = (
      (db.update as any).mock.results[0].value.set as {
        mock: { calls: unknown[][] };
      }
    ).mock.calls;
    expect(restoreSetCalls[0]?.[0]).toMatchObject({ deletedAt: null });
    // The restore owed its fact in its own transaction (durable events W-d1).
    expect(oweEventSpy).toHaveBeenCalledTimes(1);
    expect(oweEventSpy.mock.calls[0]?.[1]).toMatchObject({
      subjectType: "entity",
      action: "restore",
      subjectId: entityId,
      delivery: "full",
    });
  });

  it("is idempotent when the entity was already restored (deletedAt already null)", async () => {
    setUpMocks(null);

    const caller = proposalsRouter.createCaller({
      authenticated: true,
      userId: "user-1",
    } as any);

    const result = await caller.revert({ proposalId });

    expect(result.success).toBe(true);
    expect((result as any).restoredEntityId).toBe(entityId);
    // Only the proposal status flip should call db.update — no redundant
    // entity write when deletedAt is already null.
    expect((db.update as any).mock.calls.length).toBe(1);
    // ...and nothing restored, so no fact is owed.
    expect(oweEventSpy).not.toHaveBeenCalled();
  });

  it("fails loud when the entity row no longer exists (permanently purged)", async () => {
    setUpMocks(new Date());
    (db as any).select = vi.fn(() => ({
      from: vi.fn(() => ({
        where: vi.fn(() => ({
          limit: vi.fn().mockResolvedValue([]), // row gone — hard-purged
        })),
      })),
    }));

    const caller = proposalsRouter.createCaller({
      authenticated: true,
      userId: "user-1",
    } as any);

    await expect(caller.revert({ proposalId })).rejects.toThrow(/purged/i);
  });
});

describe("proposalsRouter.revert — reopen (re-propose) vs terminal revert", () => {
  const proposalId = "99999999-9999-9999-9999-999999999999";
  const entityId = "a1111111-1111-1111-1111-111111111111";

  // Capture the LAST db.update(...).set(...) payload (the status flip) while
  // satisfying `.where().returning()` with a resolved winning row.
  function captureFlip() {
    const setSpy = vi.fn(() => ({
      where: vi.fn(() => {
        const p = Promise.resolve(undefined) as Promise<unknown> & {
          returning: () => Promise<Array<{ id: string }>>;
        };
        p.returning = vi.fn().mockResolvedValue([{ id: proposalId }]);
        return p;
      }),
    }));
    (db as any).update = vi.fn(() => ({ set: setSpy }));
    return setSpy;
  }

  function setUpCompositeCreate() {
    (db as any).query.proposals.findFirst = vi.fn().mockResolvedValue({
      id: proposalId,
      status: "approved",
      targetType: "entity",
      targetId: "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa",
      proposalType: "create_composite",
      // NOT NULL on the row; the revert write compare-and-sets on it.
      updatedAt: new Date("2026-09-13T08:00:00.000Z"),
      // Pod-wide. This used to SKIP the authority check entirely — the comment
      // here read "pod-wide → skips the workspace policy check", which recorded
      // the hole as if it were the design. `revert` now runs the shared ladder,
      // whose pod-wide branch narrows to owner-or-pod-admin, so the fixture
      // authorizes the caller HONESTLY: `sourceId` is the caller, i.e. they own
      // the proposal they are reverting.
      workspaceId: null,
      // Who filed it, and whose it is, as the filing door records them: a
      // change to their own record in no space is theirs.
      createdBy: "user-1",
      subjectUserId: null,
      data: {
        actsWithAccountOf: "user-1",
        sourceId: "user-1",
        operations: [{ op: "create_entity", profileSlug: "note", title: "N" }],
        materialized: { entityIds: [entityId] },
      },
    });
  }

  it("reopen:true → created entity soft-deleted, status PENDING, data (operations) intact", async () => {
    setUpCompositeCreate();
    const setSpy = captureFlip();

    const caller = proposalsRouter.createCaller({
      authenticated: true,
      userId: "user-1",
    } as any);

    const result = await caller.revert({ proposalId, reopen: true });

    expect(result.success).toBe(true);
    expect((result as any).reopened).toBe(true);
    // The materialized create was undone (soft-deleted via the canonical router).
    expect((result as any).reverted.entityIds).toContain(entityId);

    // The status flip returns the proposal to PENDING (re-listable), clears the
    // review stamp, and PRESERVES the payload so re-accept re-materializes.
    const flip = (setSpy.mock.calls.at(-1) as unknown[])[0] as any;
    expect(flip.status).toBe("pending");
    expect(flip.reviewedAt).toBeNull();
    expect(flip.data.operations).toBeDefined();
    expect(flip.data.revertedBy).toBe("user-1"); // audit stamp kept
  });

  it("no reopen → status REVERTED (unchanged terminal behavior)", async () => {
    setUpCompositeCreate();
    const setSpy = captureFlip();

    const caller = proposalsRouter.createCaller({
      authenticated: true,
      userId: "user-1",
    } as any);

    const result = await caller.revert({ proposalId });

    expect(result.success).toBe(true);
    expect((result as any).reopened).toBeUndefined();
    const flip = (setSpy.mock.calls.at(-1) as unknown[])[0] as any;
    expect(flip.status).toBe("reverted");
  });

  // A proposal already stranded in the TERMINAL `reverted` status (e.g. reverted
  // under the OLD backend) — the entities are already un-materialized.
  function setUpAlreadyReverted() {
    (db as any).query.proposals.findFirst = vi.fn().mockResolvedValue({
      id: proposalId,
      status: "reverted",
      targetType: "entity",
      targetId: "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa",
      proposalType: "create_composite",
      // Pod-wide. This used to SKIP the authority check entirely — the comment
      // here read "pod-wide → skips the workspace policy check", which recorded
      // the hole as if it were the design. `revert` now runs the shared ladder,
      // whose pod-wide branch narrows to owner-or-pod-admin, so the fixture
      // authorizes the caller HONESTLY: `sourceId` is the caller, i.e. they own
      // the proposal they are reverting.
      workspaceId: null,
      // Who filed it, and whose it is, as the filing door records them: a
      // change to their own record in no space is theirs.
      createdBy: "user-1",
      subjectUserId: null,
      data: {
        actsWithAccountOf: "user-1",
        sourceId: "user-1",
        operations: [{ op: "create_entity", profileSlug: "note", title: "N" }],
        materialized: { entityIds: [entityId] },
        revertedBy: "user-1",
        revertedAt: "2026-01-01T00:00:00Z",
      },
    });
  }

  it("REVERTED + reopen:true → status PENDING, operations intact (only undo stamps cleared), NO second inverse attempted", async () => {
    setUpAlreadyReverted();
    const setSpy = captureFlip();
    entityDeleteSpy.mockClear();
    revertCreationsSpy.mockClear();

    const caller = proposalsRouter.createCaller({
      authenticated: true,
      userId: "user-1",
    } as any);

    const result = await caller.revert({ proposalId, reopen: true });

    expect(result.success).toBe(true);
    expect((result as any).reopened).toBe(true);
    // No `reverted` inverse payload — nothing was re-deleted.
    expect((result as any).reverted).toBeUndefined();

    // The inverse must NOT be re-run — the created entity is already gone.
    expect(revertCreationsSpy).not.toHaveBeenCalled();
    expect(entityDeleteSpy).not.toHaveBeenCalled();

    // Exactly one write: the status flip back to PENDING. It clears the review
    // stamp and leaves `data` untouched (operations preserved for re-accept).
    expect((db.update as any).mock.calls.length).toBe(1);
    const flip = (setSpy.mock.calls.at(-1) as unknown[])[0] as any;
    expect(flip.status).toBe("pending");
    expect(flip.reviewedAt).toBeNull();
    expect(flip.reviewedBy).toBeNull();
    // `data` is touched ONLY to clear the stale entity-update stamps
    // (`materialized.propertyDiffs`), in SQL, so a re-approval stamps fresh;
    // the stored operations are never rewritten from a JS copy.
    expect(flip.data).toBeDefined();
    const dataSql = (
      flip.data as { queryChunks: Array<{ value?: string[] }> }
    ).queryChunks
      .flatMap((chunk) => chunk?.value ?? [])
      .join("");
    expect(dataSql).toContain("materialized,propertyDiffs");
    expect(dataSql).toContain("jsonb_set");
  });

  it("REVERTED + plain revert({}) → still rejected (nothing left to invert)", async () => {
    setUpAlreadyReverted();
    captureFlip();
    entityDeleteSpy.mockClear();
    revertCreationsSpy.mockClear();

    const caller = proposalsRouter.createCaller({
      authenticated: true,
      userId: "user-1",
    } as any);

    await expect(caller.revert({ proposalId })).rejects.toThrow(
      /approved or auto-approved/i
    );
    // No inverse and no status write on the rejected path.
    expect(revertCreationsSpy).not.toHaveBeenCalled();
    expect(entityDeleteSpy).not.toHaveBeenCalled();
    expect((db.update as any).mock.calls.length).toBe(0);
  });
});

describe("buildProposalChanges — generic non-entity fallback", () => {
  it("flat property_def create payload yields one change per non-infra field", () => {
    const changes = buildProposalChanges(
      {
        slug: "budget",
        valueType: "number",
        constraints: { min: 0 },
        overlay: false,
        required: true,
        displayOrder: 3,
        // infra keys that must be filtered out
        workspaceId: "ws-1",
        correlationId: "corr-1",
        source: "intelligence",
      },
      "create"
    );

    expect(changes.length).toBeGreaterThan(0);
    const paths = changes.map((c) => c.path);
    // Meaningful, un-prefixed (NO "properties.") field paths surface…
    expect(paths).toContain("slug");
    expect(paths).toContain("valueType");
    expect(paths).toContain("required");
    // …and infra keys never leak as change rows.
    expect(paths).not.toContain("workspaceId");
    expect(paths).not.toContain("correlationId");
    expect(paths).not.toContain("source");

    const valueTypeChange = changes.find((c) => c.path === "valueType");
    expect(valueTypeChange?.after).toBe("number");
    expect(valueTypeChange?.operation).toBe("create");
  });

  it("entity create payload is unchanged by the fallback (only entity-shape + properties)", () => {
    const changes = buildProposalChanges(
      {
        title: "My Task",
        profileSlug: "task",
        properties: { status: "todo", priority: "high" },
      },
      "create"
    );
    const paths = changes.map((c) => c.path);
    // Entity path populates changes → the generic fallback never fires.
    expect(paths).toContain("title");
    expect(paths).toContain("profileSlug");
    expect(paths).toContain("properties.status");
    expect(paths).toContain("properties.priority");
    // No un-prefixed property leakage from the fallback.
    expect(paths).not.toContain("status");
    expect(paths).not.toContain("priority");
  });
});
