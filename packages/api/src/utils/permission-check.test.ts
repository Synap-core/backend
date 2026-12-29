/**
 * permission-check.ts — Unit Tests
 *
 * Covers the pure-logic gates that were added/changed:
 *   - CBAC: capability allowlist enforcement
 *   - writesRequireProposal: assistant-template write gate
 *   - ADMIN_ACTIONS: always-propose regardless of whitelist / writesRequireProposal flag
 *   - buildProposalSummary: label composition helper
 *
 * Heavy I/O paths (DB inserts, broadcastNotification, the owed fact) are
 * mocked so these remain fast, deterministic unit tests.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

// ---------------------------------------------------------------------------
// Mock every module that touches the DB or external services
// ---------------------------------------------------------------------------

// vi.hoisted ensures these refs exist before the vi.mock factory is hoisted
// to the top of the file (vitest hoists vi.mock calls at transform time, which
// runs before const declarations in module scope).
const {
  mockVerifyPermission,
  mockDbSelect,
  mockDbInsert,
  mockResolveProfile,
  mockFocusSessionFindFirst,
  mockEmitAiDecision,
  mockPodAdminWorkspaceFindFirst,
  mockPodAdminMemberFindFirst,
  mockRequestRaiseProposalCap,
} = vi.hoisted(() => ({
  mockVerifyPermission: vi.fn().mockResolvedValue({ allowed: true }),
  mockDbSelect: vi.fn(),
  mockDbInsert: vi.fn(),
  // Default: profile resolves (existing profile). Individual tests override
  // to null to exercise the missing-profile guardrail.
  mockResolveProfile: vi
    .fn()
    .mockResolvedValue({ id: "profile-1", slug: "task" }),
  // Session lookup for deriveSessionForceProposeGovernance. Default: no session
  // (undefined) → no forced proposal, so every existing test is unaffected. The
  // session-force-propose test overrides it with a stamped session.
  mockFocusSessionFindFirst: vi.fn().mockResolvedValue(undefined),
  // The daily-cap REFUSAL's human-facing record (see the cap tests below).
  mockEmitAiDecision: vi.fn().mockResolvedValue(undefined),
  // The cap refusal's REMEDY filer. Mocked for the same reason as
  // emitAiDecision: its real module pulls `@synap/database`, replaced wholesale
  // here. Default null = "nothing owed", so every pre-existing cap test keeps
  // exercising the plain refusal; the cap-raise tests override it.
  mockRequestRaiseProposalCap: vi.fn().mockResolvedValue(null),
  // `isPodAdmin` (utils/workspace-role.ts) — read by the gate's 4d check only.
  // Default: no pod-admin workspace → not an admin; only 4d's tests set them.
  mockPodAdminWorkspaceFindFirst: vi.fn().mockResolvedValue(undefined),
  mockPodAdminMemberFindFirst: vi.fn().mockResolvedValue(undefined),
}));

// The deletion answer reads the person's team role; this file pins other
// rungs, so its people's roles say nothing (the role check decides, as before
// team roles). The answer itself: record-delete-answer.real-gate.pglite.test.ts.
vi.mock("./record-delete-answer.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  recordDeleteAnswer: async () => null,
}));
// The team-role write check reads the person's team role; this file pins other
// rungs, so nobody's role says anything. The check itself:
// team-role-writes.real-gate.pglite.test.ts.
vi.mock("./team-role-write-check.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  teamRoleWriteDenial: async () => null,
}));
vi.mock("@synap/database", async (importOriginal) => {
  const { randomUUID } = await import("crypto");
  mockDbInsert.mockImplementation(() => ({
    values: vi.fn().mockReturnThis(),
    returning: vi.fn().mockResolvedValue([{ id: randomUUID() }]),
    catch: vi.fn().mockReturnThis(),
  }));
  mockDbSelect.mockImplementation(() => {
    // Chainable AND thenable: `.where(...)` awaited directly (the agent daily
    // proposal-budget count query) resolves to [] → count 0; `.limit(...)` still
    // resolves []. `.orderBy(...)` supports the personal-agent attribution lookup.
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
  return {
    ...(await importOriginal<typeof import("@synap/database")>()),
    db: {
      insert: mockDbInsert,
      select: mockDbSelect,
      // Run the callback with a tx that proxies insert (mirrors TX-1's atomic
      // proposal+.requested path); return whatever the callback returns.
      transaction: vi.fn(async (cb) => cb({ insert: mockDbInsert })),
      // Drizzle query API — only focusSessions.findFirst is used by the gate
      // (deriveSessionForceProposeGovernance re-reads the run session's stamp).
      query: {
        focusSessions: { findFirst: mockFocusSessionFindFirst },
        workspaces: { findFirst: mockPodAdminWorkspaceFindFirst },
        workspaceMembers: { findFirst: mockPodAdminMemberFindFirst },
      },
    },
    // Shared PENDING-proposal INSERT (SSOT in @synap/database) — the proposal
    // row shape createPendingProposal now delegates to. Returns
    // `{ proposal, deduped }` (the new dedup-aware contract), with a row id just
    // like the mocked `db.insert(...).returning()` above.
    insertPendingProposal: vi.fn().mockImplementation(async () => ({
      proposal: { id: randomUUID() },
      deduped: false,
    })),
    // G1 peek-before-event: createProposal calls this BEFORE stamping the
    // `.requested` event. Default: no existing duplicate → the normal insert
    // path runs (what these tests assert on).
    findExistingPendingDuplicate: vi.fn().mockResolvedValue(null),
    // P1 provenance hoist — the gate now resolves the agent's packaging session
    // ONCE, above the propose/execute split, and derives the receipt's project
    // through the pending door's own helper. Both are TOTAL-mock casualties if
    // omitted (a new source import silently kills every test in this file).
    // Defaults keep every pre-existing assertion unchanged: no session minted,
    // no project derived.
    resolveAgentProposalSessionOnce: vi.fn().mockResolvedValue(null),
    deriveProposalProjectId: vi.fn().mockResolvedValue(null),
    resolveOrCreateAgentProposalSession: vi.fn().mockResolvedValue(null),
    deriveAgentProposalSessionGoal: vi.fn(() => "test goal"),
    proposals: {},
    entities: {},
    users: { id: "id", userType: "userType", agentMetadata: "agentMetadata" },
    workspaces: { id: "id", settings: "settings" },
    eq: vi.fn((a, b) => ({ field: a, value: b })),
    // `ne` is used by `countPendingAgentProposals` (permission-check.ts:2013) to
    // exclude AUTO_APPROVED receipts from the daily queue-pressure count. It was
    // missing here, and because `vi.mock` with a factory is a TOTAL replacement,
    // one absent export threw inside every test that reaches the daily-cap path
    // — 19 of them, red at HEAD before the 2026-09-05 wave. Adding an export to
    // `@synap/database` therefore requires adding it here in the same change.
    ne: vi.fn((a, b) => ({ ne: [a, b] })),
    and: vi.fn((...conds) => ({ and: conds })),
    inArray: vi.fn((col, arr) => ({ inArray: [col, arr] })),
    gte: vi.fn((a, b) => ({ gte: [a, b] })),
    desc: vi.fn((a) => ({ desc: a })),
    isNotNull: vi.fn((a) => ({ isNotNull: a })),
    drizzleSql: Object.assign(
      vi.fn(() => ({})),
      { raw: vi.fn(() => ({})) } // session-kind.ts builds a module-level drizzleSql.raw
    ),
    verifyPermission: mockVerifyPermission,
    // The gate reads the ambient acting agent before the supplied option (the
    // D12 attribution floor). This suite supplies `agentUserId` explicitly, so
    // "no ambient scope" is the correct stub and preserves its existing cases.
    getActingAgentUserId: () => undefined,
    runWithActingAgent: <T>(_agentUserId: string | undefined, fn: () => T) =>
      fn(),
    ProposalStatus: { PENDING: "pending", AUTO_APPROVED: "auto_approved" },
    ProfileResolutionService: class {
      resolveProfile = mockResolveProfile;
    },
  };
});

// The refusal record's emitter. Mocked here for the SAME reason it is imported
// dynamically in the source: its real module pulls `lib/ai-events` →
// `@synap/database`, which this file replaces wholesale.
vi.mock("./ai-feedback-events.js", () => ({
  emitAiDecision: mockEmitAiDecision,
}));

// The cap refusal's remedy filer — dynamically imported in the source (the real
// module imports permission-check.ts, so a static import there would cycle).
vi.mock("../services/proposals/recommend-raise-proposal-cap.js", () => ({
  requestRaiseProposalCap: mockRequestRaiseProposalCap,
}));

vi.mock("@synap/jobs", () => ({
  broadcastNotification: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@synap/events", () => ({
  recordLogOnly: async () => ({ id: "event-1", at: new Date() }),
}));

vi.mock("../notifications/NotificationService.js", () => ({
  NotificationService: {
    fromProposal: vi.fn().mockResolvedValue(undefined),
  },
}));

vi.mock("@synap-core/core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@synap-core/core")>()),
  createLogger: vi.fn(() => ({
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  })),
}));

vi.mock("@synap-core/types", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@synap-core/types")>()),
  isLikelyUUID: vi.fn(() => false),
}));

// ---------------------------------------------------------------------------
// Import after mocks are in place
// ---------------------------------------------------------------------------

import {
  ADMIN_ACTIONS,
  DEFAULT_AUTO_APPROVE,
  buildProposalSummary,
  buildProposalResponseFields,
  agentProposalCap,
} from "./permission-check.js";

// We also need checkPermissionOrPropose for the integration-style unit tests.
// Import it separately so mocks are fully resolved first.
import { checkPermissionOrPropose as checkPermissionOrProposeStrict } from "./permission-check.js";
import type { PermissionCheckOpts } from "./permission-check.js";
import { previewPermissionDecision } from "./permission-check.js";
import { defaultApprovalSentence } from "@synap-core/types/proposals";
const previewPermissionDecisionForTest = (opts: OffVocabularyOptsForPreview) =>
  previewPermissionDecision(opts as unknown as PermissionCheckOpts);
type OffVocabularyOptsForPreview = Omit<
  PermissionCheckOpts,
  "subjectType" | "action"
> & { subjectType: string; action: string };

/**
 * OFF-VOCABULARY TEST DOOR.
 *
 * `PermissionCheckOpts` now pins the `(subjectType, action)` PAIR to
 * `GATE_WRITE_DOORS` in `@synap/governance-policy`, so a real call site cannot
 * invent a door. These tests deliberately probe the ladder with pairs that are
 * NOT production doors (`filesystem/write`, `document/update`, ...) to prove the
 * generic behaviour, so they widen the door back to plain strings here.
 *
 * This shim is CONFINED to test files on purpose: production narrowing is
 * unaffected, and the tripwire's LEFT side stays the real vocabulary. Do NOT
 * copy it into src.
 */
type OffVocabularyOpts = Omit<PermissionCheckOpts, "subjectType" | "action"> & {
  subjectType: string;
  action: string;
};

const checkPermissionOrPropose = (opts: OffVocabularyOpts) =>
  checkPermissionOrProposeStrict(opts as unknown as PermissionCheckOpts);

// The mocked SSOT pending-proposal INSERT — asserted on to prove proposer stamping.
import { insertPendingProposal, eq as mockEq } from "@synap/database";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/**
 * Configure mockDbSelect so the first call returns an agent user row and
 * subsequent calls return a workspace-settings row. This matches the two
 * sequential selects inside checkPermissionOrPropose when agentUserId is set.
 */
function setupAgentSelectSequence(
  agentMetadata: Record<string, unknown>,
  workspaceSettings: Record<string, unknown> = {}
) {
  let callCount = 0;
  // Each builder is chainable + thenable: `.limit(...)` resolves the configured
  // row (agent row / workspace settings), while awaiting the builder directly
  // (the agent daily-budget count query — `.select().from().where()` with no
  // `.limit`) resolves to [] → count 0. `.orderBy(...)` supports the
  // personal-agent attribution lookup.
  const builder = (limitResult: unknown[]) => {
    const b: Record<string, unknown> = {
      from: vi.fn(() => b),
      // The body-lane classification (a document/* write) joins entities→users.
      innerJoin: vi.fn(() => b),
      where: vi.fn(() => b),
      orderBy: vi.fn(() => b),
      limit: vi.fn().mockResolvedValue(limitResult),
      then: (res: (v: unknown) => unknown, rej: (e: unknown) => unknown) =>
        Promise.resolve([]).then(res, rej),
    };
    return b;
  };
  mockDbSelect.mockImplementation(() => {
    callCount++;
    if (callCount === 1) {
      return builder([{ userType: "agent", agentMetadata }]) as any;
    }
    return builder([{ settings: workspaceSettings }]) as any;
  });
}

const BASE_OPTS = {
  userId: "user-abc",
  workspaceId: "ws-123",
  data: { id: "ent-xyz", title: "My Entity" },
} as const;

// ---------------------------------------------------------------------------
// Tests: buildProposalSummary (pure function, no mocks needed)
// ---------------------------------------------------------------------------

describe("buildProposalSummary", () => {
  /**
   * A SESSION IS NAMED BY ITS TITLE, NOT BY ITS OUTCOME PARAGRAPH.
   *
   * Discovered live on 2026-09-20: a criteria update on a session titled
   * "Dogfood 09-21: sessions wave end to end" rendered in the queue as
   * Update Session "Verify on the deployed pod that the sessions wave works
   * end to end: the start door offers playbook candidates without applying
   * one, criteria can be proposed and stored, a live session can follow a
   * playbook and become a run, and evaluation produces a verdict that keeps"
   * — severed mid-word, beside a sibling reading Run Playbook "Client
   * Onboarding".
   *
   * THE DISCRIMINATING INPUT is an update that carries NO title. The old
   * chain preferred `title` when present, so every fixture that passes one
   * agrees under both rules and rules nothing out. Only a payload with `goal`
   * alone — which is what a real `update` sends, since it carries just the
   * changed fields — tells them apart.
   */
  it("DISCRIMINATING: names a session by its resolved title even when the payload carries only a goal", () => {
    const longGoal =
      "Verify on the deployed pod that the sessions wave works end to end: " +
      "the start door offers playbook candidates without applying one, and " +
      "closing writes a structured report.";

    // A real criteria update: changed fields only, no title on the payload.
    const withoutTitle = buildProposalSummary("focus_session", "update", {
      goal: longGoal,
      criteria: [{ key: "k", statement: "s" }],
    });
    // Clipped at a WORD boundary by the shared resolver, never mid-word.
    expect(withoutTitle).toContain("Job");
    expect(withoutTitle).not.toContain("structured report");
    expect(withoutTitle).toMatch(/…"$/);
    expect(withoutTitle.length).toBeLessThan(longGoal.length);

    // When the payload DOES carry a title, that title wins outright — this
    // arm agrees under both rules and is coverage, not detection.
    const withTitle = buildProposalSummary("focus_session", "update", {
      title: "Dogfood 09-21: sessions wave end to end",
      goal: longGoal,
    });
    expect(withTitle).toContain('"Dogfood 09-21: sessions wave end to end"');
    expect(withTitle).not.toContain("Verify on the deployed pod");
  });

  it("leaves other kinds' naming untouched", () => {
    // The resolver is scoped to focus_session; a goal-bearing payload of any
    // other kind must still name itself exactly as it did before.
    const summary = buildProposalSummary("playbook", "run", {
      name: "Client Onboarding",
      goal: "some long outcome text that must not be used as the name",
    });
    expect(summary).toContain('"Client Onboarding"');
  });

  // Generic `entity` is suppressed as a noun (see `buildObjectActionTitle`),
  // so a bare entity with no profileSlug titles as verb + quoted name only —
  // no raw "entity" token reaches the reviewer.
  it("suppresses the generic entity noun when no profileSlug is present", () => {
    const summary = buildProposalSummary("entity", "create", {
      title: "Task A",
    });
    expect(summary).toBe('Create "Task A"');
  });

  // A profileSlug on the payload is the true kind of the thing being acted
  // on and wins over the generic `entity` subjectType.
  it("uses profileSlug as the object kind when present", () => {
    const summary = buildProposalSummary("entity", "create", {
      title: "Task A",
      profileSlug: "task",
    });
    expect(summary).toBe('Create Task "Task A"');
  });

  it("uses name field when title is absent", () => {
    const summary = buildProposalSummary("view", "update", {
      name: "Sprint Board",
    });
    expect(summary).toBe('Update View "Sprint Board"');
  });

  it("falls back to plain action + noun when no label fields are present", () => {
    const summary = buildProposalSummary("workspace", "delete", {});
    expect(summary).toBe("Delete Space");
  });

  // A rule carries none of the generic label fields, so without its own case it
  // rendered a bare "Create rule" — a reviewer could see THAT a rule was
  // proposed but not WHICH one. Found by dogfooding the live pod.
  it("names a rule by the sentence the user actually said", () => {
    const summary = buildProposalSummary("rule", "create", {
      id: "r1",
      intent: "inside the company Drive folder there is one folder per client",
    });
    expect(summary).toBe(
      'Add rule "inside the company Drive folder there is one folder per client"'
    );
  });

  it("truncates rule prose rather than flooding a queue row", () => {
    const summary = buildProposalSummary("rule", "create", {
      intent: "x".repeat(120),
    });
    expect(summary.length).toBeLessThan(95);
    expect(summary).toContain("…");
  });

  it("falls back cleanly when a rule payload carries no intent", () => {
    expect(buildProposalSummary("rule", "create", { id: "r1" })).toBe(
      "Create Rule"
    );
  });

  // The verb comes from the vocabulary SSOT, not a call-site
  // `charAt(0).toUpperCase()` (forbidden by `.claude/rules/vocabulary.md`).
  // `plan_approval` is the falsifier: capitalising the token spells
  // "Plan_approval", the raw domain token leaking to a reviewer.
  it("resolves the verb AND noun through the vocabulary, not call-site capitalisation", () => {
    expect(
      buildProposalSummary("focus_session", "plan_approval", { name: "Wave 2" })
    ).toBe('Approve plan Job "Wave 2"');
  });

  // A PENDING proposal titles what approving it WILL do — imperative mood.
  // The past form ("Rejected") would describe something that already happened.
  it("titles a pending proposal in the imperative mood", () => {
    expect(buildProposalSummary("proposal", "reject", { name: "P1" })).toBe(
      'Reject Request "P1"'
    );
  });

  it("uses slug as label of last resort", () => {
    const summary = buildProposalSummary("profile", "create", { slug: "crm" });
    expect(summary).toBe('Create Kind "crm"');
  });

  it("uses goal as label on the generic path", () => {
    const summary = buildProposalSummary("focus_session", "update", {
      goal: "Ship phase A",
      progress: 50,
    });
    expect(summary).toBe('Update Job "Ship phase A"');
  });

  // No raw subjectType (a DB token, often snake_case) may reach a reviewer
  // through the generic branch — it must always resolve through the noun
  // vocabulary, never interpolate verbatim.
  it("never leaks a raw underscored subjectType through the generic branch", () => {
    const summary = buildProposalSummary("relation_def", "update", {
      name: "Owns",
    });
    expect(summary).not.toContain("relation_def");
    expect(summary).toBe('Update Relation type "Owns"');
  });

  it("focus_session create with goal → Start session", () => {
    const summary = buildProposalSummary("focus_session", "create", {
      goal: "Triage inbox",
    });
    expect(summary).toBe('Start job "Triage inbox"');
  });

  it("focus_session update closed with goal → Complete job", () => {
    const summary = buildProposalSummary("focus_session", "update", {
      status: "closed",
      goal: "Triage inbox",
    });
    expect(summary).toBe('Complete job "Triage inbox"');
  });

  it("focus_session update closed without goal → Complete job", () => {
    const summary = buildProposalSummary("focus_session", "update", {
      status: "closed",
    });
    expect(summary).toBe("Complete job");
  });
});

// ---------------------------------------------------------------------------
// Tests: buildProposalResponseFields (pure function)
// ---------------------------------------------------------------------------

describe("buildProposalResponseFields", () => {
  it("returns correct reviewPath and reviewUrl", () => {
    const result = buildProposalResponseFields({
      proposalId: "prop-001",
      subjectType: "entity",
      action: "delete",
      data: { title: "Q2 Plan" },
    });
    expect(result.reviewPath).toBe("/open/prop-001");
    expect(result.reviewUrl).toContain("/open/prop-001");
    // Generic `entity` noun is suppressed (no profileSlug on the payload).
    expect(result.summary).toBe('Delete "Q2 Plan"');
  });

  it("uses explicit reasoning when provided", () => {
    const result = buildProposalResponseFields({
      proposalId: "prop-002",
      subjectType: "workspace",
      action: "update",
      data: {},
      reasoning: "Needs owner sign-off",
    });
    expect(result.reasoning).toBe("Needs owner sign-off");
  });

  it("generates default reasoning when none provided", () => {
    const result = buildProposalResponseFields({
      proposalId: "prop-003",
      subjectType: "entity",
      action: "create",
      data: {},
    });
    // Plain words, never "<action> <type> requires your approval" (e3c39721 §3).
    expect(result.reasoning).toBe(defaultApprovalSentence());
    expect(result.reasoning).not.toMatch(/entity|create/i);
  });
});

// ---------------------------------------------------------------------------
// Tests: ADMIN_ACTIONS constant
// ---------------------------------------------------------------------------

describe("ADMIN_ACTIONS", () => {
  it("includes workspace.update", () => {
    expect(ADMIN_ACTIONS).toContain("workspace.update");
  });

  it("includes workspace.delete", () => {
    expect(ADMIN_ACTIONS).toContain("workspace.delete");
  });

  it("includes agent lifecycle actions", () => {
    expect(ADMIN_ACTIONS).toContain("agent.create");
    expect(ADMIN_ACTIONS).toContain("agent.delete");
    expect(ADMIN_ACTIONS).toContain("agent.updateRole");
  });

  it("includes member management actions", () => {
    expect(ADMIN_ACTIONS).toContain("member.updateRole");
    expect(ADMIN_ACTIONS).toContain("member.remove");
    expect(ADMIN_ACTIONS).toContain("member.invite");
  });

  it("includes apiKey and intelligence actions", () => {
    expect(ADMIN_ACTIONS).toContain("apiKey.create");
    expect(ADMIN_ACTIONS).toContain("apiKey.revoke");
    expect(ADMIN_ACTIONS).toContain("intelligence.connect");
    expect(ADMIN_ACTIONS).toContain("intelligence.disconnect");
  });
});

// ---------------------------------------------------------------------------
// Tests: DEFAULT_AUTO_APPROVE
// ---------------------------------------------------------------------------

describe("DEFAULT_AUTO_APPROVE", () => {
  it("includes entity.create and entity.read", () => {
    expect(DEFAULT_AUTO_APPROVE).toContain("entity.create");
    expect(DEFAULT_AUTO_APPROVE).toContain("entity.read");
  });

  it("does not include any ADMIN_ACTIONS entries", () => {
    for (const adminAction of ADMIN_ACTIONS) {
      expect(DEFAULT_AUTO_APPROVE).not.toContain(adminAction);
    }
  });
});

// ---------------------------------------------------------------------------
// Tests: checkPermissionOrPropose — no-workspaceId short-circuit
// ---------------------------------------------------------------------------

describe("checkPermissionOrPropose — no workspaceId", () => {
  it("grants immediately when workspaceId is null (personal resource)", async () => {
    const result = await checkPermissionOrPropose({
      userId: "user-1",
      workspaceId: null,
      subjectType: "entity",
      action: "create",
      data: {},
    });
    expect(result).toEqual({ granted: true });
  });

  it("grants immediately when workspaceId is undefined", async () => {
    const result = await checkPermissionOrPropose({
      userId: "user-1",
      workspaceId: undefined,
      subjectType: "document",
      action: "create",
      data: {},
    });
    expect(result).toEqual({ granted: true });
  });
});

// ---------------------------------------------------------------------------
// Tests: filesystem path blocklist
// ---------------------------------------------------------------------------

describe("checkPermissionOrPropose — filesystem blocklist", () => {
  it("denies write to .env paths regardless of role", async () => {
    const result = await checkPermissionOrPropose({
      userId: "user-1",
      workspaceId: "ws-123",
      subjectType: "filesystem",
      action: "write",
      data: { path: "/home/user/project/.env.local" },
    });
    expect(result).toMatchObject({ denied: true });
    expect((result as { denied: true; reason: string }).reason).toMatch(
      /blocked/i
    );
  });

  it("denies write to synap-backend directory", async () => {
    const result = await checkPermissionOrPropose({
      userId: "user-1",
      workspaceId: "ws-123",
      subjectType: "filesystem",
      action: "write",
      data: { path: "/home/user/synap-backend/src/index.ts" },
    });
    expect(result).toMatchObject({ denied: true });
  });

  it("denies write to /etc/ system directory", async () => {
    const result = await checkPermissionOrPropose({
      userId: "user-1",
      workspaceId: "ws-123",
      subjectType: "filesystem",
      action: "write",
      data: { path: "/etc/passwd" },
    });
    expect(result).toMatchObject({ denied: true });
  });

  it("denies write to private key files", async () => {
    const result = await checkPermissionOrPropose({
      userId: "user-1",
      workspaceId: "ws-123",
      subjectType: "filesystem",
      action: "write",
      data: { path: "/home/user/.ssh/id_rsa" },
    });
    expect(result).toMatchObject({ denied: true });
  });
});

// ---------------------------------------------------------------------------
// Tests: CBAC capability enforcement
// ---------------------------------------------------------------------------

describe("checkPermissionOrPropose — CBAC (capability-based access control)", () => {
  beforeEach(() => {
    mockVerifyPermission.mockResolvedValue({ allowed: true });
  });

  it("denies when agent has capability list that excludes the requested action", async () => {
    setupAgentSelectSequence(
      { capabilities: ["entity.read"], writesRequireProposal: false },
      {}
    );

    const result = await checkPermissionOrPropose({
      ...BASE_OPTS,
      agentUserId: "agent-001",
      subjectType: "entity",
      action: "create",
    });

    expect(result).toMatchObject({ denied: true });
    expect((result as { denied: true; reason: string }).reason).toMatch(
      /capability/i
    );
  });

  it("allows when agent has exact match capability for requested action", async () => {
    setupAgentSelectSequence(
      {
        capabilities: ["entity.read", "entity.create"],
        writesRequireProposal: false,
      },
      { aiGovernance: { autoApproveFor: ["entity.create"] } }
    );

    const result = await checkPermissionOrPropose({
      ...BASE_OPTS,
      agentUserId: "agent-001",
      subjectType: "entity",
      action: "create",
    });

    expect("denied" in result).toBe(false);
  });

  it("allows when agent has wildcard capability entity.* for entity.create", async () => {
    setupAgentSelectSequence(
      { capabilities: ["entity.*"], writesRequireProposal: false },
      { aiGovernance: { autoApproveFor: ["entity.create"] } }
    );

    const result = await checkPermissionOrPropose({
      ...BASE_OPTS,
      agentUserId: "agent-001",
      subjectType: "entity",
      action: "create",
    });

    expect("denied" in result).toBe(false);
  });

  it("allows when agent has *.* global wildcard", async () => {
    setupAgentSelectSequence(
      { capabilities: ["*.*"], writesRequireProposal: false },
      { aiGovernance: { autoApproveFor: ["workspace.create"] } }
    );

    const result = await checkPermissionOrPropose({
      ...BASE_OPTS,
      agentUserId: "agent-001",
      subjectType: "workspace",
      action: "create",
    });

    // *.* passes CBAC, so the action proceeds to proposal/whitelist evaluation
    expect("denied" in result).toBe(false);
  });

  it("treats empty capabilities array as unrestricted (backwards compatibility)", async () => {
    setupAgentSelectSequence(
      { capabilities: [], writesRequireProposal: false },
      { aiGovernance: { autoApproveFor: ["entity.create"] } }
    );

    const result = await checkPermissionOrPropose({
      ...BASE_OPTS,
      agentUserId: "agent-001",
      subjectType: "entity",
      action: "create",
    });

    expect("denied" in result).toBe(false);
  });

  it("treats absent capabilities field as unrestricted", async () => {
    setupAgentSelectSequence(
      { writesRequireProposal: false },
      { aiGovernance: { autoApproveFor: ["entity.create"] } }
    );

    const result = await checkPermissionOrPropose({
      ...BASE_OPTS,
      agentUserId: "agent-001",
      subjectType: "entity",
      action: "create",
    });

    expect("denied" in result).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Tests: untrusted issuer (trust dimension)
// ---------------------------------------------------------------------------

describe("checkPermissionOrPropose — issuer trust", () => {
  beforeEach(() => {
    mockVerifyPermission.mockResolvedValue({ allowed: true });
  });

  it("proposes when issuer is untrusted, even though RBAC passes and there is no agent/AI source", async () => {
    const result = await checkPermissionOrPropose({
      ...BASE_OPTS,
      subjectType: "entity",
      action: "create",
      issuer: { kind: "view", trusted: false },
    });
    expect("granted" in result && result.granted === false).toBe(true);
    expect((result as { proposalId: string }).proposalId).toBeDefined();
  });

  it("ignores a spoofed source on an untrusted issuer — still proposes", async () => {
    const result = await checkPermissionOrPropose({
      ...BASE_OPTS,
      subjectType: "entity",
      action: "create",
      source: "user", // body-declared source must not buy direct access
      issuer: { kind: "view", trusted: false },
    });
    expect("granted" in result && result.granted === false).toBe(true);
  });

  it("grants directly when issuer is trusted (operator)", async () => {
    const result = await checkPermissionOrPropose({
      ...BASE_OPTS,
      subjectType: "entity",
      action: "create",
      issuer: { kind: "operator", trusted: true },
    });
    expect(result).toEqual({ granted: true });
  });

  it("preserves legacy behavior when no issuer is passed (grants)", async () => {
    const result = await checkPermissionOrPropose({
      ...BASE_OPTS,
      subjectType: "entity",
      action: "create",
    });
    expect(result).toEqual({ granted: true });
  });

  it("still denies an untrusted issuer when RBAC fails (deny precedes propose)", async () => {
    mockVerifyPermission.mockResolvedValue({
      allowed: false,
      reason: "no write role",
    });
    const result = await checkPermissionOrPropose({
      ...BASE_OPTS,
      subjectType: "entity",
      action: "create",
      issuer: { kind: "view", trusted: false },
    });
    expect("denied" in result && result.denied === true).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Tests: writesRequireProposal (assistant template)
// ---------------------------------------------------------------------------

describe("checkPermissionOrPropose — writesRequireProposal", () => {
  beforeEach(() => {
    mockVerifyPermission.mockResolvedValue({ allowed: true });
  });

  it("creates a proposal when assistant agent performs entity.create", async () => {
    setupAgentSelectSequence({ writesRequireProposal: true }, {});

    const result = await checkPermissionOrPropose({
      ...BASE_OPTS,
      agentUserId: "agent-assistant-1",
      subjectType: "entity",
      action: "create",
    });

    expect("granted" in result && result.granted === false).toBe(true);
    expect((result as { proposalId: string }).proposalId).toBeDefined();
  });

  it("creates a proposal when assistant agent performs document.update", async () => {
    setupAgentSelectSequence({ writesRequireProposal: true }, {});

    const result = await checkPermissionOrPropose({
      ...BASE_OPTS,
      agentUserId: "agent-assistant-1",
      subjectType: "document",
      action: "update",
    });

    expect("granted" in result && result.granted === false).toBe(true);
  });

  it("allows entity.read without proposal even with writesRequireProposal=true", async () => {
    setupAgentSelectSequence(
      { writesRequireProposal: true },
      { aiGovernance: { autoApproveFor: ["entity.read"] } }
    );

    const result = await checkPermissionOrPropose({
      ...BASE_OPTS,
      agentUserId: "agent-assistant-1",
      subjectType: "entity",
      action: "read",
    });

    // read is exempt from writesRequireProposal
    expect("denied" in result).toBe(false);
    if ("granted" in result) {
      expect(result.granted).toBe(true);
    }
  });

  it("allows search.* operations without proposal even with writesRequireProposal=true", async () => {
    setupAgentSelectSequence(
      { writesRequireProposal: true },
      { aiGovernance: { autoApproveFor: ["search.*"] } }
    );

    const result = await checkPermissionOrPropose({
      ...BASE_OPTS,
      agentUserId: "agent-assistant-1",
      subjectType: "search",
      action: "entities",
    });

    expect("denied" in result).toBe(false);
  });

  it("allows memory.recall without proposal even with writesRequireProposal=true", async () => {
    setupAgentSelectSequence(
      { writesRequireProposal: true },
      { aiGovernance: { autoApproveFor: ["memory.recall"] } }
    );

    const result = await checkPermissionOrPropose({
      ...BASE_OPTS,
      agentUserId: "agent-assistant-1",
      subjectType: "memory",
      action: "recall",
    });

    expect("denied" in result).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Tests: session-scoped force-propose (CRM hygiene maintenance agent)
//
// PROOF that a propose-only maintenance session flips an otherwise-auto-approved
// agent write into a reviewable proposal. The ONLY difference between the two
// tests is whether the run's focus session carries
// `metadata.governance.forceProposeWrites` — same agent, same write, same empty
// governance metadata (so entity.update lands on DEFAULT_AUTO_APPROVE, rung 8).
// ---------------------------------------------------------------------------

describe("checkPermissionOrPropose — session force-propose governance", () => {
  beforeEach(() => {
    mockVerifyPermission.mockResolvedValue({ allowed: true });
    // Clear call history too — this file has no global clearAllMocks, so the
    // short-circuit assertion below would otherwise see calls from sibling tests.
    mockFocusSessionFindFirst.mockReset().mockResolvedValue(undefined);
  });

  it("baseline: agent entity.update auto-approves (no session stamp)", async () => {
    setupAgentSelectSequence({}, {});

    const result = await checkPermissionOrPropose({
      ...BASE_OPTS,
      agentUserId: "agent-maintenance-1",
      subjectType: "entity",
      action: "update",
      sessionId: "sess-plain",
    });

    // entity.update ∈ DEFAULT_AUTO_APPROVE → granted, NOT a proposal. The
    // auto-approve path now also threads back the receipt id (events.proposal_id
    // stamp, 0231) — assert grant + a receipt id, not exact-equality.
    expect(result).toMatchObject({ granted: true });
    expect(
      (result as { autoApprovedProposalId?: string }).autoApprovedProposalId
    ).toEqual(expect.any(String));
  });

  it("stamped session forces the SAME write to a proposal", async () => {
    setupAgentSelectSequence({}, {});
    mockFocusSessionFindFirst.mockResolvedValue({
      metadata: { governance: { forceProposeWrites: true } },
    });

    const result = await checkPermissionOrPropose({
      ...BASE_OPTS,
      agentUserId: "agent-maintenance-1",
      subjectType: "entity",
      action: "update",
      sessionId: "sess-maintenance",
    });

    // Force-propose (rung 2.1) wins over DEFAULT_AUTO_APPROVE → proposal.
    expect("granted" in result && result.granted === false).toBe(true);
    expect((result as { proposalId: string }).proposalId).toBeDefined();
  });

  it("a TRIAL run's session (the rule lab) refuses the SAME write, even an auto-approved one", async () => {
    setupAgentSelectSequence({}, {});
    mockFocusSessionFindFirst.mockResolvedValue({
      metadata: { trial: { guidanceOverride: { a: "b" } } },
    });

    const result = await checkPermissionOrPropose({
      ...BASE_OPTS,
      agentUserId: "agent-drafter-1",
      subjectType: "entity",
      action: "update",
      sessionId: "sess-trial",
    });

    expect(result).toMatchObject({ denied: true });
    expect((result as { reason: string }).reason).toContain("trial run");
  });

  it("a trial session's OWN row (its progress, its close) is not refused as a trial write", async () => {
    setupAgentSelectSequence({}, {});
    mockFocusSessionFindFirst.mockResolvedValue({
      metadata: { trial: { guidanceOverride: { a: "b" } } },
    });

    const result = await checkPermissionOrPropose({
      ...BASE_OPTS,
      agentUserId: "agent-drafter-1",
      subjectType: "focus_session",
      action: "update",
      sessionId: "sess-trial",
      data: { id: "sess-trial", progress: 50 },
    });

    expect(
      "denied" in result &&
        (result as { reason?: string }).reason?.includes("trial run")
    ).toBeFalsy();
  });

  it("explicit forcePropose:true short-circuits the session lookup", async () => {
    setupAgentSelectSequence({}, {});

    const result = await checkPermissionOrPropose({
      ...BASE_OPTS,
      agentUserId: "agent-maintenance-1",
      subjectType: "entity",
      action: "update",
      forcePropose: true,
    });

    expect("granted" in result && result.granted === false).toBe(true);
    expect(mockFocusSessionFindFirst).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// Tests: lifecycle complete escape (ignoreSessionForcePropose + focus_session close)
//
// Agent all-writes (`writesRequireProposal: true`) proposes focus_session.update
// at decideAgentPolicy rung 5 before DEFAULT_AUTO_APPROVE. Approve now runs
// focus_session/update → completeFocusSession, but complete still prefers
// ignoreSessionForcePropose so the close auto-executes under all-writes.
// ---------------------------------------------------------------------------

describe("checkPermissionOrPropose — focus_session lifecycle close escape", () => {
  beforeEach(() => {
    mockVerifyPermission.mockResolvedValue({ allowed: true });
    mockFocusSessionFindFirst.mockReset().mockResolvedValue(undefined);
  });

  it("agent writesRequireProposal + focus_session close + ignoreSessionForcePropose → execute/granted", async () => {
    setupAgentSelectSequence({ writesRequireProposal: true }, {});

    const result = await checkPermissionOrPropose({
      ...BASE_OPTS,
      agentUserId: "agent-all-writes-1",
      subjectType: "focus_session",
      action: "update",
      data: { id: "sess-1", status: "closed" },
      sessionId: "sess-1",
      ignoreSessionForcePropose: true,
    });

    expect(result).toMatchObject({ granted: true });
    expect("proposalId" in result).toBe(false);
  });

  it("agent writesRequireProposal + focus_session close WITHOUT flag → still propose", async () => {
    setupAgentSelectSequence({ writesRequireProposal: true }, {});

    const result = await checkPermissionOrPropose({
      ...BASE_OPTS,
      agentUserId: "agent-all-writes-1",
      subjectType: "focus_session",
      action: "update",
      data: { id: "sess-1", status: "closed" },
      sessionId: "sess-1",
      // ignoreSessionForcePropose omitted
    });

    expect("granted" in result && result.granted === false).toBe(true);
    expect((result as { proposalId: string }).proposalId).toBeDefined();
  });

  it("flag does not escape non-close focus_session updates", async () => {
    setupAgentSelectSequence({ writesRequireProposal: true }, {});

    const result = await checkPermissionOrPropose({
      ...BASE_OPTS,
      agentUserId: "agent-all-writes-1",
      subjectType: "focus_session",
      action: "update",
      data: { id: "sess-1", status: "active", progress: 50 },
      ignoreSessionForcePropose: true,
    });

    expect("granted" in result && result.granted === false).toBe(true);
    expect((result as { proposalId: string }).proposalId).toBeDefined();
  });

  it("flag does not escape entity.update (not a focus_session close)", async () => {
    setupAgentSelectSequence({ writesRequireProposal: true }, {});

    const result = await checkPermissionOrPropose({
      ...BASE_OPTS,
      agentUserId: "agent-all-writes-1",
      subjectType: "entity",
      action: "update",
      data: { id: "ent-1", status: "closed" },
      ignoreSessionForcePropose: true,
    });

    expect("granted" in result && result.granted === false).toBe(true);
    expect((result as { proposalId: string }).proposalId).toBeDefined();
  });
});

// ---------------------------------------------------------------------------
// Tests: ADMIN_ACTIONS always-propose gate
// ---------------------------------------------------------------------------

describe("checkPermissionOrPropose — ADMIN_ACTIONS always propose", () => {
  beforeEach(() => {
    mockVerifyPermission.mockResolvedValue({ allowed: true });
  });

  it("creates a proposal for workspace.update even when not an assistant agent", async () => {
    // twin: writesRequireProposal=false, no capability restriction
    setupAgentSelectSequence(
      { writesRequireProposal: false, agentTemplate: "twin" },
      {}
    );

    const result = await checkPermissionOrPropose({
      ...BASE_OPTS,
      agentUserId: "agent-twin-1",
      subjectType: "workspace",
      action: "update",
    });

    expect("granted" in result && result.granted === false).toBe(true);
    expect((result as { proposalId: string }).proposalId).toBeDefined();
  });

  it("creates a proposal for workspace.update even when workspace has broad auto-approve override", async () => {
    // workspace overrides auto-approve to include workspace.update — should still propose
    setupAgentSelectSequence(
      { writesRequireProposal: false },
      {
        aiGovernance: { autoApproveFor: ["workspace.update", "entity.create"] },
      }
    );

    const result = await checkPermissionOrPropose({
      ...BASE_OPTS,
      agentUserId: "agent-001",
      subjectType: "workspace",
      action: "update",
    });

    // ADMIN_ACTIONS short-circuits before whitelist evaluation
    expect("granted" in result && result.granted === false).toBe(true);
  });

  it("creates a proposal for member.invite regardless of agent flags", async () => {
    setupAgentSelectSequence({ writesRequireProposal: false }, {});

    const result = await checkPermissionOrPropose({
      ...BASE_OPTS,
      agentUserId: "agent-001",
      subjectType: "member",
      action: "invite",
    });

    expect("granted" in result && result.granted === false).toBe(true);
  });

  it("creates a proposal for agent.create for twin agents (ADMIN_ACTIONS override twin flag)", async () => {
    // twin has writesRequireProposal=false but ADMIN_ACTIONS still gate
    setupAgentSelectSequence(
      { writesRequireProposal: false, agentTemplate: "twin" },
      {}
    );

    const result = await checkPermissionOrPropose({
      ...BASE_OPTS,
      agentUserId: "agent-twin-1",
      subjectType: "agent",
      action: "create",
    });

    expect("granted" in result && result.granted === false).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Tests: entity-create profile-existence guardrail (fail-fast)
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// Tests: F2 safety floor — per-user daily AGENT proposal cap
// ---------------------------------------------------------------------------

describe("checkPermissionOrPropose — agent proposal cap (F2 floor)", () => {
  beforeEach(() => {
    mockVerifyPermission.mockResolvedValue({ allowed: true });
    mockEmitAiDecision.mockClear();
  });

  /**
   * Mock the agent-row + workspace-settings selects (via `.limit`) AND the
   * agent daily-budget count query (the only select awaited directly, via
   * `.then`) so it resolves to `pendingCount` proposals already filed today.
   * `writesRequireProposal` forces the governance decision to "propose".
   */
  function setupAgentBudget(
    pendingCount: number,
    agentMetadata: Record<string, unknown> = { writesRequireProposal: true }
  ) {
    let callCount = 0;
    mockDbSelect.mockImplementation(() => {
      callCount++;
      const limitResult =
        callCount === 1
          ? [{ userType: "agent", agentMetadata }]
          : [{ settings: {} }];
      const b: Record<string, unknown> = {
        from: vi.fn(() => b),
        where: vi.fn(() => b),
        orderBy: vi.fn(() => b),
        limit: vi.fn().mockResolvedValue(limitResult),
        // The count query awaits the builder directly.
        then: (res: (v: unknown) => unknown, rej: (e: unknown) => unknown) =>
          Promise.resolve([{ count: pendingCount }]).then(res, rej),
      };
      return b;
    });
  }

  /**
   * Like `setupAgentBudget`, but also mocks `agentProposalCap`'s
   * recent-window trust query (D4a: `.select({ status })...orderBy(desc(
   * createdAt)).limit(CAP_TRUST_WINDOW)`, scored the same way as this test's
   * `mockRecentWindow` helper below — most-recent-first rows, the first
   * `windowApproved` of them APPROVED by a person, then any receipts, the
   * rest PENDING). Dispatches by
   * the SHAPE of the `.select({...})` field object rather than call order —
   * the real (unmocked) `resolveAgentGovernanceDecision`/`resolveGovernanceRule`
   * run their own `db.select(...)` calls in between, so a call-count-based
   * mock would silently mis-route once that ladder does more than one query.
   */
  function setupWeightedAgentBudget(opts: {
    pendingCount: number;
    windowTotal: number;
    /** FULL approvals by a person — nothing denied inside. */
    windowApproved: number;
    /**
     * Approvals the reviewer applied PER-ITEM (kept some, denied the rest).
     * Their `status` is `approved` like any other — only
     * `data.dispositions` distinguishes them, which the real query surfaces as
     * the `isPartial` boolean. These must NOT count toward the trust rate.
     */
    windowPartiallyApproved?: number;
    /**
     * `auto_approved` RECEIPTS: the pod's own decisions, never a person's.
     * The real query leaves them out of the window; the fake returns them
     * anyway, so the rate itself must not count them either.
     */
    windowReceipts?: number;
    agentMetadata?: Record<string, unknown>;
  }) {
    const {
      pendingCount,
      windowTotal,
      windowApproved,
      windowPartiallyApproved = 0,
      windowReceipts = 0,
      agentMetadata = { writesRequireProposal: true },
    } = opts;
    const windowRows = Array.from({ length: windowTotal }, (_, i) => {
      if (i < windowApproved) {
        return { status: "approved", isPartial: false };
      }
      if (i < windowApproved + windowPartiallyApproved) {
        return { status: "approved", isPartial: true };
      }
      if (i < windowApproved + windowPartiallyApproved + windowReceipts) {
        return { status: "auto_approved", isPartial: false };
      }
      return { status: "pending", isPartial: false };
    });
    mockDbSelect.mockImplementation((fields: Record<string, unknown> = {}) => {
      const keys = Object.keys(fields);
      const isTodayCountQuery = keys.length === 1 && keys[0] === "count";
      // Key on the FIELDS PRESENT, never on arity. The previous
      // `keys.length === 1 && keys[0] === "status"` broke the moment
      // `agentProposalCap` began selecting a second column: the branch
      // stopped matching, the trust window was never returned, and the
      // "proven agent" path silently stopped being exercised at all — a green
      // suite over an unrun code path.
      const isCapWindowQuery =
        keys.includes("status") && keys.includes("isPartial");
      const isAgentRowQuery = keys.includes("userType");
      const isWorkspaceRowQuery = keys.includes("settings");
      const b: Record<string, unknown> = {
        from: vi.fn(() => b),
        where: vi.fn(() => b),
        orderBy: vi.fn(() => b),
        limit: vi
          .fn()
          .mockResolvedValue(
            isAgentRowQuery
              ? [{ userType: "agent", agentMetadata }]
              : isWorkspaceRowQuery
                ? [{ settings: {} }]
                : isCapWindowQuery
                  ? windowRows
                  : []
          ),
        then: (res: (v: unknown) => unknown, rej: (e: unknown) => unknown) => {
          const row = isTodayCountQuery ? { count: pendingCount } : undefined;
          return Promise.resolve(row ? [row] : []).then(res, rej);
        },
      };
      return b;
    });
  }

  it("refuses the 11th agent proposal (10 already pending → denied)", async () => {
    setupAgentBudget(10);

    const result = await checkPermissionOrPropose({
      ...BASE_OPTS,
      agentUserId: "agent-runaway-1",
      subjectType: "entity",
      action: "create",
    });

    expect("denied" in result && result.denied === true).toBe(true);
    expect((result as { reason: string }).reason).toContain(
      "Agent proposal limit"
    );
    // The refusal must leave a HUMAN-facing record, not just a logger.warn:
    // past the cap the write neither executes nor proposes, so this event is
    // the ONLY row the runs feed can render (listAgentWriteRuns synthesises a
    // `blocked_by_policy` run from it). Without it a capped agent and a dead
    // agent are byte-identical from the UI.
    expect(mockEmitAiDecision).toHaveBeenCalledTimes(1);
    const emitted = mockEmitAiDecision.mock.calls[0][0] as {
      action: string;
      data: Record<string, unknown>;
    };
    expect(emitted.action).toBe("agent_write");
    expect(emitted.data).toMatchObject({
      kind: "agent_write",
      outcome: "refused",
      refusalReason: "capped",
      subjectType: "entity",
      writeAction: "create",
    });
  });

  it("still proposes when under the cap (9 pending → 10th is allowed to propose)", async () => {
    setupAgentBudget(9);

    const result = await checkPermissionOrPropose({
      ...BASE_OPTS,
      agentUserId: "agent-ok-1",
      subjectType: "entity",
      action: "create",
    });

    expect("granted" in result && result.granted === false).toBe(true);
    expect((result as { proposalId: string }).proposalId).toBeDefined();
  });

  it("counts per-AGENT, not per-owner: the budget query is scoped to THIS agent's id", async () => {
    setupAgentBudget(0);
    const eqSpy = vi.mocked(mockEq);
    eqSpy.mockClear();

    await checkPermissionOrPropose({
      ...BASE_OPTS,
      agentUserId: "agent-b",
      subjectType: "entity",
      action: "create",
    });

    // The daily-budget count query (and the trust-weight query) must filter on
    // THIS agent's id — not just the owning human — so a flooding agent A can
    // never eat agent B's separate budget.
    const agentIdArgs = eqSpy.mock.calls.map((c) => c[1]);
    expect(agentIdArgs).toContain("agent-b");
  });

  it("gives a proven agent (>=100 proposals, >=95% approve rate) a 3x (30 pending) ceiling", async () => {
    setupWeightedAgentBudget({
      pendingCount: 15,
      windowTotal: 100,
      windowApproved: 96,
    });

    const result = await checkPermissionOrPropose({
      ...BASE_OPTS,
      agentUserId: "agent-trusted-1",
      subjectType: "entity",
      action: "create",
    });

    // 15 pending is over the base cap of 10 but under the trusted 30 cap.
    expect("granted" in result && result.granted === false).toBe(true);
    expect((result as { proposalId: string }).proposalId).toBeDefined();
  });

  it("keeps the flat 10-pending cap for an agent that hasn't earned trust yet (same pending-count denied)", async () => {
    setupWeightedAgentBudget({
      pendingCount: 15,
      windowTotal: 100,
      windowApproved: 80, // 80% approve rate — below the 95% trust bar
    });

    const result = await checkPermissionOrPropose({
      ...BASE_OPTS,
      agentUserId: "agent-untrusted-1",
      subjectType: "entity",
      action: "create",
    });

    expect("denied" in result && result.denied === true).toBe(true);
    expect((result as { reason: string }).reason).toContain(
      "Agent proposal limit reached (10 pending)"
    );
  });

  it("does NOT grant the 3x ceiling on PARTIAL approvals (a gutted package is not an endorsement)", async () => {
    // 96 of 100 rows carry status `approved` — byte-identical to the
    // "proven agent" fixture above as far as `status` can see. But only 50 are
    // FULL approvals; the other 46 were applied per-item, with the reviewer
    // denying part of each package. Scoring those as approvals reads 96% and
    // hands the agent 3x throughput on the strength of work that was largely
    // thrown away. The real rate is 50%.
    setupWeightedAgentBudget({
      pendingCount: 15,
      windowTotal: 100,
      windowApproved: 50,
      windowPartiallyApproved: 46,
    });

    const result = await checkPermissionOrPropose({
      ...BASE_OPTS,
      agentUserId: "agent-gutted-1",
      subjectType: "entity",
      action: "create",
    });

    expect("denied" in result && result.denied === true).toBe(true);
    expect((result as { reason: string }).reason).toContain(
      "Agent proposal limit reached (10 pending)"
    );
  });

  it("does NOT grant the 3x ceiling on RECEIPTS (the pod's own auto-approvals are not a person's trust)", async () => {
    // 96 of 100 rows are `auto_approved` receipts: writes the policy let run.
    // Counted as approvals they read 96% and handed the agent a 3x cap on the
    // strength of its own lane (research fbb1eef7, W3). Only a person's
    // approvals are evidence, and there are none here.
    setupWeightedAgentBudget({
      pendingCount: 15,
      windowTotal: 100,
      windowApproved: 0,
      windowReceipts: 96,
    });

    const result = await checkPermissionOrPropose({
      ...BASE_OPTS,
      agentUserId: "agent-receipts-1",
      subjectType: "entity",
      action: "create",
    });

    expect("denied" in result && result.denied === true).toBe(true);
    expect((result as { reason: string }).reason).toContain(
      "Agent proposal limit reached (10 pending)"
    );
  });

  it("exempts governance.* meta-proposals from the daily cap entirely", async () => {
    // Budget already exhausted (10 filed today) — a normal proposal would be denied.
    setupAgentBudget(10);

    const result = await checkPermissionOrPropose({
      ...BASE_OPTS,
      agentUserId: "agent-governance-1",
      subjectType: "governance",
      action: "governance.widen_lane",
    });

    expect("granted" in result && result.granted === false).toBe(true);
    expect((result as { proposalId: string }).proposalId).toBeDefined();
  });

  // -------------------------------------------------------------------------
  // THE REFUSAL IS THE DOOR — a capped write files (and returns) the remedy.
  //
  // The defect these pin: the refusal named a remedy in prose ("raise its cap
  // via a governance ceiling") that pointed at NOTHING CALLABLE, so an agent
  // that went looking reported the cap as an unconfigurable runtime constant.
  // -------------------------------------------------------------------------
  describe("files a cap-raise request and returns its link", () => {
    beforeEach(() => {
      mockRequestRaiseProposalCap.mockReset();
      mockRequestRaiseProposalCap.mockResolvedValue(null);
      process.env.PUBLIC_URL = "https://pod.test";
    });

    it("refused at the cap → ONE cap-raise request is filed, with the gate's OWN pending/cap numbers", async () => {
      setupAgentBudget(10);
      mockRequestRaiseProposalCap.mockResolvedValue({
        proposalId: "prop-cap-raise-1",
        deduped: false,
        cap: 10,
        proposedLimit: 15,
      });

      const result = await checkPermissionOrPropose({
        ...BASE_OPTS,
        agentUserId: "agent-capped-1",
        subjectType: "entity",
        action: "create",
      });

      expect("denied" in result && result.denied === true).toBe(true);
      expect(mockRequestRaiseProposalCap).toHaveBeenCalledTimes(1);
      // The filer must be handed the numbers the refusal QUOTES, never left to
      // re-query: a re-read could return a different count and the request and
      // the message would then disagree about why the agent is blocked.
      expect(mockRequestRaiseProposalCap).toHaveBeenCalledWith(
        "agent-capped-1",
        { pendingCount: 10, cap: 10 }
      );
    });

    it("the refusal REASON says nothing was written, links the request, and names the alternative", async () => {
      setupAgentBudget(10);
      mockRequestRaiseProposalCap.mockResolvedValue({
        proposalId: "prop-cap-raise-2",
        deduped: false,
        cap: 10,
        proposedLimit: 15,
      });

      const result = await checkPermissionOrPropose({
        ...BASE_OPTS,
        agentUserId: "agent-capped-2",
        subjectType: "entity",
        action: "create",
      });

      const reason = (result as { reason: string }).reason;
      // Plain words, all three facts. Asserted as VALUES that reached the
      // string — not "a link field is declared somewhere".
      expect(reason).toContain("Nothing was written");
      expect(reason).toContain("waiting for your review");
      expect(reason).toContain("https://pod.test/open/prop-cap-raise-2");
      expect(reason).toContain("raise this agent's limit to 15");
      expect(reason).toContain(
        "review or clear this agent's pending proposals"
      );
      // Every door surfaces `reason`, which is why the link rides IN it; the
      // structured fields are the extra for doors that can render a link.
      expect(
        (result as { capRaiseProposalId?: string }).capRaiseProposalId
      ).toBe("prop-cap-raise-2");
      expect((result as { capRaiseReviewUrl?: string }).capRaiseReviewUrl).toBe(
        "https://pod.test/open/prop-cap-raise-2"
      );
    });

    it("a SECOND refusal points at the SAME request — no duplicate row", async () => {
      // The filer dedupes (one open request per agent) and reports it with
      // `deduped: true`. The refusal must still hand back the link, so a
      // flooding agent is told where the remedy is on every single attempt.
      mockRequestRaiseProposalCap.mockResolvedValue({
        proposalId: "prop-cap-raise-3",
        deduped: true,
        cap: 10,
        proposedLimit: 15,
      });

      setupAgentBudget(10);
      const first = await checkPermissionOrPropose({
        ...BASE_OPTS,
        agentUserId: "agent-flooding",
        subjectType: "entity",
        action: "create",
      });
      setupAgentBudget(10);
      const second = await checkPermissionOrPropose({
        ...BASE_OPTS,
        agentUserId: "agent-flooding",
        subjectType: "entity",
        action: "update",
      });

      expect(
        (first as { capRaiseProposalId?: string }).capRaiseProposalId
      ).toBe("prop-cap-raise-3");
      expect(
        (second as { capRaiseProposalId?: string }).capRaiseProposalId
      ).toBe("prop-cap-raise-3");
      expect((second as { reason: string }).reason).toContain(
        "https://pod.test/open/prop-cap-raise-3"
      );
    });

    it("nothing owed (a ceiling already covers the raise) → plain refusal, no dangling link", async () => {
      setupAgentBudget(10);
      mockRequestRaiseProposalCap.mockResolvedValue(null);

      const result = await checkPermissionOrPropose({
        ...BASE_OPTS,
        agentUserId: "agent-covered",
        subjectType: "entity",
        action: "create",
      });

      const reason = (result as { reason: string }).reason;
      expect(reason).toContain("Agent proposal limit reached (10 pending)");
      expect(reason).toContain("Nothing was written");
      expect(reason).not.toContain("/open/");
      expect(
        (result as { capRaiseProposalId?: string }).capRaiseProposalId
      ).toBeUndefined();
    });

    it("BOTH refusal branches teach the plan door — one call, one slot", async () => {
      // The observed live failure: an agent told only "raise the cap or clear
      // the queue" filed its structure one object at a time and re-created two
      // playbooks. The third way out must be in the refusal itself, on the
      // filed branch AND the degraded branch — an agent that hits the cap while
      // the filer is down needs the cheaper path most of all.
      setupAgentBudget(10);
      mockRequestRaiseProposalCap.mockResolvedValue({
        proposalId: "prop-cap-raise-plan",
        deduped: false,
        cap: 10,
        proposedLimit: 15,
      });
      const filed = await checkPermissionOrPropose({
        ...BASE_OPTS,
        agentUserId: "agent-plan-hint",
        subjectType: "entity",
        action: "create",
      });

      setupAgentBudget(10);
      mockRequestRaiseProposalCap.mockResolvedValue(null);
      const plain = await checkPermissionOrPropose({
        ...BASE_OPTS,
        agentUserId: "agent-plan-hint-2",
        subjectType: "entity",
        action: "create",
      });

      for (const result of [filed, plain]) {
        const reason = (result as { reason: string }).reason;
        expect(reason).toContain("ONE plan instead of N proposals");
        expect(reason).toContain("synap_capture");
        expect(reason).toContain("costs one slot");
      }
    });

    it("a filer failure degrades to the plain refusal — it can never turn a refusal into a throw", async () => {
      setupAgentBudget(10);
      mockRequestRaiseProposalCap.mockRejectedValue(new Error("db down"));

      const result = await checkPermissionOrPropose({
        ...BASE_OPTS,
        agentUserId: "agent-filer-down",
        subjectType: "entity",
        action: "create",
      });

      expect("denied" in result && result.denied === true).toBe(true);
      expect((result as { reason: string }).reason).toContain(
        "Agent proposal limit reached (10 pending)"
      );
    });

    it("the refusal LEDGER row carries the request id and a fixHint that names it", async () => {
      setupAgentBudget(10);
      mockEmitAiDecision.mockClear();
      mockRequestRaiseProposalCap.mockResolvedValue({
        proposalId: "prop-cap-raise-4",
        deduped: false,
        cap: 10,
        proposedLimit: 15,
      });

      await checkPermissionOrPropose({
        ...BASE_OPTS,
        agentUserId: "agent-ledger",
        subjectType: "entity",
        action: "create",
      });

      const emitted = mockEmitAiDecision.mock.calls[0][0] as {
        data: Record<string, unknown>;
      };
      // The existing blocked_by_policy ledger row is INTACT, plus the remedy.
      expect(emitted.data).toMatchObject({
        outcome: "refused",
        refusalReason: "capped",
        capRaiseProposalId: "prop-cap-raise-4",
      });
      expect(emitted.data.fixHint).toContain("Approve the pending request");
    });

    it("the cap-raise is NEVER filed for a write the cap does not block", async () => {
      // Under the cap the write proposes normally — filing a raise request for
      // an agent that is not blocked would put noise in the human's queue.
      setupAgentBudget(9);

      await checkPermissionOrPropose({
        ...BASE_OPTS,
        agentUserId: "agent-under-cap",
        subjectType: "entity",
        action: "create",
      });

      expect(mockRequestRaiseProposalCap).not.toHaveBeenCalled();
    });

    it("a governance.* meta-proposal is exempt from the cap, so the raise can always be reviewed", async () => {
      // THE DESIGN'S LOAD-BEARING EXEMPTION. If a governance meta-proposal
      // counted against the cap, a fully blocked agent could never get a
      // governance change in front of its owner at all.
      setupAgentBudget(10);

      const result = await checkPermissionOrPropose({
        ...BASE_OPTS,
        agentUserId: "agent-meta",
        subjectType: "governance",
        action: "governance.widen_lane",
      });

      expect("granted" in result && result.granted === false).toBe(true);
      expect(mockRequestRaiseProposalCap).not.toHaveBeenCalled();
    });
  });
});

describe("checkPermissionOrPropose — legacy AI-sourced path (no agentUserId)", () => {
  beforeEach(() => {
    mockVerifyPermission.mockResolvedValue({ allowed: true });
  });

  /**
   * An anonymous-principal AUTO-EXECUTE. The write is granted (unchanged), and
   * — new in this wave — an AUTO_APPROVED receipt row is minted so the write is
   * COUNTABLE. It used to be a bare `{ granted: true }` with no row, no session
   * and no attribution at all. Asserting both halves is strictly stronger than
   * the `toEqual({ granted: true })` these assertions used to make.
   */
  function expectAnonymousAutoExecute(result: unknown) {
    expect(result).toMatchObject({ granted: true });
    expect(
      (result as { autoApprovedProposalId?: string }).autoApprovedProposalId
    ).toBeDefined();
  }

  function setupWorkspaceSettings(settings: Record<string, unknown>) {
    // Chainable + thenable so the personal-agent attribution lookup
    // (`.orderBy().limit()`) and the agent daily-budget count query
    // (`.select().from().where()` awaited directly → []) both work on the
    // legacy AI-sourced propose path.
    mockDbSelect.mockImplementation(() => {
      const b: Record<string, unknown> = {
        from: vi.fn(() => b),
        where: vi.fn(() => b),
        orderBy: vi.fn(() => b),
        limit: vi.fn().mockResolvedValue([{ settings }]),
        then: (res: (v: unknown) => unknown, rej: (e: unknown) => unknown) =>
          Promise.resolve([]).then(res, rej),
      };
      return b;
    });
  }

  it("auto-approves an AI-sourced context.link when the workspace autoApproveFor whitelists context.*", async () => {
    setupWorkspaceSettings({
      aiGovernance: { autoApproveFor: ["context.*"], autoApprove: false },
    });

    const result = await checkPermissionOrPropose({
      ...BASE_OPTS,
      source: "intelligence",
      subjectType: "context",
      action: "link",
      data: { id: "ctx-1" },
    });

    expectAnonymousAutoExecute(result);
  });

  it("auto-approves an AI-sourced entity.create when the workspace autoApproveFor whitelists entity.create", async () => {
    setupWorkspaceSettings({
      aiGovernance: { autoApproveFor: ["entity.create"], autoApprove: false },
    });

    const result = await checkPermissionOrPropose({
      ...BASE_OPTS,
      source: "intelligence",
      subjectType: "entity",
      action: "create",
      data: { title: "New contact" },
    });

    expectAnonymousAutoExecute(result);
  });

  it("still proposes an AI-sourced entity.delete even though autoApproveFor whitelists it (destructive floor)", async () => {
    setupWorkspaceSettings({
      aiGovernance: {
        autoApproveFor: ["entity.delete", "entity.*"],
        autoApprove: false,
      },
    });

    const result = await checkPermissionOrPropose({
      ...BASE_OPTS,
      source: "intelligence",
      subjectType: "entity",
      action: "delete",
      data: { id: "ent-xyz" },
    });

    expect("granted" in result && result.granted === false).toBe(true);
    expect((result as { proposalId: string }).proposalId).toBeDefined();
  });

  it("proposes an AI-sourced action that is in neither autoApproveFor nor legacy aiAutoApprove", async () => {
    setupWorkspaceSettings({
      aiGovernance: { autoApproveFor: ["search.*"], autoApprove: false },
    });

    const result = await checkPermissionOrPropose({
      ...BASE_OPTS,
      source: "intelligence",
      subjectType: "view",
      action: "update",
      data: { id: "view-1" },
    });

    expect("granted" in result && result.granted === false).toBe(true);
  });

  it("ONE-STORE (Phase B #1 must-fix): auto-approves an AI-sourced action via a governance_rules row even when the JSONB autoApproveFor does NOT cover it", async () => {
    // The legacy-AI path used to read settings.aiGovernance.autoApproveFor
    // DIRECTLY — a second concurrent store. It must now consult the SAME
    // governance_rules table the agentUserId path's resolver reads. Proof:
    // the JSONB here explicitly does NOT whitelist "view.update" (only
    // "search.*"), yet an active governance_rules row for it still
    // auto-approves — the JSONB is provably NOT what decided this.
    const ruleRow = {
      principalKind: "any",
      scopeKind: "workspace",
      targetKind: "action",
      targetPattern: "view.update",
      targetProfile: null,
      verdict: "auto",
      createdAt: new Date(),
    };
    mockDbSelect.mockImplementation(() => {
      const b: Record<string, unknown> = {
        from: vi.fn(() => b),
        where: vi.fn(() => b),
        orderBy: vi.fn(() => b),
        // Workspace-settings lookup (`.limit(1)` chain).
        limit: vi.fn().mockResolvedValue([
          {
            settings: {
              aiGovernance: {
                autoApproveFor: ["search.*"],
                autoApprove: false,
              },
            },
          },
        ]),
        // governance_rules lookup (`resolveGovernanceRule` — awaited directly,
        // no `.limit()`).
        then: (res: (v: unknown) => unknown, rej: (e: unknown) => unknown) =>
          Promise.resolve([ruleRow]).then(res, rej),
      };
      return b;
    });

    const result = await checkPermissionOrPropose({
      ...BASE_OPTS,
      source: "intelligence",
      subjectType: "view",
      action: "update",
      data: { id: "view-1" },
    });

    expectAnonymousAutoExecute(result);
  });

  it("forcePropose always proposes even for a whitelisted AI-sourced action", async () => {
    setupWorkspaceSettings({
      aiGovernance: { autoApproveFor: ["entity.create"], autoApprove: false },
    });

    const result = await checkPermissionOrPropose({
      ...BASE_OPTS,
      source: "intelligence",
      subjectType: "entity",
      action: "create",
      data: { title: "New contact" },
      forcePropose: true,
    });

    expect("granted" in result && result.granted === false).toBe(true);
  });

  it("preserves legacy behavior: aiAutoApprove=true still auto-approves an action outside the modern whitelist", async () => {
    setupWorkspaceSettings({
      aiGovernance: { autoApprove: true },
    });

    const result = await checkPermissionOrPropose({
      ...BASE_OPTS,
      source: "intelligence",
      subjectType: "view",
      action: "update",
      data: { id: "view-1" },
    });

    expectAnonymousAutoExecute(result);
  });

  /**
   * THE FLOORS, TESTED AT THE DOOR — not over `decideAgentPolicy`.
   *
   * `command.execute` runs `execFileSync("/bin/sh", ["-c", command])` inside
   * the API container (`routers/hub-protocol/rest/commands.ts`). Rung 2.06 in
   * `decideAgentPolicy` floors it — but ONLY on the agentUserId branch. At the
   * REST door, `agentUserId = body.agentUserId ?? c.get("agentUserId")`; an
   * unattributed `user_pat` / `hub_inbound` key resolves it to undefined and
   * the call lands HERE, where `decideAgentPolicy` is never invoked.
   *
   * A unit test over the pure function cannot see that gap — it proves the
   * floor in a function the reachable path does not call, which is the
   * "tests pinned the same lie" defect. These exercise the reachable path:
   * `source: "intelligence"` with NO `agentUserId`, under each of the two
   * levers that still grant here.
   *
   * Same for `HUMAN_GATE_EVENT_KEYS` (rung 2.05), which had the identical
   * pre-existing gap.
   */
  it("FLOOR: command.execute proposes on the legacy path even when a governance_rules row verdicts auto", async () => {
    // The exact lever rung 2.06's unit test claims cannot widen it. Before the
    // legacy-path mirror, this returned { granted: true } — a shell, granted to
    // an unattributed caller, by a row a trusted agent can earn.
    const ruleRow = {
      principalKind: "any",
      scopeKind: "workspace",
      targetKind: "action",
      targetPattern: "command.execute",
      targetProfile: null,
      verdict: "auto",
      createdAt: new Date(),
    };
    mockDbSelect.mockImplementation(() => {
      const b: Record<string, unknown> = {
        from: vi.fn(() => b),
        where: vi.fn(() => b),
        orderBy: vi.fn(() => b),
        limit: vi
          .fn()
          .mockResolvedValue([
            { settings: { aiGovernance: { autoApprove: false } } },
          ]),
        then: (res: (v: unknown) => unknown, rej: (e: unknown) => unknown) =>
          Promise.resolve([ruleRow]).then(res, rej),
      };
      return b;
    });

    const result = await checkPermissionOrPropose({
      ...BASE_OPTS,
      source: "intelligence",
      subjectType: "command",
      action: "execute",
      data: { command: "cat /etc/passwd" },
    });

    expect("granted" in result && result.granted === false).toBe(true);
  });

  it("FLOOR: command.execute proposes on the legacy path even when aiAutoApprove=true", async () => {
    // The second lever, and the one already pinned as live behaviour by
    // "preserves legacy behavior: aiAutoApprove=true still auto-approves an
    // action outside the modern whitelist" directly above. `command.execute`
    // is outside the modern whitelist, so before the mirror it took exactly
    // that path to { granted: true }.
    setupWorkspaceSettings({ aiGovernance: { autoApprove: true } });

    const result = await checkPermissionOrPropose({
      ...BASE_OPTS,
      source: "intelligence",
      subjectType: "command",
      action: "execute",
      data: { command: "cat /etc/passwd" },
    });

    expect("granted" in result && result.granted === false).toBe(true);
  });

  it("FLOOR: a LOOSENING settings.update proposes on the legacy path even when aiAutoApprove=true", async () => {
    // The unified settings door's loosening floor, mirrored on the anonymous
    // path: raising a ceiling (or widening a rule / posture:auto / any revoke)
    // is always a human decision. `aiAutoApprove=true` is the legacy lever that
    // auto-approves any action outside the modern whitelist — exactly the hole
    // the floor closes (same class as command.execute above).
    setupWorkspaceSettings({ aiGovernance: { autoApprove: true } });

    const result = await checkPermissionOrPropose({
      ...BASE_OPTS,
      source: "intelligence",
      subjectType: "settings",
      action: "update",
      data: {
        store: "governance_ceilings",
        op: "set",
        axis: "pending_proposal_cap",
        limitValue: 50,
      },
    } as unknown as Parameters<typeof checkPermissionOrPropose>[0]);

    expect("granted" in result && result.granted === false).toBe(true);
  });

  it("FLOOR: a human gate (dev.plan_approval) proposes on the legacy path under both levers", async () => {
    // Pre-existing gap of the same class — rung 2.05 is likewise unreachable
    // from here. An agent that could auto-approve its own plan gate has
    // deleted the gate and kept the paperwork.
    setupWorkspaceSettings({ aiGovernance: { autoApprove: true } });

    const viaToggle = await checkPermissionOrPropose({
      ...BASE_OPTS,
      source: "intelligence",
      subjectType: "dev",
      action: "plan_approval",
      data: { plan: "ship it" },
    });
    expect("granted" in viaToggle && viaToggle.granted === false).toBe(true);

    const ruleRow = {
      principalKind: "any",
      scopeKind: "workspace",
      targetKind: "action",
      targetPattern: "dev.plan_approval",
      targetProfile: null,
      verdict: "auto",
      createdAt: new Date(),
    };
    mockDbSelect.mockImplementation(() => {
      const b: Record<string, unknown> = {
        from: vi.fn(() => b),
        where: vi.fn(() => b),
        orderBy: vi.fn(() => b),
        limit: vi
          .fn()
          .mockResolvedValue([
            { settings: { aiGovernance: { autoApprove: false } } },
          ]),
        then: (res: (v: unknown) => unknown, rej: (e: unknown) => unknown) =>
          Promise.resolve([ruleRow]).then(res, rej),
      };
      return b;
    });

    const viaRule = await checkPermissionOrPropose({
      ...BASE_OPTS,
      source: "intelligence",
      subjectType: "dev",
      action: "plan_approval",
      data: { plan: "ship it" },
    });
    expect("granted" in viaRule && viaRule.granted === false).toBe(true);
  });

  it("the floors TIGHTEN ONLY — an ordinary AI-sourced write still auto-approves via both levers", async () => {
    // Guards the mirror against over-reach: if `isArbitraryExecution` were
    // computed from the bare verb, `automation.execute` would land here as a
    // proposal and every automation run would need a human.
    setupWorkspaceSettings({ aiGovernance: { autoApprove: true } });

    const automation = await checkPermissionOrPropose({
      ...BASE_OPTS,
      source: "intelligence",
      subjectType: "automation",
      action: "execute",
      data: { id: "auto-1" },
    });
    expectAnonymousAutoExecute(automation);

    const capability = await checkPermissionOrPropose({
      ...BASE_OPTS,
      source: "intelligence",
      subjectType: "capability",
      action: "execute",
      data: { id: "cap-1" },
    });
    expectAnonymousAutoExecute(capability);
  });
});

/**
 * ONE ENGINE — the legacy AI-source path (the ANONYMOUS PRINCIPAL) now routes
 * through `decideAgentPolicy` instead of hand-mirroring part of the ladder.
 *
 * Every test here drives the REACHABLE DOOR (`checkPermissionOrPropose` with
 * `agentUserId` undefined and `source: "intelligence"`), never the pure engine
 * — a floor proven only over `decideAgentPolicy` is proven in a function this
 * path did not call, which is exactly the defect being fixed.
 */
describe("checkPermissionOrPropose — anonymous principal routed through decideAgentPolicy", () => {
  /** Records every `.select({...})` field-shape the door asks for. */
  let selectShapes: string[][];
  /** Records every row handed to `db.insert(...).values(...)`. */
  let insertedRows: Record<string, unknown>[];

  /**
   * Dispatch db reads by the SHAPE of each `.select({...})` (mirrors the agent
   * path's origin-trust harness). `workspaceSettings` feeds the deprecated
   * `aiAutoApprove` toggle; `ruleRow` feeds rung 2.8; `channel` feeds rung 2.55.
   */
  function setupAnonymousFlow(opts: {
    workspaceSettings?: Record<string, unknown>;
    ruleRow?: Record<string, unknown> | null;
    channel?: { channelType: string; externalSource?: string | null } | null;
  }) {
    selectShapes = [];
    mockDbSelect.mockImplementation((fields: Record<string, unknown> = {}) => {
      const keys = Object.keys(fields);
      selectShapes.push(keys);
      let rows: unknown[] = [];
      if (keys.includes("settings")) {
        rows = [{ settings: opts.workspaceSettings ?? {} }];
      } else if (keys.length === 1 && keys[0] === "channelId") {
        // resolveActingChannelId: sourceMessageId → messages.channelId
        rows = opts.channel ? [{ channelId: "chan-acting" }] : [];
      } else if (keys.includes("channelType")) {
        // resolveOriginTrust: the channels row
        rows = opts.channel
          ? [
              {
                channelType: opts.channel.channelType,
                externalSource: opts.channel.externalSource ?? null,
                workspaceId: null,
              },
            ]
          : [];
      } else {
        // governance_rules (awaited directly, no `.limit()`) → the rule row.
        rows = opts.ruleRow ? [opts.ruleRow] : [];
      }
      const b: Record<string, unknown> = {
        from: vi.fn(() => b),
        where: vi.fn(() => b),
        orderBy: vi.fn(() => b),
        limit: vi.fn().mockResolvedValue(rows),
        then: (res: (v: unknown) => unknown, rej: (e: unknown) => unknown) =>
          Promise.resolve(rows).then(res, rej),
      };
      return b;
    });
  }

  beforeEach(() => {
    mockVerifyPermission.mockResolvedValue({ allowed: true });
    mockFocusSessionFindFirst.mockReset().mockResolvedValue(undefined);
    insertedRows = [];
    mockDbInsert.mockImplementation(() => ({
      values: vi.fn((row: Record<string, unknown>) => {
        insertedRows.push(row);
        return {
          returning: vi.fn().mockResolvedValue([{ id: "receipt-anon-1" }]),
        };
      }),
    }));
  });

  afterEach(() => {
    // This file has no global mock reset, and `mockDbInsert`'s default
    // implementation is installed once inside the `vi.mock` factory — so an
    // override here would leak into every later test. Put it back.
    mockDbInsert.mockImplementation(() => ({
      values: vi.fn().mockReturnThis(),
      returning: vi.fn().mockResolvedValue([{ id: "restored-insert" }]),
      catch: vi.fn().mockReturnThis(),
    }));
  });

  const anonymousWrite = (over: Record<string, unknown> = {}) =>
    checkPermissionOrPropose({
      ...BASE_OPTS,
      source: "intelligence" as const,
      subjectType: "entity" as const,
      action: "create" as const,
      data: { id: "ent-anon", title: "Anonymous write" },
      ...over,
    });

  // ── rung 2.55 UNTRUSTED ORIGIN — the fix ────────────────────────────────

  it("rung 2.55: an EXTERNAL acting channel now PROPOSES an otherwise-auto anonymous write", async () => {
    // Before this change the anonymous path resolved no acting channel at all,
    // so `entity.create` (in DEFAULT_AUTO_APPROVE) auto-executed no matter what
    // channel the instruction came from — a third-party bridge message could
    // silently mutate the pod.
    setupAnonymousFlow({ channel: { channelType: "external" } });

    const result = await anonymousWrite({ sourceMessageId: "msg-ext-anon" });

    expect("granted" in result && result.granted === false).toBe(true);
    expect((result as { proposalId: string }).proposalId).toBeDefined();
  });

  it("rung 2.55: a trusted PERSONAL acting channel leaves the anonymous write auto-executing", async () => {
    setupAnonymousFlow({ channel: { channelType: "personal" } });

    const result = await anonymousWrite({
      sourceMessageId: "msg-personal-anon",
    });

    expect(result).toMatchObject({ granted: true });
  });

  it("rung 2.55: no acting channel → the rung no-ops (auto write unchanged)", async () => {
    setupAnonymousFlow({ channel: { channelType: "external" } }); // never read

    const result = await anonymousWrite(); // no sourceMessageId, no channelId

    expect(result).toMatchObject({ granted: true });
  });

  // ── rung 2.56 DAILY WRITE CEILING — DELIBERATELY DEFERRED ───────────────

  it("rung 2.56 does NOT fire for the anonymous principal — no write count is taken and the write still auto-executes", async () => {
    // PINNED ON PURPOSE. A stored daily ceiling is a finite limit and one bulk
    // capture auto-approves ~1,600 `entity.create` rows, so adopting this rung
    // here would silently start queueing proposals mid-capture. The ceiling is
    // also keyed on an AGENT ID, which does not exist on this path.
    //
    // What this asserts is mechanical, not a category claim: the door issues NO
    // count-shaped query (`.select({ n })`, the shape `countAgentWritesTodayUtc`
    // uses) and the write is granted. If a future "tightening" wires a ceiling
    // in here, this test fails and the decision gets made deliberately.
    setupAnonymousFlow({});

    const results = [];
    for (let i = 0; i < 3; i++) {
      results.push(await anonymousWrite({ data: { id: `bulk-${i}` } }));
    }

    for (const r of results) expect(r).toMatchObject({ granted: true });
    expect(
      selectShapes.some((keys) => keys.length === 1 && keys[0] === "n")
    ).toBe(false);
  });

  // ── rung 5 has no reachable source; rung 2.8 is the operator's door ──────

  it("a governance_rules row verdicting `propose` now beats the deprecated aiAutoApprove toggle", async () => {
    // `writesRequireProposal` (rung 5) lives ONLY on `users.agentMetadata`, so
    // an anonymous principal has no key to read it from — there is no
    // workspace-level equivalent. The operator-facing way to say "every
    // unattributed AI write must be reviewed" is a `governance_rules` row.
    //
    // That row was previously HALF-honoured: it excluded the action from the
    // hand-mirrored whitelist, and then the `aiAutoApprove` toggle granted the
    // write anyway. Routing through the engine makes rung 2.8 authoritative.
    setupAnonymousFlow({
      workspaceSettings: { aiGovernance: { autoApprove: true } },
      ruleRow: {
        principalKind: "any",
        scopeKind: "workspace",
        targetKind: "action",
        targetPattern: "entity.create",
        targetProfile: null,
        verdict: "propose",
        createdAt: new Date(),
      },
    });

    const result = await anonymousWrite();

    expect("granted" in result && result.granted === false).toBe(true);
  });

  // ── (d) COUNTABILITY — the receipt + its anonymous marker ────────────────

  it('mints an AUTO_APPROVED receipt marked `principal: "anonymous"`, with agentUserId left NULL', async () => {
    setupAnonymousFlow({});

    const result = await anonymousWrite();

    expect(result).toMatchObject({
      granted: true,
      autoApprovedProposalId: "receipt-anon-1",
    });

    const receipt = insertedRows.at(-1) as Record<string, unknown>;
    expect(receipt.status).toBe("auto_approved");
    expect(receipt.targetType).toBe("entity");
    expect(receipt.proposalType).toBe("entity.create");
    // The authenticated bearer is the only principal there is…
    expect(receipt.createdBy).toBe("user-abc");
    // …and this row must never be counted as AGENT conduct.
    expect(receipt.agentUserId).toBeUndefined();
    const autoApprove = (receipt.data as Record<string, unknown>)
      ._autoApprove as Record<string, unknown>;
    // THE MARKER — positive and greppable. The agent path never sets it.
    expect(autoApprove.principal).toBe("anonymous");
    expect(autoApprove.matchedPattern).toBe("entity.create");
    // No rule decided (rung 8 did) — so no rule is named.
    expect(autoApprove.governanceRuleId).toBeUndefined();
  });

  it("the receipt names the governance_rules row when rung 2.8 is what auto-approved it", async () => {
    setupAnonymousFlow({
      ruleRow: {
        id: "rule-anon-7",
        principalKind: "any",
        scopeKind: "workspace",
        targetKind: "action",
        targetPattern: "entity.create",
        targetProfile: null,
        verdict: "auto",
        createdAt: new Date(),
      },
    });

    const result = await anonymousWrite();

    expect(result).toMatchObject({ granted: true });
    const autoApprove = (
      (insertedRows.at(-1) as Record<string, unknown>).data as Record<
        string,
        unknown
      >
    )._autoApprove as Record<string, unknown>;
    expect(autoApprove.governanceRuleId).toBe("rule-anon-7");
  });

  it("a receipt INSERT failure never fails the write it is auditing", async () => {
    setupAnonymousFlow({});
    mockDbInsert.mockImplementation(() => ({
      values: vi.fn(() => ({
        returning: vi.fn().mockRejectedValue(new Error("audit table down")),
      })),
    }));

    const result = await anonymousWrite();

    expect(result).toMatchObject({ granted: true });
    expect(
      (result as { autoApprovedProposalId?: string }).autoApprovedProposalId
    ).toBeUndefined();
  });

  // ── NO REGRESSION on a DEFAULT pod ──────────────────────────────────────

  it("every door that auto-executed here before still auto-executes on a DEFAULT pod (no rules, no settings, no channel)", async () => {
    // The measured ~15 anonymous auto-execute doors. A default pod has no
    // governance rule, no `aiAutoApprove`, and no acting channel — so rungs
    // 2.55 / 2.8 no-op and rung 8 (DEFAULT_AUTO_APPROVE) decides, exactly as
    // the hand-mirrored whitelist did.
    const doors: [string, string][] = [
      ["entity", "create"],
      ["entity", "update"],
      ["facet", "attach"],
      ["facet", "update"],
      ["facet", "detach"],
      ["document", "create"],
      ["context", "link"],
      ["bento", "arrange"],
      // automation.create LEFT this list on purpose (D2): see the next test.
      ["focus_session", "create"],
      ["focus_session", "update"],
      ["link", "create"],
      ["relation", "create"],
      ["view", "create"],
      ["search", "entities"],
    ];

    for (const [subjectType, action] of doors) {
      setupAnonymousFlow({});
      const result = await anonymousWrite({
        subjectType,
        action,
        data: { id: `${subjectType}-${action}` },
      });
      expect(
        result,
        `${subjectType}.${action} must still auto-execute`
      ).toMatchObject({ granted: true });
    }
  });

  it("D2: doors that auto-executed before and now PROPOSE on a default pod (agent structure writes, rung 2.09)", async () => {
    // Intended change, not a regression: an AI-sourced automation create is a
    // structure write (founder D2) and left DEFAULT_AUTO_APPROVE. Kept as its
    // own list so the no-regression invariant above still covers every other door.
    const nowProposes: [string, string][] = [["automation", "create"]];
    for (const [subjectType, action] of nowProposes) {
      setupAnonymousFlow({});
      const result = await anonymousWrite({
        subjectType,
        action,
        data: { id: `${subjectType}-${action}` },
      });
      expect(
        "granted" in result && result.granted === false,
        `${subjectType}.${action} must now propose (D2)`
      ).toBe(true);
    }
  });

  it("the floors still hold on a default pod — destructive, human gate and arbitrary execution all propose", async () => {
    for (const [subjectType, action] of [
      ["entity", "delete"],
      ["dev", "plan_approval"],
      ["command", "execute"],
    ] as [string, string][]) {
      setupAnonymousFlow({
        workspaceSettings: { aiGovernance: { autoApprove: true } },
      });
      const result = await anonymousWrite({
        subjectType,
        action,
        // A command the approval could run: one with none is refused at
        // filing (`can-apply.ts`), which is not the floor this test pins.
        data: {
          id: `${subjectType}-${action}`,
          ...(subjectType === "command" ? { command: "ls -la" } : {}),
        },
      });
      expect(
        "granted" in result && result.granted === false,
        `${subjectType}.${action} must propose`
      ).toBe(true);
    }
  });
});

describe("checkPermissionOrPropose — entity-create profile guardrail", () => {
  beforeEach(() => {
    mockVerifyPermission.mockResolvedValue({ allowed: true });
    mockResolveProfile.mockReset();
    mockResolveProfile.mockResolvedValue({ id: "profile-1", slug: "task" });
    // Reset select mock to the benign default (no agent row) so the guardrail,
    // not the agent branch, is what's under test on the non-agent paths.
    mockDbSelect.mockImplementation(() => ({
      from: vi.fn().mockReturnThis(),
      where: vi.fn().mockReturnThis(),
      limit: vi.fn().mockResolvedValue([]),
    }));
  });

  it("denies an entity create whose profileSlug does not exist, with an actionable reason", async () => {
    mockResolveProfile.mockResolvedValueOnce(null);

    const result = await checkPermissionOrPropose({
      ...BASE_OPTS,
      subjectType: "entity",
      action: "create",
      data: { id: "ent-xyz", profileSlug: "partner", title: "Acme" },
    });

    expect(result).toMatchObject({ denied: true });
    const reason = (result as { denied: true; reason: string }).reason;
    expect(reason).toContain("partner");
    expect(reason).toMatch(/does not exist/i);
    expect(reason).toMatch(/list_profiles/);
  });

  it("does NOT deny (resolves) an entity create for an existing profile", async () => {
    mockResolveProfile.mockResolvedValue({ id: "profile-1", slug: "task" });

    const result = await checkPermissionOrPropose({
      ...BASE_OPTS,
      subjectType: "entity",
      action: "create",
      data: { id: "ent-xyz", profileSlug: "task", title: "My Task" },
    });

    expect("denied" in result).toBe(false);
    expect(mockResolveProfile).toHaveBeenCalledWith(
      "task",
      BASE_OPTS.userId,
      BASE_OPTS.workspaceId
    );
  });

  it("does NOT fire the guardrail for an entity UPDATE with a bad profileSlug", async () => {
    mockResolveProfile.mockResolvedValue(null);

    const result = await checkPermissionOrPropose({
      ...BASE_OPTS,
      subjectType: "entity",
      action: "update",
      data: { id: "ent-xyz", profileSlug: "partner" },
    });

    // UPDATE targets an existing entity — guardrail is scoped to create only.
    expect("denied" in result).toBe(false);
    expect(mockResolveProfile).not.toHaveBeenCalled();
  });

  it("does NOT fire the guardrail for an entity create WITHOUT a profileSlug", async () => {
    const result = await checkPermissionOrPropose({
      ...BASE_OPTS,
      subjectType: "entity",
      action: "create",
      data: { id: "ent-xyz", title: "No profile here" },
    });

    expect("denied" in result).toBe(false);
    expect(mockResolveProfile).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// Tests: human-proposer branch — an insufficient-role MEMBER proposes rather
// than hard-denying ("team member proposes → owner approves" loop).
// ---------------------------------------------------------------------------

describe("checkPermissionOrPropose — human-proposer (insufficient-role member)", () => {
  /**
   * Sequence mockDbSelect for the human-propose branch: 1st select = workspace
   * settings (policy), 2nd select = workspace_members reviewer probe.
   */
  function setupHumanProposeSelects(
    settings: Record<string, unknown>,
    reviewerRows: Array<{ userId: string }>
  ) {
    let callCount = 0;
    mockDbSelect.mockImplementation(() => {
      callCount++;
      const rows = callCount === 1 ? [{ settings }] : reviewerRows;
      return {
        from: vi.fn().mockReturnThis(),
        where: vi.fn().mockReturnThis(),
        limit: vi.fn().mockResolvedValue(rows),
      } as any;
    });
  }

  beforeEach(() => {
    // A member with an insufficient role (editor attempting an owner-only write).
    mockVerifyPermission.mockResolvedValue({
      allowed: false,
      reason: "Insufficient workspace permissions (role: editor)",
      role: "editor",
    });
  });

  it("proposes (not denies) and stamps the human as proposer when a reviewer exists", async () => {
    setupHumanProposeSelects({}, [{ userId: "owner-1" }]);

    const result = await checkPermissionOrPropose({
      ...BASE_OPTS,
      subjectType: "entity",
      action: "delete",
      data: { id: "ent-xyz" },
    });

    expect("granted" in result && result.granted === false).toBe(true);
    expect((result as { proposalId: string }).proposalId).toBeDefined();
    // The proposer's userId is recorded on the pending row.
    expect(insertPendingProposal).toHaveBeenCalledWith(
      expect.objectContaining({ proposedByUserId: BASE_OPTS.userId }),
      expect.anything()
    );
  });

  it("denies (does not propose) when the only reviewer candidate is the proposer themselves", async () => {
    // reviewer probe returns only the caller → no OTHER reviewer → hard-deny.
    setupHumanProposeSelects({}, [{ userId: BASE_OPTS.userId }]);

    const result = await checkPermissionOrPropose({
      ...BASE_OPTS,
      subjectType: "entity",
      action: "delete",
      data: { id: "ent-xyz" },
    });

    expect("denied" in result && result.denied === true).toBe(true);
  });

  it("denies a NON-member human (membership miss → no role) — no proposal rights for outsiders", async () => {
    mockVerifyPermission.mockResolvedValue({
      allowed: false,
      reason: "User is not a member of this workspace",
    });

    const result = await checkPermissionOrPropose({
      ...BASE_OPTS,
      subjectType: "entity",
      action: "delete",
      data: { id: "ent-xyz" },
    });

    expect("denied" in result && result.denied === true).toBe(true);
  });

  it("denies an insufficient-role member riding an untrusted issuer (deny precedes propose)", async () => {
    setupHumanProposeSelects({}, [{ userId: "owner-1" }]);

    const result = await checkPermissionOrPropose({
      ...BASE_OPTS,
      subjectType: "entity",
      action: "delete",
      data: { id: "ent-xyz" },
      issuer: { kind: "view", trusted: false },
    });

    expect("denied" in result && result.denied === true).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Tests: agentProposalCap — direct unit tests (not via checkPermissionOrPropose)
//
// Locks the branch logic in isolation: given the RECENT-WINDOW rows the query
// returns (ordered by createdAt desc, capped at CAP_TRUST_WINDOW), does the trust
// threshold (>=100 in-window, >=95% in-window approve rate) correctly gate the
// 3x (30 pending) ceiling vs the flat 10-pending base cap.
//
// D4a: this used to score the agent's UNBOUNDED lifetime, which could
// silently disagree with the scorecard's displayed recent-500 approve rate
// (dogfood context: `diagnose type:agent` showed a scorecard approveRate of
// 0.974 sampled over the recent 500 but a dailyCap of 10, not 30 — the two
// numbers looked contradictory to a reviewer). A recent window makes trust
// earnable back / lost on recent conduct. (The scorecard itself now counts its
// last 7 days, not the newest 500: see CAP_TRUST_WINDOW.)
// ---------------------------------------------------------------------------

describe("agentProposalCap", () => {
  /**
   * Build `total` rows (most-recent-first, matching `orderBy(desc(createdAt))
   * .limit(CAP_TRUST_WINDOW)`) with `approved` of them APPROVED by a person
   * and the rest PENDING, then stub the query chain to resolve them. No
   * receipts: the real query leaves `auto_approved` rows out of the window.
   */
  function mockRecentWindow(row: { total: number; approved: number }) {
    const rows = Array.from({ length: row.total }, (_, i) => ({
      status: i < row.approved ? "approved" : "pending",
    }));
    mockDbSelect.mockImplementation(() => {
      const b: Record<string, unknown> = {
        from: vi.fn(() => b),
        where: vi.fn(() => b),
        orderBy: vi.fn(() => b),
        limit: vi.fn().mockResolvedValue(rows),
        // The explicit-ceiling read (`resolvePendingProposalCap`) has NO
        // `.limit`/`.orderBy` — it awaits the builder directly. Resolve it
        // empty so the explicit-ceiling check finds nothing and the trust
        // fallback below is what's actually under test.
        then: (res: (v: unknown) => unknown, rej: (e: unknown) => unknown) =>
          Promise.resolve([]).then(res, rej),
      };
      return b;
    });
  }

  it("gives a proven agent (500 in-window, 487 approved → 97.4%) the 3x (30/day) ceiling", async () => {
    mockRecentWindow({ total: 500, approved: 487 });

    const cap = await agentProposalCap("agent-trusted");

    expect(cap).toBe(30);
  });

  it("keeps the flat 10-pending cap when the in-window approve rate is below 95% (500 in-window, 400 approved → 80%)", async () => {
    mockRecentWindow({ total: 500, approved: 400 });

    const cap = await agentProposalCap("agent-untrusted");

    expect(cap).toBe(10);
  });

  it("keeps the flat 10-pending cap below the minimum in-window volume even at 100% approval (50 in-window, 50 approved)", async () => {
    mockRecentWindow({ total: 50, approved: 50 });

    const cap = await agentProposalCap("agent-too-new");

    expect(cap).toBe(10);
  });

  it("caps the trust query at the recent window (never scores more than CAP_TRUST_WINDOW rows) — a formerly-trusted agent whose recent conduct regressed loses the 3x ceiling", async () => {
    // Simulates an agent with a huge trustworthy lifetime history, but whose
    // most recent CAP_TRUST_WINDOW rows (what the capped query actually
    // returns) have regressed below the approve-rate threshold. Because the
    // query itself is `.limit(CAP_TRUST_WINDOW)`, only the recent rows are
    // ever visible to this function — the mock returns exactly that shape.
    mockRecentWindow({ total: 500, approved: 450 }); // 90% — below 95%

    const cap = await agentProposalCap("agent-regressed");

    expect(cap).toBe(10);
  });

  it("an explicit pending_proposal_cap ceiling OVERRIDES the trust-scaled default (config-over-code)", async () => {
    // The ceiling read (`resolvePendingProposalCap`) resolves one active
    // pod-scoped agent row; the trust window is never consulted — the explicit
    // ceiling wins. Proves the configurable-cap path, not just the fallback.
    mockDbSelect.mockImplementation(() => {
      const b: Record<string, unknown> = {
        from: vi.fn(() => b),
        where: vi.fn(() => b),
        orderBy: vi.fn(() => b),
        limit: vi.fn().mockResolvedValue([]),
        then: (res: (v: unknown) => unknown, rej: (e: unknown) => unknown) =>
          Promise.resolve([
            { principalKind: "agent", limitValue: 50, createdAt: new Date() },
          ]).then(res, rej),
      };
      return b;
    });

    const cap = await agentProposalCap("agent-explicit-ceiling");

    expect(cap).toBe(50);
  });
});

/**
 * #4 instruction-provenance ACTIVATION (this wave): an agent turn's write
 * carries `sourceMessageId` (the triggering inbound message). The gate now
 * resolves that message's CHANNEL (`resolveActingChannelId` →
 * `messages.channelId`) and threads it to the agent-governance ladder's rung
 * 2.55, so a would-be-auto write from an EXTERNAL channel force-proposes. This
 * exercises the REAL (unmocked) `resolveAgentGovernanceDecision` /
 * `resolveOriginTrust` (from `@synap/database/agent-governance`) against the
 * mocked `db`, so it proves the end-to-end threading, not just the pure engine.
 *
 * The db mock dispatches by the SHAPE of each `.select({...})` (mirrors
 * `setupWeightedAgentBudget`): channel/message lookups return the acting rows;
 * everything else is empty (no governance rule, default ceiling).
 */
describe("checkPermissionOrPropose — #4 origin-trust activation (sourceMessageId → channel)", () => {
  function setupOriginFlow(channel: {
    channelType: string;
    externalSource?: string | null;
  }) {
    mockDbSelect.mockImplementation((fields: Record<string, unknown> = {}) => {
      const keys = Object.keys(fields);
      let rows: unknown[] = [];
      if (keys.includes("userType")) {
        rows = [{ userType: "agent", agentMetadata: {} }];
      } else if (keys.includes("settings")) {
        rows = [{ settings: {}, workspaceType: "personal" }];
      } else if (keys.length === 1 && keys[0] === "channelId") {
        // resolveActingChannelId: sourceMessageId → messages.channelId
        rows = [{ channelId: "chan-acting" }];
      } else if (keys.includes("channelType")) {
        // resolveOriginTrust: channels row (channelType/externalSource/workspaceId)
        rows = [
          {
            channelType: channel.channelType,
            externalSource: channel.externalSource ?? null,
            workspaceId: null,
          },
        ];
      } else if (keys.length === 1 && keys[0] === "n") {
        rows = [{ n: 0 }]; // countAgentWritesTodayUtc — under ceiling
      } else {
        rows = []; // governance_rules, ceiling candidates → none
      }
      const b: Record<string, unknown> = {
        from: vi.fn(() => b),
        where: vi.fn(() => b),
        orderBy: vi.fn(() => b),
        limit: vi.fn().mockResolvedValue(rows),
        then: (res: (v: unknown) => unknown, rej: (e: unknown) => unknown) =>
          Promise.resolve(rows).then(res, rej),
      };
      return b;
    });
  }

  beforeEach(() => {
    mockVerifyPermission.mockResolvedValue({ allowed: true });
    mockFocusSessionFindFirst.mockReset().mockResolvedValue(undefined);
  });

  it("EXTERNAL acting channel force-proposes an otherwise-auto agent write", async () => {
    setupOriginFlow({ channelType: "external" });

    const result = await checkPermissionOrPropose({
      userId: "user-abc",
      agentUserId: "agent-ext-1",
      workspaceId: "ws-123",
      subjectType: "entity",
      action: "create", // in DEFAULT_AUTO_APPROVE → would auto-execute
      data: { id: "ent-1", title: "From Discord" },
      // The inbound message that triggered this agent turn — lives in the
      // external channel, which is what rung 2.55 classifies.
      sourceMessageId: "msg-ext-1",
    });

    expect("granted" in result && result.granted === false).toBe(true);
    expect((result as { proposalId: string }).proposalId).toBeDefined();
  });

  it("trusted PERSONAL acting channel leaves the auto write unchanged (granted)", async () => {
    setupOriginFlow({ channelType: "personal" });

    const result = await checkPermissionOrPropose({
      userId: "user-abc",
      agentUserId: "agent-personal-1",
      workspaceId: "ws-123",
      subjectType: "entity",
      action: "create",
      data: { id: "ent-2", title: "From personal channel" },
      sourceMessageId: "msg-personal-1",
    });

    expect("granted" in result && result.granted === true).toBe(true);
  });

  it("no sourceMessageId → no acting channel → no-op (auto write still granted)", async () => {
    // No channel lookup should occur; the write auto-approves exactly as before #4.
    setupOriginFlow({ channelType: "external" }); // channel row present but never read

    const result = await checkPermissionOrPropose({
      userId: "user-abc",
      agentUserId: "agent-nochan-1",
      workspaceId: "ws-123",
      subjectType: "entity",
      action: "create",
      data: { id: "ent-3", title: "No triggering message" },
      // sourceMessageId intentionally omitted
    });

    expect("granted" in result && result.granted === true).toBe(true);
  });
});

/**
 * 4d — POD-ADMIN SCHEMA CHANGE, through the real gate.
 *
 * A `property_def/create` that links a REQUIRED field or a DEFAULT onto a
 * pod-admin-owned kind (system / unowned shared) is refused at APPLY to anyone
 * but a pod admin (`assertProfileSchemaWrite`). The gate must decide it up
 * front: human non-admin → deny; AI non-admin → proposal carrying rung 2.07's
 * reason; pod admin → unchanged.
 *
 * THE DISCRIMINATING INPUT is an `auto` governance rule for
 * `property_def.create`: `property_def.create` is NOT in DEFAULT_AUTO_APPROVE,
 * so without a rule an AI write already proposes at rung 9 and "it proposed"
 * would prove nothing. With the rule, the pod-admin case EXECUTES and the
 * non-admin case must still propose — and name POD_ADMIN_SCHEMA_CHANGE.
 */
describe("checkPermissionOrPropose — 4d pod-admin schema change (property_def/create onto a system kind)", () => {
  const DENY_REASON =
    "Only a pod admin can add a required field or default to a system kind. Link it as optional, or ask your pod admin.";
  const RULE_AUTO = {
    principalKind: "any",
    scopeKind: "workspace",
    targetKind: "action",
    targetPattern: "property_def.create",
    targetProfile: null,
    verdict: "auto",
    createdAt: new Date(),
  };

  function setupSchemaFlow(ruleRow: Record<string, unknown> | null) {
    mockDbSelect.mockImplementation((fields: Record<string, unknown> = {}) => {
      const keys = Object.keys(fields);
      let rows: unknown[] = [];
      if (keys.includes("userType")) {
        rows = [{ userType: "agent", agentMetadata: {} }];
      } else if (keys.includes("settings")) {
        rows = [{ settings: {}, workspaceType: "personal" }];
      } else if (keys.length === 1 && keys[0] === "channelId") {
        rows = [];
      } else if (keys.includes("channelType")) {
        rows = [];
      } else if (keys.length === 1 && keys[0] === "n") {
        rows = [{ n: 0 }];
      } else {
        rows = ruleRow ? [ruleRow] : [];
      }
      const b: Record<string, unknown> = {
        from: vi.fn(() => b),
        where: vi.fn(() => b),
        orderBy: vi.fn(() => b),
        limit: vi.fn().mockResolvedValue(rows),
        then: (res: (v: unknown) => unknown, rej: (e: unknown) => unknown) =>
          Promise.resolve(rows).then(res, rej),
      };
      return b;
    });
  }

  const podAdmin = (yes: boolean) => {
    mockPodAdminWorkspaceFindFirst.mockResolvedValue({ id: "pod-admin-ws" });
    mockPodAdminMemberFindFirst.mockResolvedValue(
      yes ? { role: "admin" } : undefined
    );
  };

  const write = (over: Record<string, unknown> = {}) =>
    checkPermissionOrPropose({
      userId: "user-abc",
      workspaceId: "ws-123",
      subjectType: "property_def",
      action: "create",
      data: {
        profileId: "11111111-1111-4111-8111-111111111111",
        slug: "due_reason",
        valueType: "string",
        required: true,
      },
      ...over,
    });

  const lastGovernanceReason = () =>
    (
      vi.mocked(insertPendingProposal).mock.calls.at(-1)?.[0] as
        { governanceReason?: string } | undefined
    )?.governanceReason;

  beforeEach(() => {
    mockVerifyPermission.mockResolvedValue({ allowed: true });
    mockFocusSessionFindFirst.mockReset().mockResolvedValue(undefined);
    // A SYSTEM kind: no home workspace, no owning user → pod-admin-owned.
    mockResolveProfile.mockResolvedValue({
      id: "profile-task",
      slug: "task",
      workspaceId: null,
      userId: null,
    });
    setupSchemaFlow(RULE_AUTO);
    podAdmin(false);
    vi.mocked(insertPendingProposal).mockClear();
  });

  afterEach(() => {
    mockResolveProfile.mockResolvedValue({ id: "profile-1", slug: "task" });
    mockPodAdminWorkspaceFindFirst.mockReset().mockResolvedValue(undefined);
    mockPodAdminMemberFindFirst.mockReset().mockResolvedValue(undefined);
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
  });

  // (a) human, not a pod admin → DENY with the actionable reason
  it("(a) a human non-admin is DENIED — required field", async () => {
    expect(await write()).toEqual({ denied: true, reason: DENY_REASON });
    expect(insertPendingProposal).not.toHaveBeenCalled();
  });

  it("(a) a human non-admin is DENIED — a default value, required absent", async () => {
    const result = await write({
      data: {
        profileId: "11111111-1111-4111-8111-111111111111",
        slug: "due_reason",
        valueType: "string",
        defaultValue: "none",
      },
    });
    expect(result).toEqual({ denied: true, reason: DENY_REASON });
  });

  it("(a) previewPermissionDecision inherits the same deny (no second copy)", async () => {
    const preview = await previewPermissionDecisionForTest({
      userId: "user-abc",
      workspaceId: "ws-123",
      subjectType: "property_def",
      action: "create",
      data: {
        profileId: "11111111-1111-4111-8111-111111111111",
        slug: "due_reason",
        required: true,
      },
    });
    expect(preview).toEqual({ decision: "deny", reason: DENY_REASON });
  });

  // (b) AI write, not a pod admin → PROPOSED with rung 2.07's reason
  it("(b) an AGENT non-admin is PROPOSED with POD_ADMIN_SCHEMA_CHANGE despite an auto rule", async () => {
    const result = await write({ agentUserId: "agent-schema-1" });
    expect("granted" in result && result.granted === false).toBe(true);
    expect((result as { proposalId?: string }).proposalId).toBeDefined();
    expect(lastGovernanceReason()).toBe("POD_ADMIN_SCHEMA_CHANGE");
  });

  it("(b) an unattributed INTELLIGENCE write (hub door, no agent row) is PROPOSED with POD_ADMIN_SCHEMA_CHANGE", async () => {
    const result = await write({ source: "intelligence" });
    expect("granted" in result && result.granted === false).toBe(true);
    expect(lastGovernanceReason()).toBe("POD_ADMIN_SCHEMA_CHANGE");
  });

  // (c) pod admin → unchanged (the auto rule executes)
  it("(c) a pod admin is unchanged — human granted, agent auto-executes on the rule", async () => {
    podAdmin(true);
    expect(await write()).toEqual({ granted: true });
    const agent = await write({ agentUserId: "agent-schema-1" });
    expect("granted" in agent && agent.granted === true).toBe(true);
    expect(insertPendingProposal).not.toHaveBeenCalled();
  });

  // (d) an OPTIONAL link onto a system kind by an editor → unchanged
  it("(d) an optional link (required:false, no default) by a non-admin is unchanged", async () => {
    const optional = {
      data: {
        profileId: "11111111-1111-4111-8111-111111111111",
        slug: "due_reason",
        valueType: "string",
        required: false,
      },
    };
    expect(await write(optional)).toEqual({ granted: true });
    const agent = await write({ ...optional, agentUserId: "agent-schema-1" });
    expect("granted" in agent && agent.granted === true).toBe(true);
    // The optional path never needed the membership read at all.
    expect(mockPodAdminMemberFindFirst).not.toHaveBeenCalled();
  });

  it("a workspace-owned kind, or an unresolvable profile, is left to the apply door", async () => {
    mockResolveProfile.mockResolvedValue({
      id: "profile-ws",
      slug: "lead",
      workspaceId: "ws-123",
      userId: null,
    });
    expect(await write()).toEqual({ granted: true });
    mockResolveProfile.mockResolvedValue(null);
    expect(await write()).toEqual({ granted: true });
  });

  it("a FAILED membership read fails closed — never read as 'not an admin'", async () => {
    mockPodAdminMemberFindFirst.mockRejectedValue(
      new Error("connection terminated")
    );
    const human = await write();
    expect(human).toEqual({ denied: true, reason: "Permission check error" });
    const agent = await write({ agentUserId: "agent-schema-1" });
    expect(agent).toEqual({ denied: true, reason: "Permission check error" });
    expect(insertPendingProposal).not.toHaveBeenCalled();
  });
});

/**
 * RULE ATTRIBUTION on the AGENT receipt. Drives the REAL (unmocked)
 * `resolveAgentGovernanceDecision` against the shape-dispatched `db` mock: the
 * governance_rules read returns one `auto` row, so rung 2.8 is the rung that
 * executes and the receipt must name that row. Without a rule, rung 8
 * (DEFAULT_AUTO_APPROVE) decides and no rule may be named.
 */
describe("checkPermissionOrPropose — agent receipt names the deciding governance rule", () => {
  let insertedRows: Record<string, unknown>[];

  function setupAgentFlow(
    ruleRow: Record<string, unknown> | null,
    agentMetadata: Record<string, unknown> = {}
  ) {
    mockDbSelect.mockImplementation((fields: Record<string, unknown> = {}) => {
      const keys = Object.keys(fields);
      let rows: unknown[] = [];
      if (keys.includes("userType")) {
        rows = [{ userType: "agent", agentMetadata }];
      } else if (keys.includes("settings")) {
        rows = [{ settings: {}, workspaceType: "personal" }];
      } else if (keys.length === 1 && keys[0] === "n") {
        rows = [{ n: 0 }];
      } else if (keys.includes("targetPattern")) {
        rows = ruleRow ? [ruleRow] : [];
      }
      const b: Record<string, unknown> = {
        from: vi.fn(() => b),
        where: vi.fn(() => b),
        orderBy: vi.fn(() => b),
        limit: vi.fn().mockResolvedValue(rows),
        then: (res: (v: unknown) => unknown, rej: (e: unknown) => unknown) =>
          Promise.resolve(rows).then(res, rej),
      };
      return b;
    });
  }

  beforeEach(() => {
    mockVerifyPermission.mockResolvedValue({ allowed: true });
    mockFocusSessionFindFirst.mockReset().mockResolvedValue(undefined);
    insertedRows = [];
    mockDbInsert.mockImplementation(() => ({
      values: vi.fn((row: Record<string, unknown>) => {
        insertedRows.push(row);
        return {
          returning: vi.fn().mockResolvedValue([{ id: "receipt-agent-1" }]),
        };
      }),
    }));
  });

  afterEach(() => {
    mockDbInsert.mockImplementation(() => ({
      values: vi.fn().mockReturnThis(),
      returning: vi.fn().mockResolvedValue([{ id: "restored-insert" }]),
      catch: vi.fn().mockReturnThis(),
    }));
  });

  const agentUpdate = () =>
    checkPermissionOrPropose({
      userId: "user-abc",
      agentUserId: "agent-rule-1",
      workspaceId: "ws-123",
      subjectType: "entity",
      action: "update",
      sessionId: "session-given",
      data: { id: "ent-1", title: "Renamed" },
    });

  const receiptAutoApprove = () => {
    const receipt = insertedRows.find(
      (r) => r.status === "auto_approved"
    ) as Record<string, unknown>;
    expect(receipt).toBeDefined();
    return (receipt.data as Record<string, unknown>)._autoApprove as Record<
      string,
      unknown
    >;
  };

  it("an `auto` rule that decided is stamped as `governanceRuleId` beside `matchedPattern`", async () => {
    setupAgentFlow({
      id: "rule-42",
      principalKind: "any",
      scopeKind: "workspace",
      targetKind: "action",
      targetPattern: "entity.update",
      targetProfile: null,
      verdict: "auto",
      createdAt: new Date(),
    });

    const result = await agentUpdate();

    expect(result).toMatchObject({ granted: true });
    const autoApprove = receiptAutoApprove();
    expect(autoApprove.governanceRuleId).toBe("rule-42");
    expect(autoApprove.matchedPattern).toBe("entity.update");
  });

  it("no rule matched (the default whitelist decided) ⇒ no rule is named", async () => {
    setupAgentFlow(null);

    const result = await agentUpdate();

    expect(result).toMatchObject({ granted: true });
    expect(receiptAutoApprove().governanceRuleId).toBeUndefined();
  });

  // LAB POD (UI loop D1): the same would-be proposal.
  const proposeRule = {
    id: "rule-propose-1",
    principalKind: "any",
    scopeKind: "workspace",
    targetKind: "action",
    targetPattern: "entity.update",
    targetProfile: null,
    verdict: "propose",
    createdAt: new Date(),
  };

  it("a non-lab pod files the proposal a `propose` rule asks for", async () => {
    vi.stubEnv("SYNAP_LAB_POD", "");
    setupAgentFlow(proposeRule);
    const result = await agentUpdate();
    expect(result).not.toMatchObject({ granted: true });
    expect(
      insertedRows.find((r) => r.status === "auto_approved")
    ).toBeUndefined();
    vi.unstubAllEnvs();
  });

  it("a lab pod applies a default proposal and the receipt says `lab-pod`", async () => {
    vi.stubEnv("SYNAP_LAB_POD", "1");
    setupAgentFlow(null, { writesRequireProposal: true });
    const result = await agentUpdate();
    expect(result).toMatchObject({ granted: true });
    expect(receiptAutoApprove().reason).toBe("lab-pod");
    vi.unstubAllEnvs();
  });

  it("review switch: a lab pod still files the proposal a person's `propose` rule asks for", async () => {
    vi.stubEnv("SYNAP_LAB_POD", "1");
    setupAgentFlow(proposeRule);
    const result = await agentUpdate();
    expect(result).not.toMatchObject({ granted: true });
    expect(
      insertedRows.find((r) => r.status === "auto_approved")
    ).toBeUndefined();
    vi.unstubAllEnvs();
  });
});
