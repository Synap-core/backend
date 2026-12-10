/**
 * The ONE transition emitter: one log row + the `entity.transition` fan-out
 * (actor as `userId`, the producer the trigger hop reads), and — for a KIND
 * only — the back-compat `entity.update` fan-out with `changed.<slug>`.
 * Delivery (D8): a failed attempt reports what is still owed, and the retry
 * skips what was delivered; the log row is never appended twice.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const h = vi.hoisted(() => ({
  appended: [] as unknown[],
  emitted: [] as any[],
  /** Reactor ids that fail on their next call (then succeed). */
  failOnce: new Set<string>(),
  appendError: null as unknown,
  settled: [] as any[],
  claim: vi.fn(),
}));
vi.mock("@synap/database", async () => ({
  // The real door, so a wrapped unique violation is recognised as in prod.
  isUniqueViolation: (
    await vi.importActual<typeof import("@synap/database/pg-errors")>(
      "@synap/database/pg-errors"
    )
  ).isUniqueViolation,
  db: {},
  claimTransitionOutbox: h.claim,
  settleTransitionOutbox: async (_db: unknown, id: string, r: unknown) => {
    h.settled.push({ id, ...(r as object) });
  },
  listDueTransitions: async () => [],
  // The SHARED repository — the one whose hooks push to realtime (W7).
  eventRepository: {
    async append(e: { id: string }) {
      if (h.appendError) throw h.appendError;
      h.appended.push(e);
      return { id: e.id };
    },
  },
}));
vi.mock("@synap-core/core", () => ({
  createLogger: () => ({ warn: vi.fn(), info: vi.fn(), error: vi.fn() }),
}));
// Two reactors per fan-out, so a retry can be seen skipping the delivered one.
vi.mock("../side-effects.js", () => ({
  fanOutSideEffects: async (p: any, skip: ReadonlySet<string>) => {
    const delivered: string[] = [];
    const failed: string[] = [];
    for (const id of ["automation", "webhook"]) {
      if (skip.has(id)) continue;
      const key = `${p.action}:${id}`;
      if (h.failOnce.delete(key)) {
        failed.push(id);
        continue;
      }
      if (id === "automation") h.emitted.push(p);
      delivered.push(id);
    }
    return { delivered, failed, queueDown: false };
  },
}));

import {
  dispatchLifecycleTransition,
  emitLifecycleTransition,
  isDualEmittedStatusUpdate,
} from "../lifecycle-transition.js";
import {
  playbookActivatorSentence,
  toBackendTrigger,
} from "@synap-core/types/automations";
import { evaluateTriggerFilterValue } from "@synap-core/types/automations/filter-operators";
import type {
  LifecycleTransitionPayload,
  WorkUnitTransitionPayload,
} from "@synap-core/types/lifecycle";

/** The matcher's rule: every filter key evaluates true against the payload. */
function firesOn(
  data: Record<string, unknown>,
  profileSlug: string,
  to: string
) {
  const s = playbookActivatorSentence({
    playbookId: "pb",
    profileSlug,
    on: "enters_status",
    statusProperty: "commercialStage",
    status: to,
    lifecycle: "declared",
    mode: "run",
  });
  const t = toBackendTrigger(s.trigger!, s.conditions);
  const filters = t.triggerConfig.filters as Record<string, unknown>;
  return Object.entries(filters).every(([k, v]) =>
    evaluateTriggerFilterValue(data[k], v)
  );
}

const T: LifecycleTransitionPayload = {
  transitionId: "t1",
  subjectType: "entity",
  subjectId: "e1",
  entityId: "e1",
  profileSlug: "deal",
  role: null as string | null,
  facetId: null,
  property: "commercialStage",
  from: "draft",
  to: "negotiating",
  fromCategory: "open",
  category: "active",
  actorKind: "agent",
  userId: "u1",
  agentUserId: "a1",
  sessionId: null,
  reason: null,
  staleExpected: false,
  proposalId: null,
  workspaceId: "w1",
  actorClass: "agent",
  appId: null,
  occurredAt: "2026-10-29T10:00:00.000Z",
  recordedAt: "2026-10-29T10:00:00.000Z",
  backdated: false,
  hold: null,
};

/** A goal's move, in the same shape (status-flow W1). */
const G: WorkUnitTransitionPayload = {
  transitionId: "g1",
  subjectType: "track",
  subjectId: "tr1",
  property: "status",
  from: "active",
  to: "paused",
  fromCategory: "active",
  category: "paused",
  actorKind: "system",
  userId: "u1",
  agentUserId: null,
  sessionId: null,
  reason: null,
  staleExpected: false,
  proposalId: null,
  workspaceId: "w1",
  projectId: "p1",
  trackId: "tr1",
  // Moved by the CRM app's key, recorded at the move (W4).
  actorClass: "app",
  appId: "app_crm",
  occurredAt: "2026-10-27T16:00:00.000Z",
  recordedAt: "2026-10-29T09:12:00.000Z",
  backdated: true,
  hold: {
    on: "external",
    until: { date: "2026-11-10T00:00:00.000Z" },
    resumeTo: "active",
    since: "2026-10-27T16:00:00.000Z",
  },
};

beforeEach(() => {
  h.appended = [];
  h.emitted = [];
  h.failOnce.clear();
  h.appendError = null;
  h.settled = [];
  h.claim.mockReset();
});

describe("emitLifecycleTransition", () => {
  it("kind: one log row, the transition fan-out, and the back-compat update fan-out", async () => {
    await emitLifecycleTransition(T);
    expect(h.appended).toHaveLength(1);
    expect(h.appended[0]).toMatchObject({
      type: "entity.transition.completed",
    });
    expect(h.emitted).toHaveLength(2);
    expect(h.emitted[0]).toMatchObject({
      action: "transition",
      userId: "a1",
      // The log row's id IS the transition's: at most one row, ever.
      eventId: "t1",
      data: { to: "negotiating", category: "active", role: null },
    });
    expect(h.emitted[1]).toMatchObject({
      action: "update",
      data: {
        transitionId: "t1",
        "changed.commercialStage": true,
        "previous.commercialStage": "draft",
        commercialStage: "negotiating",
      },
    });
  });

  // W7: consumers that follow the transition skip the dual-emitted update by
  // this rule; an ordinary entities.update payload never matches it.
  it("the dual-emitted update is recognisable as such; an ordinary update is not", async () => {
    await emitLifecycleTransition(T);
    expect(isDualEmittedStatusUpdate(h.emitted[1].data)).toBe(true);
    expect(
      isDualEmittedStatusUpdate({
        profileSlug: "deal",
        changedKeys: ["amount"],
        "changed.amount": true,
        amount: 3,
      })
    ).toBe(false);
    // An ordinary update of a property SLUGGED `transitionId` spreads it flat
    // (entities.update): it is a changed key, never the marker.
    expect(
      isDualEmittedStatusUpdate({
        profileSlug: "deal",
        changedKeys: ["transitionId"],
        "changed.transitionId": true,
        "previous.transitionId": null,
        transitionId: "TR-2026-001",
      })
    ).toBe(false);
    expect(
      isDualEmittedStatusUpdate({
        profileSlug: "deal",
        changedKeys: ["transitionId", "amount"],
        "changed.transitionId": true,
        "changed.amount": true,
        transitionId: "TR-2026-001",
        amount: 3,
      })
    ).toBe(false);
  });

  // A redelivered transition (the sweeper's retry after the log row landed)
  // appends nothing, so the realtime hook on the shared repository pushes
  // the move at most once.
  it("a redelivered transition appends its log row once (one realtime push, at most)", async () => {
    const first = await emitLifecycleTransition(T);
    await emitLifecycleTransition(T, {}, first);
    expect(h.appended).toHaveLength(1);
    // A retry that lost its progress hits the row's id: no second row either.
    h.appendError = Object.assign(new Error("duplicate key"), {
      code: "23505",
    });
    const again = await emitLifecycleTransition(T);
    expect(again.eventId).toBe("t1");
    expect(h.appended).toHaveLength(1);
  });

  it("goal and session: their own event type and subject, the transition fan-out alone", async () => {
    for (const [subjectType, type] of [
      ["track", "track.transition.completed"],
      ["focus_session", "focus_session.transition.completed"],
    ] as const) {
      h.appended = [];
      h.emitted = [];
      await emitLifecycleTransition({ ...G, subjectType });
      expect(h.appended).toHaveLength(1);
      expect(h.appended[0]).toMatchObject({
        id: "g1",
        type,
        subjectType,
        subjectId: "tr1",
        source: "system",
        // The log row is timed at the MOVE (not at the sweeper's delivery)
        // and names the app whose key made it (W4).
        timestamp: new Date("2026-10-29T09:12:00.000Z"),
        appId: "app_crm",
      });
      expect(h.emitted).toHaveLength(1);
      expect(h.emitted[0]).toMatchObject({
        subjectType,
        action: "transition",
        subjectId: "tr1",
        workspaceId: "w1",
        eventId: "g1",
        data: { to: "paused", category: "paused", projectId: "p1" },
      });
      // No profile, no back-compat entity update.
      expect(h.emitted[0].data).not.toHaveProperty("lifecycleProfile");
    }
  });

  it("role: no back-compat update fan-out", async () => {
    await emitLifecycleTransition({ ...T, role: "lead", agentUserId: null });
    expect(h.emitted).toHaveLength(1);
    expect(h.emitted[0]).toMatchObject({ action: "transition", userId: "u1" });
  });

  // SEAM (E1): the payload this emits is the one a compiled enters_status
  // rule filters — driven through the real compiler and the real evaluator.
  it("an enters_status rule fires on its OWN subject's move — kind or role — and no other", async () => {
    await emitLifecycleTransition(T);
    const kindMove = h.emitted[0].data;
    expect(kindMove.lifecycleProfile).toBe("deal");
    expect(firesOn(kindMove, "deal", "negotiating")).toBe(true);
    expect(firesOn(kindMove, "deal", "won")).toBe(false);

    h.emitted = [];
    await emitLifecycleTransition({ ...T, role: "client" });
    const roleMove = h.emitted[0].data;
    expect(roleMove.lifecycleProfile).toBe("client");
    expect(firesOn(roleMove, "client", "negotiating")).toBe(true);
    // A role's move on a deal is NOT the deal's own move.
    expect(firesOn(roleMove, "deal", "negotiating")).toBe(false);
  });
});

describe("dispatchLifecycleTransition — the owed event is delivered once", () => {
  const owed = (progress: { eventId: string | null; delivered: string[] }) => ({
    transition: T,
    emitContext: { correlationId: "c1" },
    attempts: 1,
    ...progress,
  });

  it("a failed reactor leaves the row owed; the retry sends only what is missing", async () => {
    h.failOnce.add("transition:webhook");
    h.claim.mockResolvedValueOnce(owed({ eventId: null, delivered: [] }));
    expect(await dispatchLifecycleTransition("t1")).toBe(false);
    expect(h.settled[0]).toMatchObject({
      id: "t1",
      complete: false,
      eventId: "t1",
      delivered: [
        "transition:automation",
        "update:automation",
        "update:webhook",
      ],
    });
    expect(h.appended).toHaveLength(1);
    expect(h.emitted).toHaveLength(2);

    // The sweeper's retry replays the stored progress.
    h.claim.mockResolvedValueOnce(
      owed({ eventId: h.settled[0].eventId, delivered: h.settled[0].delivered })
    );
    expect(await dispatchLifecycleTransition("t1")).toBe(true);
    expect(h.settled[1]).toMatchObject({ complete: true });
    expect(h.settled[1].delivered).toContain("transition:webhook");
    // Nothing delivered twice; the log row not appended again.
    expect(h.emitted).toHaveLength(2);
    expect(h.appended).toHaveLength(1);
  });

  it("a failed log append fans out nothing — history and triggers never disagree", async () => {
    h.appendError = new Error("events down");
    h.claim.mockResolvedValueOnce(owed({ eventId: null, delivered: [] }));
    expect(await dispatchLifecycleTransition("t1")).toBe(false);
    expect(h.emitted).toHaveLength(0);
    expect(h.settled[0]).toMatchObject({ complete: false, eventId: null });
    expect(h.settled[0].error).toMatch(/log append/);
  });

  it("a log row an earlier attempt wrote (unique violation) counts as written", async () => {
    h.appendError = Object.assign(new Error("duplicate key"), {
      code: "23505",
    });
    h.claim.mockResolvedValueOnce(owed({ eventId: null, delivered: [] }));
    expect(await dispatchLifecycleTransition("t1")).toBe(true);
    expect(h.settled[0]).toMatchObject({ complete: true, eventId: "t1" });
  });

  it("a row already delivered or held by another dispatcher is left alone", async () => {
    h.claim.mockResolvedValueOnce(null);
    expect(await dispatchLifecycleTransition("t1")).toBe(false);
    expect(h.settled).toHaveLength(0);
    expect(h.emitted).toHaveLength(0);
  });
});

/**
 * ONE CHAIN ACROSS BOTH ENGINES (reactions plan R2): the move's own cause
 * reaches the matcher on every fan-out, so the matcher counts the same depth
 * the reactions engine counts. Before R2 a reaction's move reached the
 * matcher with no chain, and an automation's move only through the emit
 * context.
 */
describe("R2: the fan-out hands the matcher the move's own cause", () => {
  const byReaction = {
    reactionId: "builtin:stage-met-advances",
    transitionId: "t0",
    chainId: "t-root",
    depth: 2,
    seenAutomationIds: ["auto-a"],
  };
  const byAutomation = {
    by: "automation" as const,
    automationId: "auto-a",
    transitionId: "run-1",
    chainId: "run-0",
    depth: 1,
    seenAutomationIds: ["auto-a"],
  };

  it("a reaction's move: its cause on the transition and the back-compat update", async () => {
    await emitLifecycleTransition({ ...T, cause: byReaction });
    expect(h.emitted).toHaveLength(2);
    for (const e of h.emitted) {
      expect(e.cause).toEqual(byReaction);
      expect(e).not.toHaveProperty("automationContext");
    }
  });

  it("an automation's move: its cause, on a goal's or a session's fan-out too", async () => {
    await emitLifecycleTransition({ ...G, cause: byAutomation });
    expect(h.emitted).toHaveLength(1);
    expect(h.emitted[0].cause).toEqual(byAutomation);
  });

  it("an outbox row owed before R2 hands over the chain its emit context stored", async () => {
    await emitLifecycleTransition(T, {
      automationContext: {
        automationRunId: "run-1",
        automationId: "auto-a",
        chainDepth: 1,
        rootRunId: "run-0",
        chainAutomationIds: ["auto-a"],
      },
    });
    expect(h.emitted[0].cause).toEqual(byAutomation);
  });

  it("a move nothing caused carries no chain", async () => {
    await emitLifecycleTransition(T);
    for (const e of h.emitted) expect(e).not.toHaveProperty("cause");
  });
});
