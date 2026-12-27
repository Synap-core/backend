/**
 * WHAT A ROLE CHANGE SAYS: the facet's own fact and a refresh of its entity,
 * owed in the change's transaction (`oweFacetFacts`: update, detach), or
 * emitted for an attach, whose door hands out no transaction
 * (`registerFacetAttachEmitter`). Both forms carry on BOTH of the two:
 *   - the origin: a role written while approving a connection-sync import is
 *     `sync`, or every role automation fires once per imported record;
 *   - the chain as THE cause record, never under the older
 *     `automationContext` names, so the matcher counts the true depth.
 * Only the owe, the emit and the proposal lookup are stubbed.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  emitted: [] as Record<string, unknown>[],
  owed: [] as Record<string, unknown>[],
  syncProposals: new Set<string>(),
  attached: null as null | ((e: unknown) => void | Promise<void>),
}));

vi.mock("@synap/events", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@synap/events")>()),
  emitSideEffects: async (payload: Record<string, unknown>) => {
    h.emitted.push(payload);
  },
  oweEvent: async (tx: unknown, fact: Record<string, unknown>) => {
    h.owed.push({ tx, ...fact });
    return {
      id: `fact-${h.owed.length}`,
      at: new Date(),
      type: "",
      duplicate: false,
    };
  },
}));
vi.mock("@synap/database", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@synap/database")>()),
  isConnectionSyncProposal: async (proposalId: string) =>
    h.syncProposals.has(proposalId),
  registerFacetAttachedEmitter: (fn: typeof h.attached) => {
    h.attached = fn;
  },
}));

import { __resetSyncProposalMemo } from "../../utils/fan-out-origin.js";
import { oweFacetFacts, registerFacetAttachEmitter } from "./helpers.js";

const SYNC_PROP = "11111111-1111-4111-8111-111111111111";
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
const tx = {} as never;
const change = {
  action: "update" as const,
  entityId: "ent-1",
  facetId: "facet-1",
  profileSlug: "client",
  changedKeys: ["score"],
  userId: "user-1",
  workspaceId: "ws-1",
};
const attach = async (context: Record<string, unknown> = {}) => {
  registerFacetAttachEmitter();
  await h.attached!({
    facet: {
      id: "facet-1",
      entityId: "ent-1",
      status: "new",
      workspaceId: null,
    },
    profileSlug: "client",
    userId: "user-1",
    context: { fallbackWorkspaceId: "ws-1", ...context },
  });
  await vi.waitFor(() => expect(h.emitted).toHaveLength(2));
};

beforeEach(() => {
  h.emitted.length = 0;
  h.owed.length = 0;
  h.syncProposals = new Set([SYNC_PROP]);
  __resetSyncProposalMemo();
});

describe("oweFacetFacts", () => {
  it("owes the role's fact and a refresh of its entity, on the change's transaction", async () => {
    await oweFacetFacts(tx, change);
    expect(h.owed.map((f) => [f.subjectType, f.action, f.subjectId])).toEqual([
      ["entity_facet", "update", "facet-1"],
      ["entity", "update", "ent-1"],
    ]);
    for (const f of h.owed) {
      expect(f.tx).toBe(tx);
      expect(f).toMatchObject({ workspaceId: "ws-1", delivery: "full" });
      expect("cause" in f || "origin" in f).toBe(false);
    }
    const [facet, refresh] = h.owed;
    expect(facet!.data).toMatchObject({
      profileSlug: "client",
      changedKeys: ["score"],
    });
    // Only the role's fact is logged: the entity itself was not edited.
    expect(facet!.refresh).toBeUndefined();
    expect(refresh).toMatchObject({
      refresh: true,
      data: { facetChange: true, facetAction: "update", profileSlug: "client" },
    });
  });

  it("both carry the origin and the chain", async () => {
    await oweFacetFacts(tx, {
      ...change,
      action: "detach",
      origin: "sync",
      automationContext: OLDER_FORM,
    });
    expect(h.owed).toHaveLength(2);
    for (const f of h.owed) {
      expect(f).toMatchObject({ origin: "sync", cause: CAUSE });
      expect(f).not.toHaveProperty("automationContext");
    }
  });
});

describe("the attach announcement", () => {
  it("a sync import's attach is sync on both, and a shared role is pod-wide", async () => {
    await attach({ proposalId: SYNC_PROP, automationContext: OLDER_FORM });
    expect(h.emitted.map((e) => [e.subjectType, e.action])).toEqual([
      ["entity_facet", "attach"],
      ["entity", "update"],
    ]);
    for (const e of h.emitted) {
      expect(e).toMatchObject({
        origin: "sync",
        cause: CAUSE,
        workspaceId: "ws-1",
      });
      expect(e).not.toHaveProperty("automationContext");
    }
    expect(h.emitted[0]!.podWideSubject).toBe(true);
  });

  it("an ordinary attach carries neither", async () => {
    await attach();
    for (const e of h.emitted) {
      expect(e).not.toHaveProperty("origin");
      expect(e).not.toHaveProperty("cause");
    }
  });
});
