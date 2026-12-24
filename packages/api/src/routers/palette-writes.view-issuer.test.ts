/**
 * The palette brain's writes from a FRAMED VIEW (frame contract 39: a command
 * bar drawn by a renderer cell starts work, makes a rule, runs an AI
 * command). The host stamps the view's identity (`viewContext`); each door
 * resolves its trust from the pod's own rows (`resolveViewTrust`), never
 * from the call, and the ONE gate decides (an untrusted issuer always
 * proposes, rung 4b, tested with `checkPermissionOrPropose` itself in
 * `view-trust.*` and the permission tests).
 *
 * Rows, each ruling out a wrong outcome:
 *  - `focusSessions.create` with a view: the trust is resolved for THAT view,
 *    for the caller, in the session's space, and reaches the service as the
 *    issuer (rules out "a cell's start is governed as the person's own");
 *    a start the gate proposed is thrown with its request and
 *    `SESSION_START_PROPOSED` (rules out "sent for review reads as a bare
 *    refusal"); with no view, no issuer (rules out "the person's own start
 *    is now proposed");
 *  - `skills.createRule` with a view: the same, in the rule's space; with no
 *    view, no issuer;
 *  - `intelligence.runCommand` with an untrusted view: refused before the
 *    command is even read (rules out "a cell runs an AI turn as the person");
 *    a trusted view goes on to the command's own checks.
 *
 * DB-FREE: the services are mocked at their module boundary; this file tests
 * the DOORS.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { TRPCError } from "@trpc/server";

const WS = "33333333-3333-4333-8333-333333333333";
const CMD = "44444444-4444-4444-8444-444444444444";
const VIEW = { typeKey: "cell:synap-renderers:command-bar" };

const h = vi.hoisted(() => ({
  createSession: vi.fn(),
  createRule: vi.fn(),
  resolveViewTrust: vi.fn(),
  commandFindFirst: vi.fn(async () => undefined),
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    db: {
      // Enough of a chain for the middleware that runs before every
      // procedure (the split-brain read-only guard seeds a row).
      insert: () => {
        const chain: Record<string, unknown> = {
          values: () => chain,
          onConflictDoNothing: () => chain,
          onConflictDoUpdate: () => chain,
          returning: async () => [],
          then: (resolve: (v: unknown) => void) => resolve([]),
        };
        return chain;
      },
      select: () => {
        const chain: Record<string, unknown> = {
          from: () => chain,
          where: () => chain,
          limit: async () => [],
          then: (resolve: (v: unknown) => void) => resolve([]),
        };
        return chain;
      },
      query: new Proxy({} as Record<string, unknown>, {
        get: () => ({
          findFirst: async () => ({ role: "owner", archivedAt: null }),
        }),
      }),
    },
  };
});
vi.mock("@synap/events", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  emitSideEffects: vi.fn(),
  oweEvent: vi.fn(async () => ({
    id: "owed-1",
    type: "owed",
    duplicate: false,
  })),
  dispatchOwed: vi.fn(async () => 0),
  oweAndDispatch: vi.fn(async () => null),
}));
vi.mock("../utils/split-brain-service.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  isPodReadOnly: async () => false,
}));
vi.mock("../services/focus-sessions/create-session.js", () => ({
  createFocusSession: h.createSession,
}));
vi.mock("../services/rules/create.js", () => ({
  createRuleGoverned: h.createRule,
}));
vi.mock("../services/view-trust-service.js", () => ({
  resolveViewTrust: h.resolveViewTrust,
}));
// The command is read through the access layer; this file stops there.
vi.mock("../access/index.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  scopedDb: vi.fn(() => ({ findFirst: h.commandFindFirst })),
}));

const { focusSessionsRouter } = await import("./focus-sessions.js");
const { skillsRouter } = await import("./skills.js");
const { intelligenceRouter, UNTRUSTED_VIEW_RUN_COMMAND } =
  await import("./intelligence.js");
const { SESSION_START_PROPOSED } =
  await import("@synap-core/types/cell-bridge");

const ctx = (workspaceId: string | null = null) =>
  ({ userId: "user-1", authenticated: true, workspaceId }) as never;

beforeEach(() => {
  vi.clearAllMocks();
  h.resolveViewTrust.mockResolvedValue({ kind: "view", trusted: false });
  h.createSession.mockResolvedValue({
    status: "created",
    session: { id: "sess-1", goal: "x", userId: "user-1" },
  });
  h.createRule.mockResolvedValue({
    status: "created",
    ruleId: "rule-1",
    automationIds: [],
  });
  h.commandFindFirst.mockResolvedValue(undefined);
});

describe("focusSessions.create from a framed view", () => {
  it("resolves the view's trust for the caller in the session's space, and hands it to the service", async () => {
    await focusSessionsRouter
      .createCaller(ctx())
      .create({ goal: "Ship it", workspaceId: WS, viewContext: VIEW });
    expect(h.resolveViewTrust).toHaveBeenCalledWith(VIEW, "user-1", WS);
    expect(h.createSession).toHaveBeenCalledWith(
      expect.objectContaining({
        goal: "Ship it",
        issuer: { kind: "view", trusted: false },
      })
    );
  });

  it("a start the gate proposed is thrown with its request, named as proposed", async () => {
    h.createSession.mockResolvedValue({
      status: "proposed",
      proposalId: "prop-1",
      proposalType: "focus_session/create",
      message: "Focus session creation proposed for review",
    });
    const err = await focusSessionsRouter
      .createCaller(ctx())
      .create({ goal: "x", viewContext: VIEW })
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(TRPCError);
    expect((err as TRPCError).code).toBe("FORBIDDEN");
    expect((err as TRPCError).cause).toMatchObject({
      reasonCode: SESSION_START_PROPOSED,
      pendingProposalId: "prop-1",
    });
  });

  it("no view: no issuer, the person's own start", async () => {
    await focusSessionsRouter.createCaller(ctx()).create({ goal: "x" });
    expect(h.resolveViewTrust).not.toHaveBeenCalled();
    expect(h.createSession.mock.calls[0]![0]).not.toHaveProperty("issuer");
  });
});

describe("skills.createRule from a framed view", () => {
  it("resolves the view's trust in the rule's space and hands it to the gate's door", async () => {
    const out = await skillsRouter.createCaller(ctx()).createRule({
      intent: "Always tag invoices",
      scope: { kind: "workspace", workspaceId: WS },
      viewContext: VIEW,
    });
    expect(h.resolveViewTrust).toHaveBeenCalledWith(VIEW, "user-1", WS);
    expect(h.createRule).toHaveBeenCalledWith(
      expect.objectContaining({
        intent: "Always tag invoices",
        workspaceId: WS,
        issuer: { kind: "view", trusted: false },
      })
    );
    expect(out).toMatchObject({ status: "created", ruleId: "rule-1" });
  });

  it("no view: no issuer", async () => {
    await skillsRouter.createCaller(ctx()).createRule({
      intent: "x",
      scope: { kind: "pod" },
    });
    expect(h.resolveViewTrust).not.toHaveBeenCalled();
    expect(h.createRule.mock.calls[0]![0]).not.toHaveProperty("issuer");
  });
});

describe("intelligence.runCommand from a framed view", () => {
  it("an untrusted view is refused before the command is read", async () => {
    const err = await intelligenceRouter
      .createCaller(ctx(WS))
      .runCommand({ commandId: CMD, viewContext: VIEW })
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(TRPCError);
    expect((err as TRPCError).code).toBe("FORBIDDEN");
    expect((err as TRPCError).message).toBe(UNTRUSTED_VIEW_RUN_COMMAND);
    expect(h.resolveViewTrust).toHaveBeenCalledWith(VIEW, "user-1", WS);
    expect(h.commandFindFirst).not.toHaveBeenCalled();
  });

  it("a trusted view goes on to the command's own checks", async () => {
    h.resolveViewTrust.mockResolvedValue({ kind: "view", trusted: true });
    const err = await intelligenceRouter
      .createCaller(ctx(WS))
      .runCommand({ commandId: CMD, viewContext: VIEW })
      .catch((e: unknown) => e);
    // The stood-in command read finds nothing: the command's own NOT_FOUND.
    expect((err as TRPCError).code).toBe("NOT_FOUND");
    expect(h.commandFindFirst).toHaveBeenCalled();
  });
});
