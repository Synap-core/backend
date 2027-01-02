/**
 * A capture graph is scored with the signals each member's OWN door gates on —
 * including the born-status lifecycle floor `entities.create` applies.
 *
 * MEASURED DEFECT (live, 2026-10-18): five agent captures of one decision born
 * `accepted` (a done-category option) auto-applied: this pre-check asked the
 * resolver without the floor and got "execute", while each inner
 * `entities.create` asked WITH it (LIFECYCLE_TERMINAL) and filed a pending
 * proposal. The materializer then failed on the missing id ("No values to
 * set"): five failed receipts AND five pending duplicates (6253b035→a45e9a3a,
 * bf5c7e94→ee5fd394, 5dc1d238→63d6e707, 59a4d97e→fe1a3ebd, 7ad8bdde→c5dede63).
 *
 * Seam: the REAL floor derivation (`initialCreateStatusFloorOfSlug` →
 * `initialStatusFloor` → `classifyStatusMove`, over a stubbed kind lookup)
 * feeding the resolver call. The resolver stand-in answers like the policy's
 * lifecycle rung: propose iff it is handed a closing/person-only move — so a
 * pre-check that drops the floor is GREEN-on-"execute" and fails these rows.
 *
 * Rows that rule out a wrong rule:
 *  - born `accepted` (done) ⇒ proposes (the defect: executed);
 *  - born `proposed` (open) ⇒ executes (rules out "any decision proposes");
 *  - status left to the kind's default `accepted` ⇒ proposes (the default is
 *    the born status too, as at the create door);
 *  - kind lookup fails ⇒ proposes, resolver never asked (unmeasured is not
 *    "no floor").
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const h = vi.hoisted(() => ({
  resolve: vi.fn(),
  resolveProfile: vi.fn(),
  readSession: vi.fn(),
}));

const LIFECYCLE = {
  propertySlug: "decisionStatus",
  propertyDefId: "def-1",
  declaredOnProfileId: "p-decision",
  unclassified: [],
  options: [
    { key: "proposed", category: "open" },
    { key: "accepted", category: "done" },
  ],
};

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@synap/database")>();
  return {
    ...actual,
    // The ONE session read (`readSessionGovernanceContext`, the gate's too):
    // only the session row is stubbed, the reader and its rule are real.
    db: { query: { focusSessions: { findFirst: h.readSession } } },
    ProfileResolutionService: class {
      resolveProfile = h.resolveProfile;
      async getEffectiveLifecycle() {
        return LIFECYCLE;
      }
    },
  };
});

vi.mock("@synap/database/agent-governance", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@synap/database/agent-governance")
  >()),
  resolveAgentGovernanceDecision: h.resolve,
}));

import {
  assertCaptureMayBeFiled,
  captureGraphMemberProposes,
  captureGraphMemberVerdict,
  readCaptureSessionRule,
} from "./capture-graph-governance.js";

const decision = (properties: Record<string, unknown>) =>
  ({
    op: "create_entity",
    ref: "e0",
    profileSlug: "decision",
    title: "Synap messaging",
    properties,
  }) as never;

const ask = (operations: never[]) =>
  captureGraphMemberProposes({
    agentUserId: "agent-1",
    userId: "user-1",
    workspaceId: "ws-1",
    operations,
  });

describe("capture graph member governance carries the born-status floor", () => {
  beforeEach(() => {
    h.resolveProfile
      .mockReset()
      .mockResolvedValue({ id: "p-decision", defaultValues: {} });
    h.resolve
      .mockReset()
      .mockImplementation(
        async (args: {
          lifecycleMove?: { intoTerminal: boolean; humanOnly: boolean };
        }) => ({
          decision:
            args.lifecycleMove?.intoTerminal || args.lifecycleMove?.humanOnly
              ? "propose"
              : "execute",
        })
      );
  });

  it("a decision born `accepted` proposes, and the resolver was told why", async () => {
    expect(await ask([decision({ decisionStatus: "accepted" })])).toBe(true);
    expect(h.resolve).toHaveBeenCalledWith(
      expect.objectContaining({
        subjectType: "entity",
        action: "create",
        subjectProfileSlug: "decision",
        // `born`: the engine names it BORN_FINAL, not "Closes it" (6dada149).
        lifecycleMove: { intoTerminal: true, humanOnly: false, born: true },
      })
    );
  });

  it("a decision born `proposed` executes", async () => {
    expect(await ask([decision({ decisionStatus: "proposed" })])).toBe(false);
    expect(h.resolve.mock.calls[0]![0]).not.toHaveProperty("lifecycleMove");
  });

  it("the kind's default status is the born status", async () => {
    h.resolveProfile.mockResolvedValue({
      id: "p-decision",
      defaultValues: { decisionStatus: "accepted" },
    });
    expect(await ask([decision({})])).toBe(true);
  });

  it("an unreadable kind proposes without asking the resolver", async () => {
    h.resolveProfile.mockRejectedValue(new Error("db down"));
    expect(await ask([decision({ decisionStatus: "proposed" })])).toBe(true);
    expect(h.resolve).not.toHaveBeenCalled();
  });
});

describe("capture graph member governance carries a step's criteria floor", () => {
  beforeEach(() => {
    h.resolve
      .mockReset()
      .mockImplementation(async (args: { criteriaChange?: boolean }) =>
        args.criteriaChange === true
          ? { decision: "propose", reasonCode: "CRITERIA_CHANGE" }
          : { decision: "execute" }
      );
  });
  const check = (kind: string, capability?: string) => ({
    key: "done",
    statement: "It is done",
    check: { kind, ...(capability ? { capability } : {}) },
  });
  const verdict = (op: Record<string, unknown>) =>
    captureGraphMemberVerdict({
      agentUserId: "agent-1",
      userId: "user-1",
      workspaceId: "ws-1",
      operations: [op as never],
      sessionRule: { forceProposeWrites: false, trial: false },
    });
  const session = (criteria: unknown[]) => ({
    op: "create_session",
    ref: "s0",
    goal: "Work",
    criteria,
  });

  it("a planned session whose check runs a verb waits for the person", async () => {
    expect(
      await verdict(session([check("capability", "acme_list_items")]))
    ).toEqual({ proposes: true, reasonCode: "CRITERIA_CHANGE" });
  });

  it("one checked by evidence, or by the session's recorded facts, does not", async () => {
    expect((await verdict(session([check("evidence")]))).proposes).toBe(false);
    expect(
      (await verdict(session([check("capability", "session.facts")]))).proposes
    ).toBe(false);
  });

  it("a planned goal with criteria waits, as its own door has it", async () => {
    const goal = { op: "create_track", ref: "t0", name: "Goal" };
    expect(
      (await verdict({ ...goal, criteria: [check("human")] })).proposes
    ).toBe(true);
    expect((await verdict(goal)).proposes).toBe(false);
  });
});

describe("capture graph member governance follows the session's proposal rule", () => {
  // The resolver stand-in proposes iff it is told to (rung 2.1): the graph can
  // only wait if the session's rule reached the engine.
  beforeEach(() => {
    h.resolveProfile
      .mockReset()
      .mockResolvedValue({ id: "p-decision", defaultValues: {} });
    h.resolve
      .mockReset()
      .mockImplementation(async (args: { forcePropose?: boolean }) =>
        args.forcePropose === true
          ? { decision: "propose", reasonCode: "SCOPE_IDENTITY_CHANGE" }
          : { decision: "execute" }
      );
    h.readSession.mockReset();
  });

  const inSession = (sessionId: string | null) =>
    captureGraphMemberVerdict({
      agentUserId: "agent-1",
      userId: "user-1",
      workspaceId: "ws-1",
      operations: [decision({ decisionStatus: "proposed" })],
      sessionId,
    });

  it("a session whose writes are proposals makes the graph propose, through the engine", async () => {
    h.readSession.mockResolvedValue({
      metadata: { governance: { forceProposeWrites: true } },
    });
    expect(await inSession("s-forced")).toEqual({
      proposes: true,
      reasonCode: "SCOPE_IDENTITY_CHANGE",
    });
    expect(h.readSession).toHaveBeenCalledTimes(1);
    // The session's own words (rung 2.1), never "Changes its kind".
    expect(h.resolve).toHaveBeenCalledWith(
      expect.objectContaining({
        forcePropose: true,
        forcedForMemberReason: "SESSION_ASKS_FIRST",
      })
    );
  });

  it("a session without the rule leaves the graph as its members decide", async () => {
    h.readSession.mockResolvedValue({ metadata: {} });
    expect(await inSession("s-open")).toEqual({
      proposes: false,
      reasonCode: null,
    });
    expect(h.resolve.mock.calls[0]![0]).not.toHaveProperty("forcePropose");
  });

  it("no session reads nothing", async () => {
    expect((await inSession(null)).proposes).toBe(false);
    expect(h.readSession).not.toHaveBeenCalled();
  });

  it("an unreadable session proposes: unread is not 'no rule'", async () => {
    h.readSession.mockRejectedValue(new Error("db down"));
    expect((await inSession("s-unread")).proposes).toBe(true);
  });

  it("a trial run's session refuses the capture before anything is judged", async () => {
    h.readSession.mockResolvedValue({ metadata: { trial: {} } });
    const rule = await readCaptureSessionRule("s-trial");
    expect(rule).toEqual({ forceProposeWrites: false, trial: true });
    expect(() => assertCaptureMayBeFiled(rule)).toThrow(/trial run/);
    expect(() =>
      assertCaptureMayBeFiled({ forceProposeWrites: true, trial: false })
    ).not.toThrow();
  });
});
