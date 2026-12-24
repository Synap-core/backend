/**
 * The ONE transition reactor that retires the proposals a move made moot
 * (wave 73ecd5cb D1). Its rule (`retireProposalsSatisfiedBy`) is proven on
 * PGlite in `@synap/database` (`retire-satisfied-proposals.moves.pglite.test.ts`);
 * here: that EVERY actor class's move reaches it, in the payload shape the
 * one emitter fans out (`emitLifecycleTransition`: the transition flat in
 * `data`), and that a failure never fails the move.
 *
 * Each case rules out one wrong wiring:
 *  - a person's move (`moveStatus`), an automation step's (`lifecycle-move.ts`,
 *    actor `system`), a hold resume's (`system`), an agent's move a session
 *    stage made (`stage-subject-status.ts`, actor `agent` with a session), and
 *    an approval replay: each hands the SAME fact to the rule (rules out the
 *    old "a person's move only" gate, which left an automation's `fixed`
 *    beside an agent's pending "move it to fixed");
 *  - the replay names its proposal, so the rule can spare it;
 *  - a goal's and a session's move reach it too (it decides what they retire);
 *  - what it retired leaves the bell;
 *  - a failed retire is logged at error level and re-thrown, so the fan-out
 *    records it undelivered (the outbox retries it) while the move stands: the
 *    reactor runs after the move committed, inside `fanOutSideEffects`, which
 *    isolates a throwing reactor.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const h = vi.hoisted(() => ({
  retire: vi.fn(async (_fact: unknown) => [] as string[]),
  actioned: vi.fn(),
  error: vi.fn(),
  resolve: vi.fn(async (..._a: unknown[]) => ({ ok: false }) as unknown),
}));

vi.mock("@synap/database", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@synap/database")>()),
  db: {},
  resolveStatusMoveTarget: h.resolve,
  retireProposalsSatisfiedBy: h.retire,
}));
vi.mock("@synap/events", () => ({ registerReactor: vi.fn() }));
vi.mock(
  "../../../notifications/mark-proposal-notifications-actioned.js",
  () => ({ markProposalNotificationsActioned: h.actioned })
);
vi.mock("@synap-core/core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@synap-core/core")>()),
  createLogger: () => ({
    info: vi.fn(),
    warn: vi.fn(),
    debug: vi.fn(),
    error: h.error,
  }),
}));

import { retireSatisfiedProposalsReactor as reactor } from "../retire-satisfied-reactor.js";
import type { ReactorPayload } from "@synap/events";

const ENTITY = "f40e7783-21fc-4e91-b4ba-ee29317c21c3";

/** The fan-out payload of an entity move, as `emitLifecycleTransition` builds it. */
function entityMove(over: Record<string, unknown> = {}): ReactorPayload {
  const t = {
    transitionId: "t-1",
    subjectType: "entity",
    subjectId: ENTITY,
    entityId: ENTITY,
    profileSlug: "finding",
    role: null,
    facetId: null,
    property: "status",
    from: "fixing",
    to: "fixed",
    fromCategory: "active",
    category: "done",
    actorKind: "human",
    actorClass: "human",
    appId: null,
    userId: "u1",
    agentUserId: null,
    sessionId: null,
    reason: null,
    staleExpected: false,
    proposalId: null,
    workspaceId: "w1",
    occurredAt: "2026-11-27T18:37:00.000Z",
    recordedAt: "2026-11-27T18:37:00.000Z",
    backdated: false,
    hold: null,
    ...over,
  };
  return {
    subjectType: "entity",
    action: "transition",
    subjectId: ENTITY,
    userId: "u1",
    workspaceId: "w1",
    eventId: "t-1",
    data: { ...t, lifecycleProfile: "finding" },
  } as unknown as ReactorPayload;
}

const deps = { boss: {} } as never;

beforeEach(() => {
  h.retire.mockReset().mockResolvedValue([]);
  h.actioned.mockReset();
  h.error.mockReset();
  h.resolve.mockReset().mockResolvedValue({ ok: false });
});

describe("retire-satisfied-proposals reactor", () => {
  it("matches every transition, nothing else", () => {
    expect(reactor.match!(entityMove())).toBe(true);
    expect(
      reactor.match!({ ...entityMove(), action: "update" } as ReactorPayload)
    ).toBe(false);
  });

  const ACTORS: Array<[string, Record<string, unknown>]> = [
    ["a person's move (moveStatus)", { actorKind: "human" }],
    [
      "an automation step (lifecycle-move, system)",
      { actorKind: "system", actorClass: "system" },
    ],
    [
      "a hold resume (system, with a reason)",
      {
        actorKind: "system",
        actorClass: "system",
        reason: "What it waited on was decided.",
      },
    ],
    [
      "an agent's move a session stage made (stage-subject-status)",
      {
        actorKind: "agent",
        actorClass: "agent",
        agentUserId: "agent-1",
        sessionId: "s-1",
      },
    ],
  ];
  for (const [label, over] of ACTORS) {
    it(`${label} hands the move to the one retire rule`, async () => {
      h.retire.mockResolvedValue(["p-stale"]);
      await reactor.handler(entityMove(over), deps);
      expect(h.retire).toHaveBeenCalledTimes(1);
      expect(h.retire.mock.calls[0]![0]).toEqual({
        kind: "status_move",
        lifecycle: null,
        transition: {
          subjectType: "entity",
          subjectId: ENTITY,
          facetId: null,
          to: "fixed",
          proposalId: null,
          transitionId: "t-1",
          cause: null,
        },
      });
      expect(h.actioned).toHaveBeenCalledWith(["p-stale"]);
    });
  }

  it("hands the moved thing's lifecycle to the rule, so a forward request is spared", async () => {
    const lifecycle = { options: [{ key: "fixed", category: "done" }] };
    h.resolve.mockResolvedValue({ ok: true, target: { lifecycle } });
    await reactor.handler(entityMove(), deps);
    expect(h.resolve).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ entityId: ENTITY })
    );
    expect(h.retire.mock.calls[0]![0]).toMatchObject({ lifecycle });
  });

  it("an approval replay names its proposal, and a role's move its facet", async () => {
    await reactor.handler(
      entityMove({
        actorKind: "agent",
        agentUserId: "agent-1",
        proposalId: "p-approving",
        facetId: "facet-1",
        approvedBy: "u1",
      }),
      deps
    );
    expect(h.retire.mock.calls[0]![0]).toMatchObject({
      transition: { proposalId: "p-approving", facetId: "facet-1" },
    });
  });

  // The move's transition rides along, so each expiry can record which move
  // retired it; a move a reaction made keeps its chain.
  it("hands the rule the move's transition and its own cause", async () => {
    const cause = {
      transitionId: "t-0",
      chainId: "chain-1",
      depth: 1,
      reactionId: "builtin:approved-output-reaches-status",
    };
    await reactor.handler(entityMove({ cause }), deps);
    expect(h.retire.mock.calls[0]![0]).toMatchObject({
      transition: { transitionId: "t-1", cause },
    });
  });

  it("a goal's and a session's move reach the rule too", async () => {
    for (const subjectType of ["track", "focus_session"]) {
      h.retire.mockClear();
      await reactor.handler(
        {
          subjectType,
          action: "transition",
          subjectId: "x-1",
          userId: "u1",
          data: {
            transitionId: "t-2",
            subjectType,
            subjectId: "x-1",
            to: "closed",
            category: "done",
            actorKind: "system",
            proposalId: null,
          },
        } as unknown as ReactorPayload,
        deps
      );
      expect(h.retire.mock.calls[0]![0]).toMatchObject({
        kind: "status_move",
        transition: { subjectType, subjectId: "x-1", to: "closed" },
      });
    }
  });

  it("nothing retired: the bell is left alone", async () => {
    await reactor.handler(entityMove(), deps);
    expect(h.actioned).not.toHaveBeenCalled();
  });

  it("a failed retire is logged at error level and re-thrown: the delivery is retried, the move stands", async () => {
    const boom = new Error("connection reset");
    h.retire.mockRejectedValue(boom);
    await expect(reactor.handler(entityMove(), deps)).rejects.toBe(boom);
    expect(h.error).toHaveBeenCalledTimes(1);
    expect(h.error.mock.calls[0]![0]).toMatchObject({
      err: boom,
      transitionId: "t-1",
      subjectId: ENTITY,
    });
    expect(h.actioned).not.toHaveBeenCalled();
  });
});
