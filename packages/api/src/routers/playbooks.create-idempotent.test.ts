/**
 * Contract test for playbooks.create TOCTOU race recovery (0227).
 *
 * When a concurrent create wins `playbooks_workspace_name_active_uq`, the
 * losing insert raises SQLSTATE 23505. Create must re-select the survivor and
 * return it (status "created", same message surface) WITHOUT re-materializing
 * cron automations or context skills.
 *
 * DB is mocked — asserts control flow, not Postgres index semantics.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const WORKSPACE = "00000000-0000-4000-8000-000000000010";
const WINNER_ID = "00000000-0000-4000-8000-0000000000aa";

const {
  mockDb,
  mockGetDb,
  mockCheckPermission,
  mockPreviewDecision,
  mockConverge,
  mockCreateLinks,
  insertReturning,
  selectLimit,
} = vi.hoisted(() => {
  const insertReturning = vi.fn();
  const selectLimit = vi.fn();
  const selectChain = {
    from: vi.fn().mockReturnThis(),
    where: vi.fn().mockReturnThis(),
    orderBy: vi.fn().mockReturnThis(),
    limit: selectLimit,
    // Drizzle's query builder is THENABLE — awaiting it without `.limit()`
    // runs the query. Resolves empty: in this file no playbook pre-exists.
    then: (resolve: (v: unknown) => unknown) => resolve([]),
  };
  const insertChain = {
    values: vi.fn().mockReturnThis(),
    returning: insertReturning,
    // The kept version (0416) rides in the create's transaction.
    onConflictDoNothing: vi.fn().mockResolvedValue(undefined),
  };
  const mockDb = {
    // The create's row and its kept version (0416) share one transaction.
    transaction: vi.fn(async (fn: (tx: unknown) => unknown): Promise<unknown> =>
      fn(mockDb)
    ),
    insert: vi.fn(() => insertChain),
    select: vi.fn(() => selectChain),
    query: {
      workspaceMembers: {
        findFirst: vi.fn().mockResolvedValue({ role: "editor" }),
      },
      workspaces: {
        findFirst: vi.fn().mockResolvedValue({ archivedAt: null }),
      },
    },
  };
  return {
    mockDb,
    insertReturning,
    selectLimit,
    mockConverge: vi.fn().mockResolvedValue(undefined),
    mockCreateLinks: vi.fn().mockResolvedValue([]),
    mockCheckPermission: vi.fn().mockResolvedValue({ granted: true }),
    mockPreviewDecision: vi.fn().mockResolvedValue({ decision: "propose" }),
    mockGetDb: vi.fn().mockResolvedValue(mockDb),
  };
});

vi.mock("@synap-core/core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@synap-core/core")>()),
  createLogger: () => ({
    warn: vi.fn(),
    info: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  }),
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@synap/database")>();
  return {
    ...actual,
    // The role check (its own suites test it): an editor, who writes.
    teamRoleAllows: vi.fn(async () => ({
      allowed: true,
      role: "editor",
      answer: "goes_ahead",
    })),
    // The owner door's users read is not this suite's subject (the journey
    // tests run the real one): the writer stands for itself.
    ownerAndActor: vi.fn(
      async (_db: unknown, ownerId: string, agentUserId?: string | null) => ({
        ownerId,
        agentUserId: agentUserId ?? null,
      })
    ),
    db: mockDb,
    getDb: mockGetDb,
    and: vi.fn((...c: unknown[]) => ({ and: c })),
    eq: vi.fn((a: unknown, b: unknown) => ({ eq: [a, b] })),
    ne: vi.fn((a: unknown, b: unknown) => ({ ne: [a, b] })),
    isNull: vi.fn((a: unknown) => ({ isNull: a })),
    asc: vi.fn((a: unknown) => ({ asc: a })),
    desc: vi.fn((a: unknown) => ({ desc: a })),
    drizzleSql: Object.assign(
      vi.fn((strings: TemplateStringsArray, ..._v: unknown[]) => ({
        sql: strings.join("?"),
      })),
      // session-kind.ts builds a module-level drizzleSql.raw, and the jobs
      // session-titler a module-level drizzleSql.identifier
      {
        raw: vi.fn((s: string) => ({ sql: s })),
        identifier: vi.fn((s: string) => ({ sql: s })),
      }
    ),
  };
});

vi.mock("../utils/split-brain-service.js", () => ({
  isPodReadOnly: vi.fn(async () => false),
  getSyncGenerationState: vi.fn(async () => ({
    role: "primary",
    splitBrainDetected: false,
    generation: 0,
  })),
  invalidateSyncGenerationCache: vi.fn(),
}));

// TOTAL mock: every export the router reaches for must be listed, or a NEW
// import in the router fails here at call time with "No export is defined on
// the mock" — which is how `proposedMessageFor` broke this suite.
vi.mock("../utils/permission-check.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../utils/permission-check.js")>()),
  checkPermissionOrPropose: mockCheckPermission,
  previewPermissionDecision: mockPreviewDecision,
  // Same contract as the real one for a non-join gate: the content message
  // passes through untouched.
  proposedMessageFor: (_type: string | undefined | null, message: string) =>
    message,
}));

vi.mock(
  "../services/playbooks/playbook-activators.js",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("../services/playbooks/playbook-activators.js")
    >()),
    convergePlaybookActivatorsSafely: mockConverge,
  })
);

vi.mock("../services/links/links-service.js", () => ({
  getLinksFor: vi.fn().mockResolvedValue([]),
  createLinks: mockCreateLinks,
  extractCapabilities: vi.fn().mockReturnValue([]),
}));

vi.mock("../access/index.js", () => ({
  AccessContext: { from: vi.fn((ctx: unknown) => ctx) },
  scopedDb: vi.fn(() => ({
    predicate: vi.fn(() => ({ __visibility: true })),
    findFirst: vi.fn(),
  })),
}));

vi.mock("../utils/workspace-write-access.js", () => ({
  assertWorkspaceWrite: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("../utils/workspace-role.js", () => ({
  getWorkspaceRole: vi.fn().mockResolvedValue("owner"),
  requirePodAdmin: vi.fn(),
}));

vi.mock("../utils/audit-log.js", () => ({
  auditLog: vi.fn(),
}));

import { playbooksRouter } from "./playbooks.js";

function callerCtx() {
  return {
    authenticated: true,
    userId: "user-1",
    workspaceId: WORKSPACE,
  } as never;
}

const createInput = {
  name: "Qualify a CRM lead",
  // No placeholder: the create door refuses an undeclared one
  // (assertGoalPlaceholdersDeclared), and this file tests idempotency, not goals.
  goalTemplate: "Qualify the lead",
  status: "active" as const,
  executor: "is-agent" as const,
};

beforeEach(() => {
  vi.clearAllMocks();
  mockCheckPermission.mockResolvedValue({ granted: true });
  mockPreviewDecision.mockResolvedValue({ decision: "propose" });
});

/**
 * IDEMPOTENCY ABOVE THE PROPOSE PATH.
 *
 * The 23505 recovery above only ever protected the EXECUTE path — an agent whose
 * write routed to a PROPOSAL filed a fresh one on every retry. The door now
 * dry-runs the governance gate first (deny → FORBIDDEN, before any lookup), then
 * checks name identity, and only then calls the real gate.
 */
describe("playbooks.create — agent idempotency before the propose path", () => {
  const agentInput = {
    ...createInput,
    agentUserId: "00000000-0000-4000-8000-0000000000a1",
    source: "ai" as const,
  };

  it("a DENIED agent still gets FORBIDDEN — and learns nothing about existence", async () => {
    mockPreviewDecision.mockResolvedValue({
      decision: "deny",
      reason: "Permission denied",
    });

    const caller = playbooksRouter.createCaller(callerCtx());
    await expect(caller.create(agentInput)).rejects.toMatchObject({
      code: "FORBIDDEN",
      message: "Permission denied",
    });

    // The existence lookup must NOT have run (no leak), and no proposal filed.
    expect(selectLimit).not.toHaveBeenCalled();
    expect(mockCheckPermission).not.toHaveBeenCalled();
    expect(mockDb.insert).not.toHaveBeenCalled();
  });

  it("a permitted agent re-creating an existing name gets the row — and files NO proposal", async () => {
    const winner = {
      id: WINNER_ID,
      workspaceId: WORKSPACE,
      name: createInput.name,
      status: "active",
      createdAt: new Date("2026-01-01"),
    };
    selectLimit.mockResolvedValueOnce([winner]);

    const caller = playbooksRouter.createCaller(callerCtx());
    const result = await caller.create(agentInput);

    expect(result.status).toBe("created");
    expect(result.playbook?.id).toBe(WINNER_ID);
    expect(result.message).toMatch(/idempotent/i);
    expect(result.proposalId).toBeNull();
    // The whole point: the real (side-effecting) gate is never reached, so no
    // duplicate proposal row and no duplicate insert.
    expect(mockCheckPermission).not.toHaveBeenCalled();
    expect(mockDb.insert).not.toHaveBeenCalled();
    expect(mockConverge).not.toHaveBeenCalled();
  });

  it("a FIRST-TIME agent create still proposes exactly as before", async () => {
    selectLimit.mockResolvedValueOnce([]);
    mockCheckPermission.mockResolvedValue({
      granted: false,
      proposalId: "prop-1",
      proposalType: "playbook.create",
      summary: "Create playbook",
      reasoning: "needs review",
      reviewPath: "/open/prop-1",
      reviewUrl: "https://pod/open/prop-1",
    });

    const caller = playbooksRouter.createCaller(callerCtx());
    const result = await caller.create(agentInput);

    expect(mockCheckPermission).toHaveBeenCalledTimes(1);
    expect(result.status).toBe("proposed");
    expect(result.proposalId).toBe("prop-1");
    expect(mockDb.insert).not.toHaveBeenCalled();
  });

  it("a HUMAN create never dry-runs — one gate call, unchanged flow", async () => {
    insertReturning.mockResolvedValueOnce([
      { id: "pb-new", workspaceId: WORKSPACE, name: createInput.name },
    ]);

    const caller = playbooksRouter.createCaller(callerCtx());
    const result = await caller.create(createInput);

    expect(mockPreviewDecision).not.toHaveBeenCalled();
    expect(mockCheckPermission).toHaveBeenCalledTimes(1);
    expect(result.message).toBe("Playbook created");
  });
});

describe("playbooks.create — name uniqueness / 23505 recovery", () => {
  it("returns the inserted row on a clean create and materializes cron side-effects", async () => {
    const row = {
      id: "pb-new",
      workspaceId: WORKSPACE,
      name: createInput.name,
      goalTemplate: createInput.goalTemplate,
      status: "active",
      params: [],
      schedule: null,
    };
    insertReturning.mockResolvedValueOnce([row]);

    const caller = playbooksRouter.createCaller(callerCtx());
    const result = await caller.create(createInput);

    expect(result.status).toBe("created");
    expect(result.playbook?.id).toBe("pb-new");
    expect(result.message).toBe("Playbook created");
    expect(mockConverge).toHaveBeenCalledTimes(1);
  });

  it("on concurrent unique violation returns the existing non-archived winner without side-effects", async () => {
    const dup = Object.assign(new Error("duplicate key value"), {
      code: "23505",
    });
    insertReturning.mockRejectedValueOnce(dup);

    const winner = {
      id: WINNER_ID,
      workspaceId: WORKSPACE,
      name: createInput.name,
      goalTemplate: "Qualify the lead",
      status: "active",
      params: [],
      createdAt: new Date("2026-01-01"),
    };
    selectLimit.mockResolvedValueOnce([winner]);

    const caller = playbooksRouter.createCaller(callerCtx());
    const result = await caller.create(createInput);

    expect(result.status).toBe("created");
    expect(result.playbook?.id).toBe(WINNER_ID);
    expect(result.message).toMatch(/idempotent/i);
    // Must NOT re-converge activators or attach context skills on reuse.
    expect(mockConverge).not.toHaveBeenCalled();
    expect(mockCreateLinks).not.toHaveBeenCalled();
  });

  it("re-throws non-unique insert errors", async () => {
    insertReturning.mockRejectedValueOnce(new Error("connection reset"));
    const caller = playbooksRouter.createCaller(callerCtx());
    await expect(caller.create(createInput)).rejects.toThrow(
      /connection reset/
    );
  });

  it("re-throws 23505 when winner lookup finds nothing (index drift)", async () => {
    const dup = Object.assign(new Error("duplicate key value"), {
      code: "23505",
    });
    insertReturning.mockRejectedValueOnce(dup);
    selectLimit.mockResolvedValueOnce([]);

    const caller = playbooksRouter.createCaller(callerCtx());
    await expect(caller.create(createInput)).rejects.toThrow(/duplicate key/);
  });
});
