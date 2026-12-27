import { describe, it, expect, vi, beforeEach } from "vitest";

/**
 * The AUTO-APPROVED half of the honest-deliverable rule.
 *
 * `apply-approval.ts` stamps a session's `expectedOutputs[].status = "done"`
 * when a human approves a pending session proposal. Auto-approve is the other
 * approval path — a governance rule standing in for the click — and it minted a
 * session (the P1 provenance hoist) but never stamped, so every deliverable
 * produced by an auto-approved agent write stayed `pending` forever.
 *
 * These drive the REAL `satisfyExpectedOutputs` (not a spy on it) through a
 * transaction-shaped mock, so what is asserted is the row that would be written
 * — status + lineage — not merely that a function was called.
 *
 * DB-free — every I/O module is mocked.
 */

const {
  mockDbInsert,
  mockDbSelect,
  mockValues,
  mockReturning,
  mockGov,
  mockVerifyPermission,
  sessionRow,
  governanceRow,
  updatedSets,
  mockTxUpdate,
  mockFindFirst,
} = vi.hoisted(() => ({
  mockDbInsert: vi.fn(),
  mockDbSelect: vi.fn(),
  mockValues: vi.fn(),
  mockReturning: vi.fn(),
  mockGov: vi.fn(),
  mockVerifyPermission: vi.fn().mockResolvedValue({ allowed: true }),
  // The session row `satisfyExpectedOutputs` locks FOR UPDATE.
  sessionRow: { current: [] as unknown[] },
  // The session row the GATE reads (`loadSessionGovernanceContext`) to derive
  // force-propose governance and the slot claim. A different read from the
  // locked one above, so it is mocked separately on purpose.
  governanceRow: { current: undefined as unknown },
  mockFindFirst: vi.fn(),
  // Everything the door writes back, in order.
  updatedSets: [] as Record<string, unknown>[],
  mockTxUpdate: vi.fn(),
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@synap/database")>();

  mockReturning.mockResolvedValue([{ id: "receipt-1" }]);
  mockValues.mockReturnValue({ returning: mockReturning });
  mockDbInsert.mockImplementation(() => ({ values: mockValues }));
  mockDbSelect.mockImplementation(() => {
    const b: Record<string, unknown> = {
      from: vi.fn(() => b),
      where: vi.fn(() => b),
      orderBy: vi.fn(() => b),
      limit: vi.fn().mockResolvedValue([]),
      then: (res: (v: unknown) => unknown, rej: (e: unknown) => unknown) =>
        Promise.resolve([]).then(res, rej),
    };
    return b;
  });

  // A transaction whose `select(...).from(...).where(...).for("update")`
  // resolves the session row, and whose `update(...).set(...)` records the
  // write. That is the whole surface `satisfyExpectedOutputs` touches.
  const tx = {
    insert: mockDbInsert,
    select: () => {
      const b: Record<string, unknown> = {
        from: () => b,
        where: () => b,
        for: () => Promise.resolve(sessionRow.current),
      };
      return b;
    },
    update: mockTxUpdate,
  };

  mockTxUpdate.mockImplementation(() => ({
    set: (patch: Record<string, unknown>) => {
      updatedSets.push(patch);
      return { where: () => Promise.resolve(undefined) };
    },
  }));

  return {
    ...actual,
    db: {
      insert: mockDbInsert,
      select: mockDbSelect,
      transaction: vi.fn(async (cb: (t: unknown) => unknown) => cb(tx)),
      query: {
        focusSessions: { findFirst: mockFindFirst },
      },
    },
    insertPendingProposal: vi.fn(),
    resolveAgentProposalSessionOnce: vi.fn().mockResolvedValue(null),
    resolveOrCreateAgentProposalSession: vi.fn().mockResolvedValue(null),
    deriveAgentProposalSessionGoal: vi.fn(() => "goal"),
    deriveProposalProjectId: vi.fn(
      async (i: { projectId?: string | null }) => i.projectId ?? null
    ),
    findExistingPendingDuplicate: vi.fn().mockResolvedValue(null),
    verifyPermission: mockVerifyPermission,
    ProfileResolutionService: class {
      resolveProfile = vi.fn().mockResolvedValue({ id: "p-1", slug: "task" });
    },
  };
});

vi.mock("@synap/database/agent-governance", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  resolveAgentGovernanceDecision: mockGov,
  resolveGovernanceRule: vi.fn().mockResolvedValue(null),
}));

vi.mock("@synap/jobs", () => ({
  broadcastNotification: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("@synap/events", () => ({
  recordLogOnly: async () => ({ id: "event-1", at: new Date() }),
  emitSideEffects: vi.fn(),
}));
vi.mock("../notifications/NotificationService.js", () => ({
  NotificationService: { fromProposal: vi.fn().mockResolvedValue(undefined) },
}));

import { checkPermissionOrPropose as strict } from "./permission-check.js";
import type { PermissionCheckOpts } from "./permission-check.js";

type OffVocabularyOpts = Omit<PermissionCheckOpts, "subjectType" | "action"> & {
  subjectType: string;
  action: string;
};
const checkPermissionOrPropose = (opts: OffVocabularyOpts) =>
  strict(opts as unknown as PermissionCheckOpts);

const SESSION = "22222222-2222-2222-2222-222222222222";

const OPTS = {
  userId: "user-abc",
  agentUserId: "agent-7",
  workspaceId: "ws-123",
  subjectType: "document",
  action: "create",
  source: "ai" as const,
  data: { id: "doc-xyz", title: "Spec" },
  sessionId: SESSION,
};

const openSessionWith = (outputs: unknown[]) => [
  { expectedOutputs: outputs, status: "active", closedAt: null },
];

/** What the gate's own session read returns — metadata + the declared slots. */
const declares = (outputs: unknown[]) => ({
  metadata: null,
  expectedOutputs: outputs,
});

/** The receipt row the gate inserted, as the mock captured it. */
const receiptData = () =>
  (
    mockValues.mock.calls[0]?.[0] as
      { data: Record<string, unknown> } | undefined
  )?.data;

describe("auto-approve satisfies the session's expected outputs", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    updatedSets.length = 0;
    sessionRow.current = [];
    governanceRow.current = undefined;
    mockFindFirst.mockImplementation(async () => governanceRow.current);
    mockReturning.mockResolvedValue([{ id: "receipt-1" }]);
    mockValues.mockReturnValue({ returning: mockReturning });
    mockDbInsert.mockImplementation(() => ({ values: mockValues }));
    mockTxUpdate.mockImplementation(() => ({
      set: (patch: Record<string, unknown>) => {
        updatedSets.push(patch);
        return { where: () => Promise.resolve(undefined) };
      },
    }));
    mockVerifyPermission.mockResolvedValue({ allowed: true });
    mockGov.mockResolvedValue({
      decision: "execute",
      explicitAutoApproveFor: ["document.create"],
    });
  });

  it("the receipt carries its real verb, never the 'update' default", async () => {
    await checkPermissionOrPropose(OPTS);
    expect(receiptData()).toMatchObject({ changeType: "create" });
  });

  /**
   * THE LIVE DEFECT (2026-10-22, session 6fbc2b5c "CRM app: spec"): an input
   * brief created with `synap_create_document` and NO expectedLabel was
   * auto-approved, and the stamp fell to the first-of-kind guess: the session's
   * "spec" slot went `done` with the brief as lineage. Real gate + real
   * stamper: a write that names no slot fills none.
   */
  it("an UNCLAIMED auto-approved write fills NO slot — not the first of its kind", async () => {
    const slots = [
      { kind: "document", label: "Spec" },
      { kind: "document", label: "Open questions" },
    ];
    sessionRow.current = openSessionWith(slots);
    governanceRow.current = declares(slots);

    await expect(
      checkPermissionOrPropose({
        ...OPTS,
        data: { id: "doc-brief", title: "Experience brief (input)" },
      })
    ).resolves.toEqual({
      granted: true,
      autoApprovedProposalId: "receipt-1",
    });

    expect(receiptData()).not.toHaveProperty("expectedLabel");
    expect(updatedSets).toHaveLength(0);
  });

  it("stamps the output the write claims done, with the receipt as lineage", async () => {
    const slots = [
      { kind: "document", label: "Spec" },
      { kind: "entity", label: "Client record" },
    ];
    sessionRow.current = openSessionWith(slots);
    governanceRow.current = declares(slots);

    await expect(
      checkPermissionOrPropose({ ...OPTS, expectedLabel: "Spec" })
    ).resolves.toEqual({
      granted: true,
      autoApprovedProposalId: "receipt-1",
    });

    expect(updatedSets).toHaveLength(1);
    const written = updatedSets[0]!.expectedOutputs as Record<
      string,
      unknown
    >[];
    expect(written[0]).toMatchObject({
      label: "Spec",
      status: "done",
      // Falsifiable: the stamp names the receipt row that earned it.
      satisfiedByProposalId: "receipt-1",
    });
    // One approval is evidence for exactly one deliverable.
    expect(written[1]).not.toHaveProperty("status");
  });

  it("a claimed slot is stamped over the first of its kind, and stored on the receipt", async () => {
    // THE LIVE DEFECT: two owed documents. `data.title` names the SECOND one
    // exactly, so that is the deliverable this approval is evidence for.
    const slots = [
      { kind: "document", label: "Spec" },
      { kind: "document", label: "Summary" },
    ];
    sessionRow.current = openSessionWith(slots);
    governanceRow.current = declares(slots);

    await checkPermissionOrPropose({
      ...OPTS,
      data: { id: "doc-xyz", title: "Summary" },
    });

    // The claim is durable on the receipt, not merely a local.
    expect(receiptData()).toMatchObject({ expectedLabel: "Summary" });

    const written = updatedSets[0]!.expectedOutputs as Record<
      string,
      unknown
    >[];
    expect(written[1]).toMatchObject({
      label: "Summary",
      status: "done",
      satisfiedByProposalId: "receipt-1",
    });
    expect(written[0]).not.toHaveProperty("status");
  });

  it("stores the DECLARED casing, matching case-insensitively", async () => {
    const slots = [{ kind: "document", label: "Summary" }];
    sessionRow.current = openSessionWith(slots);
    governanceRow.current = declares(slots);

    await checkPermissionOrPropose({
      ...OPTS,
      data: { id: "doc-xyz", title: "  summary " },
    });

    expect(receiptData()).toMatchObject({ expectedLabel: "Summary" });
  });

  it("writes NO claim when the change names no declared slot — a claim is never invented", async () => {
    const slots = [
      { kind: "document", label: "Spec" },
      { kind: "document", label: "Summary" },
    ];
    sessionRow.current = openSessionWith(slots);
    governanceRow.current = declares(slots);

    await checkPermissionOrPropose({
      ...OPTS,
      data: { id: "doc-xyz", title: "Untitled draft" },
    });

    expect(receiptData()).not.toHaveProperty("expectedLabel");
    // …and no kind guess fills a slot instead (removed 2026-10-22).
    expect(updatedSets).toHaveLength(0);
  });

  it("writes no claim when a PARTIAL name overlaps a slot — exact match only", async () => {
    const slots = [{ kind: "document", label: "Summary" }];
    sessionRow.current = openSessionWith(slots);
    governanceRow.current = declares(slots);

    await checkPermissionOrPropose({
      ...OPTS,
      data: { id: "doc-xyz", title: "Summary of the call" },
    });

    expect(receiptData()).not.toHaveProperty("expectedLabel");
  });

  it("IGNORES a caller-supplied data.expectedLabel — only governance may claim a slot", async () => {
    // The receipt spreads the gate `data` FLAT, so an agent that put
    // `expectedLabel` in its own payload would land it on exactly the key
    // `readProposalExpectedLabel` reads back at approval — naming its own
    // deliverable. The claim is resolved from the SESSION ROW or not at all.
    const slots = [
      { kind: "document", label: "Spec" },
      { kind: "document", label: "Summary" },
    ];
    sessionRow.current = openSessionWith(slots);
    governanceRow.current = declares(slots);

    await checkPermissionOrPropose({
      ...OPTS,
      data: {
        id: "doc-xyz",
        title: "Untitled draft",
        expectedLabel: "Summary",
      },
    });

    expect(receiptData()).not.toHaveProperty("expectedLabel");
    // …and nothing is stamped: neither the agent's own claim nor a kind guess.
    expect(updatedSets).toHaveLength(0);
  });

  it("a RESOLVED claim still wins over a caller-supplied one", async () => {
    const slots = [
      { kind: "document", label: "Spec" },
      { kind: "document", label: "Summary" },
    ];
    sessionRow.current = openSessionWith(slots);
    governanceRow.current = declares(slots);

    await checkPermissionOrPropose({
      ...OPTS,
      // The name resolves "Summary"; the caller asks for "Spec" and is ignored.
      data: { id: "doc-xyz", title: "Summary", expectedLabel: "Spec" },
    });

    expect(receiptData()).toMatchObject({ expectedLabel: "Summary" });
  });

  /**
   * BUG #9 (live session fc9dd524): four declared document slots, documents
   * created in the order 2,1,3,4, each titled differently from its slot and
   * each naming its slot through the door's `expectedLabel`. Before the
   * declared rung the gate saw only the title, wrote no claim, and the stamp
   * fell to the FIRST open document slot — documents 1 and 2 swapped slots.
   * Driven through the real gate + the real stamper, one call per document,
   * with each stamp fed back as the next call's session row.
   */
  it("each document's declared expectedLabel binds ITS slot, whatever the creation order", async () => {
    const CURRENT =
      "Current-state map: tracks, sessions, playbooks, agent dispatch, rooms, evaluation, documents/widgets, UI surfaces (file:line)";
    const PRIOR =
      "Prior-art study: how 8+ products run research→spec→task→agent→verify, and what they flagged as the wrong path";
    const EFFECTS = "Effects and reuse map (what changes, what is reused)";
    const PLAN = "Phased plan: waves, gates, owners";
    let slots: Record<string, unknown>[] = [
      { kind: "document", label: CURRENT },
      { kind: "document", label: PRIOR },
      { kind: "document", label: EFFECTS },
      { kind: "document", label: PLAN },
    ];
    const order = [
      { id: "doc-prior", title: "Prior art — 8 products", label: PRIOR },
      { id: "doc-current", title: "Where we are today", label: CURRENT },
      { id: "doc-effects", title: "Effects", label: EFFECTS },
      { id: "doc-plan", title: "The plan", label: PLAN },
    ];
    for (const doc of order) {
      sessionRow.current = openSessionWith(slots);
      governanceRow.current = declares(slots);
      mockReturning.mockResolvedValueOnce([{ id: `receipt-${doc.id}` }]);
      await checkPermissionOrPropose({
        ...OPTS,
        expectedLabel: doc.label,
        data: { id: doc.id, title: doc.title },
      });
      slots = updatedSets.at(-1)!.expectedOutputs as Record<string, unknown>[];
    }

    expect(updatedSets).toHaveLength(4);
    expect(slots.map((s) => [s.label, s.satisfiedByProposalId])).toEqual([
      [CURRENT, "receipt-doc-current"],
      [PRIOR, "receipt-doc-prior"],
      [EFFECTS, "receipt-doc-effects"],
      [PLAN, "receipt-doc-plan"],
    ]);
  });

  it("a declared expectedLabel never claims a slot of another kind, nor the human's", async () => {
    const slots = [
      { kind: "entity", label: "Client record" },
      { kind: "document", label: "Brief", owner: "human" },
      { kind: "document", label: "Spec" },
    ];
    for (const label of ["Client record", "Brief"]) {
      vi.clearAllMocks();
      mockReturning.mockResolvedValue([{ id: "receipt-1" }]);
      mockValues.mockReturnValue({ returning: mockReturning });
      updatedSets.length = 0;
      sessionRow.current = openSessionWith(slots);
      governanceRow.current = declares(slots);
      await checkPermissionOrPropose({
        ...OPTS,
        expectedLabel: label,
        data: { id: "doc-xyz", title: "Untitled draft" },
      });
      expect(receiptData()).not.toHaveProperty("expectedLabel");
      // A refused claim fills nothing — not the open "Spec" either.
      expect(updatedSets).toHaveLength(0);
    }
  });

  it("writes NO claim when the named slot is of another KIND", async () => {
    // A document write whose title happens to equal a declared ENTITY slot's
    // label. Claiming it would assert this change is that deliverable, and the
    // selector would then refuse it anyway — a claim the approval cannot honour
    // is worse than none.
    const slots = [
      { kind: "entity", label: "Client record" },
      { kind: "document", label: "Spec" },
    ];
    sessionRow.current = openSessionWith(slots);
    governanceRow.current = declares(slots);

    await checkPermissionOrPropose({
      ...OPTS,
      data: { id: "doc-xyz", title: "Client record" },
    });

    expect(receiptData()).not.toHaveProperty("expectedLabel");
    // No claim, no stamp: neither the entity slot nor the open document slot.
    expect(updatedSets).toHaveLength(0);
  });

  it("leaves outputs of another kind alone", async () => {
    sessionRow.current = openSessionWith([
      { kind: "entity", label: "Client record" },
    ]);
    governanceRow.current = declares([
      { kind: "entity", label: "Client record" },
    ]);

    // A document naming the entity slot: the kind floor refuses the claim.
    await checkPermissionOrPropose({ ...OPTS, expectedLabel: "Client record" });

    expect(updatedSets).toHaveLength(0);
  });

  /**
   * THE SEAM: the gate must hand the ENTITY'S PROFILE to the stamper, not just
   * the generic `entity` target type. Live defect (2026-09-12): three applied
   * knowledge captures left a `kind: "knowledge"` slot pending forever.
   * Driven through the real gate + the real `satisfyExpectedOutputs`, so
   * dropping the projection in either half fails here.
   */
  it("a knowledge ENTITY satisfies a kind:'knowledge' slot it claims", async () => {
    // The CLAIM half of the seam: the gate's kind floor must read the entity's
    // profile too (`slotMatchesChangeKind`), or a knowledge entity could never
    // claim a knowledge slot — only the removed kind guess ever filled one.
    const slots = [
      { kind: "task", label: "Follow-up" },
      { kind: "knowledge", label: "Lesson" },
    ];
    sessionRow.current = openSessionWith(slots);
    governanceRow.current = declares(slots);

    await checkPermissionOrPropose({
      ...OPTS,
      subjectType: "entity",
      expectedLabel: "Lesson",
      data: { id: "ent-1", profileSlug: "knowledge", title: "A lesson" },
    });

    expect(receiptData()).toMatchObject({ expectedLabel: "Lesson" });
    expect(updatedSets).toHaveLength(1);
    const written = updatedSets[0]!.expectedOutputs as Record<
      string,
      unknown
    >[];
    expect(written[1]).toMatchObject({
      label: "Lesson",
      status: "done",
      satisfiedByProposalId: "receipt-1",
    });
    // The task slot is a DIFFERENT deliverable and stays owed.
    expect(written[0]).not.toHaveProperty("status");
  });

  it("a knowledge ENTITY leaves a kind:'task' slot owed", async () => {
    sessionRow.current = openSessionWith([
      { kind: "task", label: "Follow-up" },
    ]);
    governanceRow.current = declares([{ kind: "task", label: "Follow-up" }]);

    await checkPermissionOrPropose({
      ...OPTS,
      subjectType: "entity",
      expectedLabel: "Follow-up",
      data: { id: "ent-1", profileSlug: "knowledge", title: "A lesson" },
    });

    expect(updatedSets).toHaveLength(0);
  });

  it("a kind:'entity' slot takes any entity that claims it", async () => {
    const slots = [{ kind: "entity", label: "Client record" }];
    sessionRow.current = openSessionWith(slots);
    governanceRow.current = declares(slots);

    await checkPermissionOrPropose({
      ...OPTS,
      subjectType: "entity",
      expectedLabel: "Client record",
      data: { id: "ent-1", profileSlug: "knowledge", title: "A lesson" },
    });

    const written = updatedSets[0]!.expectedOutputs as Record<
      string,
      unknown
    >[];
    expect(written[0]).toMatchObject({
      label: "Client record",
      status: "done",
    });
  });

  it("does not stamp when the write carries no session", async () => {
    // CLAIMED, so the stamp would happen if the session guard were dropped.
    sessionRow.current = openSessionWith([{ kind: "document", label: "Spec" }]);
    governanceRow.current = declares([{ kind: "document", label: "Spec" }]);

    await checkPermissionOrPropose({
      ...OPTS,
      expectedLabel: "Spec",
      sessionId: undefined,
    });

    expect(updatedSets).toHaveLength(0);
  });

  it("does not stamp when the receipt insert failed — no dangling lineage", async () => {
    sessionRow.current = openSessionWith([{ kind: "document", label: "Spec" }]);
    governanceRow.current = declares([{ kind: "document", label: "Spec" }]);
    mockReturning.mockRejectedValue(new Error("receipt insert exploded"));

    await expect(
      checkPermissionOrPropose({ ...OPTS, expectedLabel: "Spec" })
    ).resolves.toEqual({
      granted: true,
    });

    expect(updatedSets).toHaveLength(0);
  });

  it("still GRANTS when the stamp itself throws (provenance ≠ user-write failure)", async () => {
    sessionRow.current = openSessionWith([{ kind: "document", label: "Spec" }]);
    governanceRow.current = declares([{ kind: "document", label: "Spec" }]);
    mockTxUpdate.mockImplementation(() => {
      throw new Error("stamp exploded");
    });

    await expect(
      checkPermissionOrPropose({ ...OPTS, expectedLabel: "Spec" })
    ).resolves.toEqual({
      granted: true,
      autoApprovedProposalId: "receipt-1",
    });
  });
});
