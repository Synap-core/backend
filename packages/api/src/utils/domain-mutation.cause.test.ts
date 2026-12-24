/**
 * ONE CHAIN (reactions plan R2): the api's write doors hand the fan-out an
 * automation's chain as THE cause record (`cause`, `by: "automation"`), never
 * under the older `automationContext` names. Their callers still pass the
 * older names (the facet doors' input, `recordDomainMutation`'s option); the
 * door converts at the emit, so the matcher counts the same chain the
 * reactions engine counts.
 *
 * Driven through the real doors; only the log append and `emitSideEffects`
 * are captured.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const h = vi.hoisted(() => ({
  emitted: [] as Record<string, unknown>[],
}));

vi.mock("@synap/database", async (importOriginal) => {
  // importOriginal + spread, never a total factory (see
  // domain-mutation.event-id.test.ts).
  const actual = await importOriginal<typeof import("@synap/database")>();
  class CapturingEventRepository {
    async append(record: Record<string, unknown>) {
      return { ...record, id: record.id };
    }
  }
  return {
    ...actual,
    sql: {},
    EventRepository: CapturingEventRepository,
    eventRepository: new CapturingEventRepository(),
  };
});

vi.mock("@synap/events", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@synap/events")>();
  return {
    ...actual,
    emitSideEffects: vi.fn(async (p: Record<string, unknown>) => {
      h.emitted.push(p);
    }),
  };
});

import { recordDomainMutation } from "./domain-mutation.js";
import { emitFacetSideEffects } from "../routers/entities/helpers.js";

const OLDER_FORM = {
  automationRunId: "run-2",
  automationId: "auto-b",
  chainDepth: 2,
  rootRunId: "run-0",
  chainAutomationIds: ["auto-a", "auto-b"],
};

const CAUSE = {
  by: "automation",
  automationId: "auto-b",
  transitionId: "run-2",
  chainId: "run-0",
  depth: 2,
  seenAutomationIds: ["auto-a", "auto-b"],
};

beforeEach(() => {
  h.emitted.length = 0;
});

describe("recordDomainMutation emits the chain as THE cause record", () => {
  it("an automation's write: `cause`, never `automationContext`", async () => {
    await recordDomainMutation({
      subjectType: "relation",
      action: "create",
      subjectId: "aaaaaaaa-1111-4111-8111-111111111111",
      userId: "user-1",
      workspaceId: "ws-1",
      automationContext: OLDER_FORM,
      data: { relationType: "knows" },
    });
    await vi.waitFor(() => expect(h.emitted).toHaveLength(1));
    expect(h.emitted[0]!.cause).toEqual(CAUSE);
    expect(h.emitted[0]).not.toHaveProperty("automationContext");
  });

  it("a write nothing caused carries no chain", async () => {
    await recordDomainMutation({
      subjectType: "relation",
      action: "create",
      subjectId: "aaaaaaaa-1111-4111-8111-111111111111",
      userId: "user-1",
      workspaceId: "ws-1",
      data: { relationType: "knows" },
    });
    await vi.waitFor(() => expect(h.emitted).toHaveLength(1));
    expect(h.emitted[0]).not.toHaveProperty("cause");
    expect(h.emitted[0]).not.toHaveProperty("automationContext");
  });
});

describe("the facet door emits the chain as THE cause record", () => {
  it("both emits (the facet's and the parent refresh) carry `cause`", async () => {
    emitFacetSideEffects({
      action: "update",
      entityId: "e-1",
      facetId: "f-1",
      profileSlug: "lead",
      userId: "user-1",
      workspaceId: "ws-1",
      automationContext: OLDER_FORM,
    });
    await vi.waitFor(() => expect(h.emitted).toHaveLength(2));
    for (const e of h.emitted) {
      expect(e.cause).toEqual(CAUSE);
      expect(e).not.toHaveProperty("automationContext");
    }
  });

  it("a facet write nothing caused carries no chain", async () => {
    emitFacetSideEffects({
      action: "update",
      entityId: "e-1",
      facetId: "f-1",
      userId: "user-1",
      workspaceId: "ws-1",
    });
    await vi.waitFor(() => expect(h.emitted).toHaveLength(2));
    for (const e of h.emitted) expect(e).not.toHaveProperty("cause");
  });
});
