/**
 * The `moveStatus` DOOR's ordering (the storage half is proven on PGlite in
 * `@synap/database` apply-status-move.pglite.test.ts):
 *  - governance receives the move classified from the TARGET option;
 *  - a proposed move writes nothing and emits nothing;
 *  - an agent acting on a false belief gets a conflict BEFORE any proposal;
 *  - a moved write emits exactly one transition;
 *  - an approved replay skips governance;
 *  - a mover who may not WRITE the target is refused before governance (the
 *    floor itself is proven on PGlite in status-write-floor.pglite.test.ts).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const h = vi.hoisted(() => ({
  perm: vi.fn(),
  apply: vi.fn(),
  readOnly: vi.fn(async (): Promise<string | null> => null),
  emit: vi.fn(),
  actioned: vi.fn(),
  current: "negotiating" as string | null,
  mayWrite: vi.fn(async () => true),
}));

vi.mock("@synap/database", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@synap/database")>()),
  db: {},
  resolveStatusMoveTarget: vi.fn(async () => ({
    ok: true,
    target: {
      entityId: "e1",
      entityType: "deal",
      workspaceId: "w1",
      facetId: null,
      role: null,
      current: h.current,
      lifecycle: {
        propertySlug: "commercialStage",
        propertyDefId: "d1",
        declaredOnProfileId: "p1",
        unclassified: [],
        options: [
          { key: "draft", category: "open" },
          { key: "negotiating", category: "active" },
          { key: "won", category: "done", humanOnly: true },
          { key: "lost", category: "lost" },
          // W4: a paused step (its holds are pinned below).
          { key: "on-hold", category: "paused" },
        ],
      },
    },
  })),
  classifyStatusMove: (
    lc: {
      options: Array<{ key: string; category: string; humanOnly?: boolean }>;
    },
    to: string
  ) => {
    const o = lc.options.find((x) => x.key === to);
    return o
      ? {
          intoTerminal: o.category === "done" || o.category === "lost",
          humanOnly: o.humanOnly === true,
        }
      : null;
  },
  applyStatusMove: h.apply,
}));
vi.mock("@synap/events", () => ({ dispatchLifecycleTransition: h.emit }));
// Merging successive moves reads pending proposals: proven on PGlite
// (forward-moves.pglite.test.ts); here no move is pending.
vi.mock("../merge-pending-move.js", () => ({
  findMergeablePendingMove: async () => null,
  endMergedMove: vi.fn(),
}));
vi.mock(
  "../../../notifications/mark-proposal-notifications-actioned.js",
  () => ({
    markProposalNotificationsActioned: h.actioned,
  })
);
vi.mock("../../../utils/permission-check.js", () => ({
  checkPermissionOrPropose: h.perm,
}));
// FB1020 B3: the proof is decided by `own-organise.ts` (its own tests); here
// only what the door does with the answer.
const own = vi.hoisted(() => ({
  close: vi.fn(async () => false),
  reopen: vi.fn(async () => false),
}));
vi.mock("../../governance/own-organise.js", () => ({
  ownWorkOrganiseForTaskClose: own.close,
  reopensOwnClose: own.reopen,
}));
vi.mock("../status-write-floor.js", () => ({
  mayWriteStatusTarget: h.mayWrite,
  // Where a shared role's change is judged: utils/shared-role-change.pglite.test.ts.
  statusGateSpace: async (_facet: string, _user: string, lens: unknown) => lens,
}));
// Whether a refused mover may read the thing is proven on PGlite in
// utils/read-only-words.pglite.test.ts; here they may not.
vi.mock("../../../utils/read-only-words.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  readOnlyStatusReason: h.readOnly,
}));
// The stage-gate plan reads the open sessions about the thing; no session
// here (its refusal and routing are proven on PGlite in
// focus-sessions/__tests__/subject-move-gate.pglite.test.ts).
vi.mock("../../focus-sessions/subject-move-gate.js", () => ({
  planSubjectMoveGates: async () => ({ kind: "none" }),
  enterGatedStages: async () => ({ kind: "passed" }),
}));

import { moveStatus, statusMoveActorFor } from "../move-status.js";
import {
  grantOfScope,
  runWithActingAgent,
  runWithGrant,
} from "@synap/database";

const AGENT = { kind: "agent" as const, userId: "u1", agentUserId: "a1" };

beforeEach(() => {
  h.perm.mockReset();
  h.apply.mockReset();
  h.emit.mockReset();
  h.actioned.mockReset();
  h.current = "negotiating";
  own.close.mockReset();
  own.close.mockResolvedValue(false);
  own.reopen.mockReset();
  own.reopen.mockResolvedValue(false);
  h.mayWrite.mockReset();
  h.mayWrite.mockResolvedValue(true);
});

describe("moveStatus door", () => {
  it("a mover who may not write the target is refused before governance", async () => {
    h.mayWrite.mockResolvedValue(false);
    const r = await moveStatus({ entityId: "e1", to: "lost", actor: AGENT });
    expect(r).toMatchObject({ status: "refused", code: "NOT_FOUND" });
    expect(h.mayWrite).toHaveBeenCalledWith(
      expect.objectContaining({ entityId: "e1" }),
      "u1"
    );
    expect(h.perm).not.toHaveBeenCalled();
    expect(h.apply).not.toHaveBeenCalled();
  });

  it("a mover who may read it is told so, with its own code", async () => {
    h.mayWrite.mockResolvedValue(false);
    h.readOnly.mockResolvedValueOnce("You can read this.");
    const r = await moveStatus({ entityId: "e1", to: "lost", actor: AGENT });
    expect(r).toEqual({
      status: "refused",
      code: "READ_ONLY",
      reason: "You can read this.",
    });
    expect(h.apply).not.toHaveBeenCalled();
  });

  it("server code and an approved replay are not re-floored", async () => {
    h.mayWrite.mockResolvedValue(false);
    h.apply.mockResolvedValue({ status: "moved", transition: { to: "lost" } });
    await moveStatus({
      entityId: "e1",
      to: "lost",
      actor: { kind: "system", userId: "u1" },
    });
    await moveStatus({
      entityId: "e1",
      to: "lost",
      actor: AGENT,
      approvedProposalId: "p1",
    });
    expect(h.mayWrite).not.toHaveBeenCalled();
    expect(h.apply).toHaveBeenCalledTimes(2);
  });

  it("governs with the target option's classification, then writes and emits once", async () => {
    h.perm.mockResolvedValue({ granted: true, autoApprovedProposalId: "r1" });
    h.apply.mockResolvedValue({ status: "moved", transition: { to: "lost" } });
    const r = await moveStatus({ entityId: "e1", to: "lost", actor: AGENT });
    expect(r.status).toBe("moved");
    expect(h.perm).toHaveBeenCalledTimes(1);
    expect(h.perm.mock.calls[0][0]).toMatchObject({
      subjectType: "entity",
      action: "transition",
      agentUserId: "a1",
      lifecycleMove: { intoTerminal: true, humanOnly: false },
      data: { expectedFrom: "negotiating", to: "lost" },
    });
    expect(h.apply.mock.calls[0][1]).toMatchObject({ proposalId: "r1" });
    expect(h.emit).toHaveBeenCalledTimes(1);
  });

  it("a proposed move writes nothing and emits nothing", async () => {
    h.perm.mockResolvedValue({
      granted: false,
      proposalId: "p9",
      proposalType: "entity.transition",
      reviewUrl: "x",
    });
    const r = await moveStatus({ entityId: "e1", to: "won", actor: AGENT });
    expect(r).toMatchObject({ status: "proposed", proposalId: "p9" });
    expect(h.perm.mock.calls[0][0].lifecycleMove).toEqual({
      intoTerminal: true,
      humanOnly: true,
      outOfTerminal: false,
    });
    expect(h.apply).not.toHaveBeenCalled();
    expect(h.emit).not.toHaveBeenCalled();
  });

  // Finding 2d84febb: the door tells governance a move REOPENS a thing (from
  // a done/lost option to an open one), read from the lifecycle's own
  // categories, and passes the birth writer's flag through untouched.
  it("a move out of done/lost tells governance it reopens; a birth says so", async () => {
    h.perm.mockResolvedValue({
      granted: false,
      proposalId: "p8",
      proposalType: "entity.transition",
      reviewUrl: "x",
    });
    h.current = "lost";
    await moveStatus({
      entityId: "e1",
      to: "negotiating",
      actor: AGENT,
      atSessionBirth: true,
    });
    expect(h.perm.mock.calls[0][0].lifecycleMove).toEqual({
      intoTerminal: false,
      humanOnly: false,
      outOfTerminal: true,
      atSessionBirth: true,
    });
    await moveStatus({ entityId: "e1", to: "draft", actor: AGENT });
    expect(h.perm.mock.calls[1][0].lifecycleMove).toEqual({
      intoTerminal: false,
      humanOnly: false,
      outOfTerminal: true,
    });
    expect(h.perm.mock.calls[1][0].reasoning).toBe("Reopens it: lost → draft.");
    // lost -> won stays among the settled: not a reopen
    await moveStatus({ entityId: "e1", to: "won", actor: AGENT });
    expect(h.perm.mock.calls[2][0].lifecycleMove).toMatchObject({
      outOfTerminal: false,
    });
  });

  it("an agent's false belief is a conflict before any proposal", async () => {
    const r = await moveStatus({
      entityId: "e1",
      expectedFrom: "draft",
      to: "lost",
      actor: AGENT,
    });
    expect(r).toEqual({
      status: "conflict",
      expectedFrom: "draft",
      actual: "negotiating",
    });
    expect(h.perm).not.toHaveBeenCalled();
    expect(h.apply).not.toHaveBeenCalled();
  });

  it("refuses an unknown option without governing", async () => {
    const r = await moveStatus({ entityId: "e1", to: "closed", actor: AGENT });
    expect(r.status).toBe("refused");
    expect(h.perm).not.toHaveBeenCalled();
  });

  it("an approved replay skips governance", async () => {
    h.apply.mockResolvedValue({ status: "moved", transition: {} });
    await moveStatus({
      entityId: "e1",
      to: "lost",
      expectedFrom: "negotiating",
      actor: AGENT,
      approvedProposalId: "p9",
    });
    expect(h.perm).not.toHaveBeenCalled();
    expect(h.apply.mock.calls[0][1]).toMatchObject({ proposalId: "p9" });
  });

  it("an UNATTRIBUTED agent is governed on the AI ladder, never as a person, and is strict", async () => {
    h.perm.mockResolvedValue({ granted: true });
    h.apply.mockResolvedValue({ status: "moved", transition: {} });
    await moveStatus({
      entityId: "e1",
      to: "lost",
      actor: { kind: "agent", userId: "u1", agentUserId: null },
    });
    expect(h.perm.mock.calls[0][0]).toMatchObject({
      source: "intelligence",
      agentUserId: undefined,
    });
    expect(h.apply.mock.calls[0][1]).toMatchObject({ strict: true });
  });

  it("a person's move is governed as the user and wins (not strict)", async () => {
    h.perm.mockResolvedValue({ granted: true });
    h.apply.mockResolvedValue({ status: "moved", transition: {} });
    await moveStatus({
      entityId: "e1",
      to: "lost",
      actor: { kind: "human", userId: "u1" },
    });
    expect(h.perm.mock.calls[0][0]).toMatchObject({ source: "user" });
    expect(h.apply.mock.calls[0][1]).toMatchObject({ strict: false });
  });

  // F16, every actor: the door no longer expires stale proposals itself (it
  // did for a person's move only). It delivers the move, and the one
  // transition reactor (`retire-satisfied-reactor.ts`, its own test) retires
  // them for every writer's move; a failure there never fails this one.
  it("a moved write is delivered, whoever moved it: the retire reactor runs there (F16)", async () => {
    h.perm.mockResolvedValue({ granted: true });
    h.apply.mockResolvedValue({
      status: "moved",
      transition: { transitionId: "t1", actorKind: "human", to: "lost" },
    });
    const r = await moveStatus({
      entityId: "e1",
      to: "lost",
      actor: { kind: "human", userId: "u1" },
    });
    expect(r.status).toBe("moved");
    expect(h.emit).toHaveBeenCalledWith("t1");
    expect(h.actioned).not.toHaveBeenCalled();

    h.apply.mockResolvedValue({
      status: "moved",
      transition: { transitionId: "t2", actorKind: "agent", to: "lost" },
    });
    await moveStatus({ entityId: "e1", to: "lost", actor: AGENT });
    expect(h.emit).toHaveBeenLastCalledWith("t2");
  });

  it("a move already pending is folded: the reply names the open proposal (D2)", async () => {
    h.perm.mockResolvedValue({
      granted: false,
      proposalId: "p-open",
      proposalType: "entity.transition",
      summary: "Move",
      reasoning: "",
      reviewPath: "/open/p-open",
      reviewUrl: "https://pod/open/p-open",
      deduped: true,
    });
    const r = await moveStatus({ entityId: "e1", to: "lost", actor: AGENT });
    expect(r).toMatchObject({
      status: "proposed",
      proposalId: "p-open",
      deduped: true,
    });
    expect(h.apply).not.toHaveBeenCalled();
  });

  it("an approval replay with no agent is strict compare-and-set", async () => {
    h.apply.mockResolvedValue({ status: "moved", transition: {} });
    const r = await moveStatus({
      entityId: "e1",
      to: "lost",
      expectedFrom: "draft",
      actor: { kind: "human", userId: "approver" },
      approvedProposalId: "p9",
    });
    // The belief is already false: a stale approval, nothing written.
    expect(r).toEqual({
      status: "conflict",
      expectedFrom: "draft",
      actual: "negotiating",
    });
    expect(h.apply).not.toHaveBeenCalled();
  });
});

describe("statusMoveActorFor (who a request-door move is made by)", () => {
  const WIRE = { userId: "u1", req: {} };
  it("an attributed agent is an agent", () => {
    expect(
      statusMoveActorFor(WIRE, { source: "intelligence", agentUserId: "a1" })
        .actor
    ).toEqual({ kind: "agent", userId: "u1", agentUserId: "a1" });
  });
  it("a hub / service key with no agent is an UNATTRIBUTED agent, never human", () => {
    const hubCtx = {
      userId: "u1",
      source: "intelligence",
      isHubProtocol: true,
    };
    expect(statusMoveActorFor(hubCtx, {}).actor).toEqual({
      kind: "agent",
      userId: "u1",
      agentUserId: null,
    });
    // Even when the body claims a person or the system.
    expect(statusMoveActorFor(hubCtx, { source: "user" }).actor.kind).toBe(
      "agent"
    );
    expect(statusMoveActorFor(hubCtx, { source: "system" }).actor.kind).toBe(
      "agent"
    );
    expect(
      statusMoveActorFor(WIRE, { source: "intelligence" }).actor
    ).toMatchObject({ kind: "agent", agentUserId: null });
  });
  it("a wire request cannot claim the system; server code can", () => {
    expect(statusMoveActorFor(WIRE, { source: "system" }).actor.kind).toBe(
      "human"
    );
    expect(
      statusMoveActorFor({ userId: "u1" }, { source: "system" }).actor.kind
    ).toBe("system");
  });
  // A person's app sign-in (`app_person`): its grant names the app and no
  // agent acts in the request — on the hub ctx every hub-scoped key gets.
  const APP = "app_contentstudio";
  const HUB = { userId: "u1", source: "intelligence", isHubProtocol: true };
  const asSignIn = <T>(fn: () => T) =>
    runWithGrant(grantOfScope({ permissions: ["*"] }, APP), fn);
  // The app itself is stamped on the transition (`transitionStamp`), not on
  // the actor: these pin who governs the move.
  it("a person's app sign-in is the PERSON", () => {
    expect(asSignIn(() => statusMoveActorFor(HUB, {}))).toEqual({
      actor: { kind: "human", userId: "u1" },
      approvedProposalId: undefined,
    });
  });
  it("an app sign-in never claims the system (its hub ctx has no req)", () => {
    expect(
      asSignIn(() => statusMoveActorFor(HUB, { source: "system" })).actor
    ).toEqual({ kind: "human", userId: "u1" });
  });
  it("an app sign-in is the person through the hub forwarder's AI source too", () => {
    expect(
      asSignIn(() => statusMoveActorFor(HUB, { source: "intelligence" })).actor
    ).toEqual({ kind: "human", userId: "u1" });
  });
  it("an app's AGENT key stays its agent", () => {
    expect(
      asSignIn(() =>
        runWithActingAgent("a1", () =>
          statusMoveActorFor({ ...HUB, agentUserId: "a1" }, {})
        )
      ).actor
    ).toEqual({ kind: "agent", userId: "u1", agentUserId: "a1" });
  });
  it("a hub key whose grant names no app is still an unattributed agent", () => {
    expect(
      runWithGrant(grantOfScope({ permissions: ["*"] }, "dcr_x"), () =>
        statusMoveActorFor(HUB, {})
      ).actor
    ).toEqual({ kind: "agent", userId: "u1", agentUserId: null });
  });
  it("an internal caller holding a decision replays it", () => {
    expect(
      statusMoveActorFor(
        { userId: "u1", agentUserId: "a1", governanceProposalId: "p1" },
        {}
      )
    ).toEqual({
      actor: { kind: "agent", userId: "u1", agentUserId: "a1" },
      approvedProposalId: "p1",
    });
  });
});

/**
 * fb1020: `in_progress` for a declared `in-progress` used to fail only after
 * the call. The door's input normaliser moves a case/separator variant to the
 * declared option, BEFORE governance — so the proposal, the write and the
 * event all carry the canonical key, and a human-only option stays human-only.
 */
describe("moveStatus input normaliser", () => {
  it("a case/separator variant moves to the declared option, governed as that option", async () => {
    h.perm.mockResolvedValue({
      granted: false,
      proposalId: "p7",
      proposalType: "entity.transition",
      reviewUrl: "x",
    });
    const r = await moveStatus({ entityId: "e1", to: "WON", actor: AGENT });
    expect(r).toMatchObject({ status: "proposed", proposalId: "p7" });
    expect(h.perm.mock.calls[0][0]).toMatchObject({
      lifecycleMove: { intoTerminal: true, humanOnly: true },
      data: { to: "won" },
    });
  });

  it("writes the declared key, never the caller's spelling", async () => {
    h.perm.mockResolvedValue({ granted: true });
    h.apply.mockResolvedValue({ status: "moved", transition: { to: "lost" } });
    await moveStatus({ entityId: "e1", to: " Lost", actor: AGENT });
    expect(h.apply.mock.calls[0][1]).toMatchObject({ to: "lost" });
  });

  it("an unrelated value is still refused, naming the options", async () => {
    const r = await moveStatus({ entityId: "e1", to: "closed", actor: AGENT });
    expect(r).toMatchObject({ status: "refused", code: "UNKNOWN_OPTION" });
    expect((r as { reason: string }).reason).toContain(
      "draft, negotiating, won, lost, on-hold"
    );
    expect(h.perm).not.toHaveBeenCalled();
  });
});

describe("moveStatus door — FB1020 B3: closing its own fresh task", () => {
  it("an agent's terminal move carries the proof when own-organise grants it", async () => {
    own.close.mockResolvedValue(true);
    h.perm.mockResolvedValue({ granted: true, autoApprovedProposalId: "r1" });
    h.apply.mockResolvedValue({ status: "moved", transition: { to: "lost" } });
    await moveStatus({ entityId: "e1", to: "lost", actor: AGENT });
    expect(own.close).toHaveBeenCalledTimes(1);
    expect(h.perm.mock.calls[0][0]).toMatchObject({ ownWorkOrganise: true });
  });

  it("no proof without the grant, for a non-terminal move, or for a person", async () => {
    h.perm.mockResolvedValue({ granted: true });
    h.apply.mockResolvedValue({ status: "moved", transition: { to: "x" } });
    await moveStatus({ entityId: "e1", to: "lost", actor: AGENT });
    expect(h.perm.mock.calls[0][0]).not.toHaveProperty("ownWorkOrganise");

    own.close.mockResolvedValue(true);
    await moveStatus({ entityId: "e1", to: "draft", actor: AGENT });
    await moveStatus({
      entityId: "e1",
      to: "lost",
      actor: { kind: "human", userId: "u1" },
    });
    expect(own.close).toHaveBeenCalledTimes(1); // only the agent's terminal move asked
    for (const call of h.perm.mock.calls.slice(1)) {
      expect(call[0]).not.toHaveProperty("ownWorkOrganise");
    }
  });
});

describe("moveStatus door — W4: a pause says what it waits on", () => {
  it("an agent's pause without a hold is refused BEFORE anything is filed", async () => {
    const r = await moveStatus({ entityId: "e1", to: "on-hold", actor: AGENT });
    expect(r).toMatchObject({ status: "refused", code: "HOLD_REQUIRED" });
    expect((r as { reason: string }).reason).toContain("`hold`");
    expect(h.perm).not.toHaveBeenCalled();
    expect(h.apply).not.toHaveBeenCalled();
  });

  it("an agent's `unspecified` is refused: it is a person's default, not an answer", async () => {
    const r = await moveStatus({
      entityId: "e1",
      to: "on-hold",
      actor: AGENT,
      hold: { on: "unspecified" },
    });
    expect(r).toMatchObject({ status: "refused", code: "HOLD_INVALID" });
    expect(h.perm).not.toHaveBeenCalled();
  });

  it("an agent driving a process stage into a pause records the stage's hold", async () => {
    h.perm.mockResolvedValue({ granted: true });
    h.apply.mockResolvedValue({
      status: "moved",
      transition: { to: "on-hold" },
    });
    const stageHold = { on: "thing" as const, ref: "stage:review" };
    const r = await moveStatus({
      entityId: "e1",
      to: "on-hold",
      actor: AGENT,
      pauseHold: stageHold,
    });
    expect(r.status).toBe("moved");
    // Filed with the move (an approval replays it) and written with it.
    expect(h.perm.mock.calls[0]![0].data).toMatchObject({ hold: stageHold });
    expect(h.apply.mock.calls[0]![1]).toMatchObject({ hold: stageHold });
  });

  it("a stage's hold is not sent with a move that does not pause", async () => {
    h.perm.mockResolvedValue({ granted: true });
    h.apply.mockResolvedValue({ status: "moved", transition: { to: "draft" } });
    await moveStatus({
      entityId: "e1",
      to: "draft",
      actor: AGENT,
      pauseHold: { on: "thing", ref: "stage:review" },
    });
    expect(h.apply.mock.calls[0]![1].hold).toBeUndefined();
  });

  it("an approved replay of an agent's pause filed without a hold is not refused", async () => {
    h.apply.mockResolvedValue({
      status: "moved",
      transition: { to: "on-hold" },
    });
    const r = await moveStatus({
      entityId: "e1",
      to: "on-hold",
      actor: AGENT,
      approvedProposalId: "p-1",
    });
    expect(r.status).toBe("moved");
    expect(h.apply).toHaveBeenCalledTimes(1);
  });
});
