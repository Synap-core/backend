/**
 * The ONE effect that retires the proposals a move made moot (wave 73ecd5cb
 * D1), on the declared rules `builtin:moot-proposals-retire` (an entity's
 * move) and `builtin:moot-slot-proposals-retire` (a slot's), driven here as
 * the reactions job hands it a move: its plan, then its apply, with the move
 * as the job reads it: the fan-out payload's flat transition, `data`. Its rule
 * (`retireProposalsSatisfiedBy`) is proven on PGlite in `@synap/database` (`retire-satisfied-proposals.moves.pglite.test.ts`);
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
 *  - only the subject types that can retire anything reach it: a goal's or a
 *    session's move matches neither rule, so it queues no job;
 *  - what it retired leaves the bell;
 *  - a failed retire is logged at error level and re-thrown, so the reactions
 *    job is retried while the move stands: the rule runs after the move
 *    committed, in its own job.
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
// Which start requests moved on: `playbooks/start-moved-on.pglite.test.ts`.
vi.mock("../../playbooks/start-moved-on.js", () => ({
  runRequestsMovedOn: async () => [],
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

import { retireMootReactionEffect } from "../../reactions/retire-moot-effect.js";
import type { ReactorPayload } from "@synap/events";
import {
  BUILT_IN_REACTIONS,
  factReactionMatches,
  reactionMatches,
} from "@synap/jobs/utils/reactions.js";
import {
  MOOT_PROPOSALS_REACTION_ID,
  MOOT_SLOT_PROPOSALS_REACTION_ID,
} from "@synap/jobs/utils/reactions/built-ins/proposals.js";

const RULE = BUILT_IN_REACTIONS.find(
  (r) => r.id === MOOT_PROPOSALS_REACTION_ID
)!;

/** The move as the reactions job hands it to the rule: plan, then apply. */
async function deliver(payload: ReactorPayload): Promise<void> {
  const t = payload.data as unknown as Parameters<
    typeof retireMootReactionEffect.plan
  >[0];
  for (const w of await retireMootReactionEffect.plan(t, RULE)) {
    await retireMootReactionEffect.apply(w, {
      transition: t,
      reaction: RULE,
      cause: {
        transitionId: t.transitionId,
        chainId: t.transitionId,
        depth: 1,
      },
    });
  }
}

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

beforeEach(() => {
  h.retire.mockReset().mockResolvedValue([]);
  h.actioned.mockReset();
  h.error.mockReset();
  h.resolve.mockReset().mockResolvedValue({ ok: false });
});

const SLOT_RULE = BUILT_IN_REACTIONS.find(
  (r) => r.id === MOOT_SLOT_PROPOSALS_REACTION_ID
)!;

describe("the retire rules", () => {
  it("match an entity's move and a slot's move, nothing else", () => {
    const t = entityMove().data as never;
    expect(reactionMatches(RULE, t)).toBe(true);
    expect(reactionMatches(SLOT_RULE, t)).toBe(false);
    const slot = { ...entityMove().data, subjectType: "slot" } as never;
    expect(reactionMatches(RULE, slot)).toBe(false);
    expect(reactionMatches(SLOT_RULE, slot)).toBe(true);
    // Not a move (an entity update): a rule on moves never hears it.
    expect(
      factReactionMatches(RULE, { type: "entity.updated.completed" })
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
      await deliver(entityMove(over));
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
    await deliver(entityMove());
    expect(h.resolve).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ entityId: ENTITY })
    );
    expect(h.retire.mock.calls[0]![0]).toMatchObject({ lifecycle });
  });

  it("an approval replay names its proposal, and a role's move its facet", async () => {
    await deliver(
      entityMove({
        actorKind: "agent",
        agentUserId: "agent-1",
        proposalId: "p-approving",
        facetId: "facet-1",
        approvedBy: "u1",
      })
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
    await deliver(entityMove({ cause }));
    expect(h.retire.mock.calls[0]![0]).toMatchObject({
      transition: { transitionId: "t-1", cause },
    });
  });

  it("a goal's and a session's move match neither rule: they retire nothing", () => {
    for (const subjectType of ["track", "focus_session", "playbook_run"]) {
      const move = {
        subjectType,
        subjectId: "x-1",
        to: "closed",
        category: "done",
      } as never;
      expect(reactionMatches(RULE, move)).toBe(false);
      expect(reactionMatches(SLOT_RULE, move)).toBe(false);
    }
  });

  it("nothing retired: the bell is left alone", async () => {
    await deliver(entityMove());
    expect(h.actioned).not.toHaveBeenCalled();
  });

  it("a failed retire is logged at error level and re-thrown: the delivery is retried, the move stands", async () => {
    const boom = new Error("connection reset");
    h.retire.mockRejectedValue(boom);
    await expect(deliver(entityMove())).rejects.toBe(boom);
    expect(h.error).toHaveBeenCalledTimes(1);
    expect(h.error.mock.calls[0]![0]).toMatchObject({
      err: boom,
      transitionId: "t-1",
      subjectId: ENTITY,
    });
    expect(h.actioned).not.toHaveBeenCalled();
  });
});
