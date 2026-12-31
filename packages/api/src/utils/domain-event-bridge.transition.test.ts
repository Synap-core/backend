/**
 * A status move reaches clients as ONE `entity:updated` (status-flow W7).
 *
 * The status door's one event is `entity.transition.completed`; its log row is
 * appended through the hooked `eventRepository` (`lifecycle-transition.ts`,
 * pinned in its own test), and this bridge turns it into the socket event
 * clients listen for. The payload goes through `validateEmitPayload`, the
 * function the realtime server's `/bridge/emit` answers 400 with.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import type { EventRecord } from "@synap/database";
import { validateEmitPayload } from "@synap/events/realtime-schemas";
import { emitDomainEventToRealtime } from "./domain-event-bridge.js";

// A pod-wide entity's readers come from the entity read floor (DB):
// pinned on real SQL in domain-event-bridge.pod-wide.pglite.test.ts.
const audience = vi.hoisted(() => ({
  readers: ["user_1", "reader_2"] as string[],
  fail: false,
}));
vi.mock("../services/status/status-floor.js", () => ({
  entityAudience: vi.fn(async () => {
    if (audience.fail) throw new Error("floor read failed");
    return audience.readers;
  }),
}));
// Nobody here holds a team role (read from the DB): what a role hides from a
// reader is pinned in access/person-grant-outside-doors.pglite.test.ts.
vi.mock("../access/person-grant.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  runWithPersonGrantOf: async (_id: unknown, fn: () => unknown) => fn(),
  personGrantsForMessage: async () => async (_id: unknown, fn: () => unknown) =>
    fn(),
}));

/** The log row `emitLifecycleTransition` appends for a kind's move. */
function transitionRow(overrides: Partial<EventRecord> = {}): EventRecord {
  return {
    id: "t1",
    timestamp: new Date("2026-10-29T10:00:00Z"),
    subjectId: "e1",
    subjectType: "entity",
    eventType: "entity.transition.completed",
    userId: "u1",
    data: {
      transitionId: "t1",
      subjectType: "entity",
      subjectId: "e1",
      entityId: "e1",
      profileSlug: "deal",
      role: null,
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
      lifecycleProfile: "deal",
    },
    version: 1,
    source: "api",
    ...overrides,
  } as EventRecord;
}

describe("domain-event-bridge — a status move", () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    fetchMock = vi.fn().mockResolvedValue({ ok: true });
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  const bodies = () =>
    fetchMock.mock.calls.map((c) => JSON.parse(c[1].body as string));

  it("an entity's transition is pushed ONCE as entity:updated, to its workspace room", async () => {
    emitDomainEventToRealtime(transitionRow());
    await Promise.resolve();

    expect(bodies()).toHaveLength(1);
    const [body] = bodies();
    expect(body.event).toBe("entity:updated");
    expect(body.workspaceId).toBe("w1");
    expect(body.data).toMatchObject({
      entityId: "e1",
      // Nothing to patch on the entity's top level (the app spreads
      // `changes` there); `facetChange` makes it refetch get + graph.
      changes: {},
      facetChange: {
        property: "commercialStage",
        from: "draft",
        to: "negotiating",
        role: null,
      },
      updatedBy: "a1",
      updatedAt: "2026-10-29T10:00:00.000Z",
    });
  });

  it("the payload passes the realtime server's own validation", async () => {
    emitDomainEventToRealtime(transitionRow());
    emitDomainEventToRealtime(
      transitionRow({
        data: {
          ...transitionRow().data,
          role: "client",
          agentUserId: null,
        },
      })
    );
    await Promise.resolve();

    expect(bodies()).toHaveLength(2);
    for (const body of bodies()) {
      expect(validateEmitPayload(body.event, body.data)).toEqual({ ok: true });
    }
    // A person's move names the person.
    expect(bodies()[1].data.updatedBy).toBe("u1");
  });

  // A pod-wide entity's move reaches each reader's room, the same readers
  // as its `status:transition:completed` (status-realtime.ts).
  it("a pod-wide entity's move is sent once to each reader's room", async () => {
    await emitDomainEventToRealtime(
      transitionRow({ data: { ...transitionRow().data, workspaceId: null } })
    );
    const sent = bodies();
    // Readers user_1 and reader_2, plus the mover u1.
    expect(sent.map((b) => b.userId).sort()).toEqual(
      ["reader_2", "u1", "user_1"].sort()
    );
    for (const body of sent) {
      expect(body.event).toBe("entity:updated");
      expect(body.workspaceId).toBeUndefined();
      expect(validateEmitPayload(body.event, body.data)).toEqual({ ok: true });
    }
  });

  it("a goal's or a session's transition is not bridged (no client listens)", async () => {
    for (const subjectType of ["track", "focus_session"]) {
      emitDomainEventToRealtime(
        transitionRow({
          subjectType,
          eventType: `${subjectType}.transition.completed`,
        })
      );
    }
    await Promise.resolve();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
