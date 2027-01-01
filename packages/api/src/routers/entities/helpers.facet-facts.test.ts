/**
 * WHAT A ROLE CHANGE SAYS: the facet's own fact and a refresh of its entity,
 * owed in the change's transaction (`oweFacetFacts`), an attach's through the
 * role fact door (`registerRoleAttachFacts`). BOTH of the two carry:
 *   - the origin: a role written while approving a connection-sync import is
 *     `sync`, or every role automation fires once per imported record;
 *   - the chain as THE cause record, never under the older
 *     `automationContext` names, so the matcher counts the true depth.
 * Only the owe is stubbed.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  owed: [] as Record<string, unknown>[],
  door: null as null | {
    owe: (tx: unknown, e: unknown) => Promise<unknown>;
  },
}));

vi.mock("@synap/events", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@synap/events")>()),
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
  registerFacetFactDoor: (door: typeof h.door) => {
    h.door = door;
  },
}));

import { oweFacetFacts, registerRoleAttachFacts } from "./helpers.js";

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
  registerRoleAttachFacts();
  await h.door!.owe(tx, {
    facet: {
      id: "facet-1",
      entityId: "ent-1",
      status: "new",
      workspaceId: null,
      agentUserId: "agent-1",
    },
    profileSlug: "client",
    userId: "user-1",
    context: { fallbackWorkspaceId: "ws-1", ...context },
  });
};

beforeEach(() => {
  h.owed.length = 0;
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

describe("the role fact door", () => {
  it("a sync import's attach is sync on both, and a shared role is pod-wide", async () => {
    await attach({ origin: "sync", automationContext: OLDER_FORM });
    expect(h.owed.map((f) => [f.subjectType, f.action])).toEqual([
      ["entity_facet", "attach"],
      ["entity", "update"],
    ]);
    for (const f of h.owed) {
      expect(f.tx).toBe(tx);
      expect(f).toMatchObject({
        origin: "sync",
        cause: CAUSE,
        workspaceId: "ws-1",
        agentUserId: "agent-1",
      });
      expect(f).not.toHaveProperty("automationContext");
    }
    expect(h.owed[0]!.podWideSubject).toBe(true);
  });

  it("names the record that wears the role, and no other", async () => {
    await attach({
      entityTitle: "Ada Lovelace",
      contextEntityTitle: "The other record",
    });
    expect(h.owed[0]!.data).toMatchObject({
      entityId: "ent-1",
      entityTitle: "Ada Lovelace",
    });
    expect(JSON.stringify(h.owed.map((f) => f.data))).not.toContain(
      "The other record"
    );
  });

  it("an ordinary attach carries neither", async () => {
    await attach();
    expect(h.owed).toHaveLength(2);
    for (const f of h.owed) {
      expect(f).not.toHaveProperty("origin");
      expect(f).not.toHaveProperty("cause");
    }
  });

  it("takes the id its door logs under, and the person who moved the role", async () => {
    const fact = { id: "fact-id", at: new Date(0) };
    await attach({ fact, by: { userId: "merger" } });
    expect(h.owed[0]).toMatchObject({
      ...fact,
      userId: "merger",
      agentUserId: null,
    });
    // The refresh is a fact of its own.
    expect(h.owed[1]!.id).toBeUndefined();
  });
});
