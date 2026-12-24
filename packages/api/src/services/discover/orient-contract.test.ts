/**
 * Orient carries the space CONTRACT only on a FULL orient pinned to a space,
 * and says why when the derivation failed (the error text, never a bare
 * "unavailable", never a silent drop).
 *
 * Harness: the table-identity fake `db` of `orient-archived-space.test.ts`;
 * the contract read itself is replaced (its adapters have their own PGlite
 * suite, `space-contract-sources.pglite.test.ts`). This proves the gating and
 * the failure arm of `discover()`, not the contract.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";

const h = vi.hoisted(() => ({
  workspaceRows: [] as Record<string, unknown>[],
  entityCountRows: [] as Record<string, unknown>[],
  memberRows: [] as Record<string, unknown>[],
  memberReads: 0,
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@synap/database")>();
  const thenable = (rows: unknown[]) => ({
    then: (
      resolve: (v: unknown[]) => unknown,
      reject?: (e: unknown) => unknown
    ) => Promise.resolve(rows).then(resolve, reject),
  });
  const chain = (rows: unknown[], groupRows: unknown[] = []) => {
    const self: Record<string, unknown> = {
      where: () => self,
      limit: () => self,
      orderBy: () => self,
      groupBy: () => thenable(groupRows),
      then: (
        resolve: (v: unknown[]) => unknown,
        reject?: (e: unknown) => unknown
      ) => Promise.resolve(rows).then(resolve, reject),
    };
    return self;
  };
  const fakeDb = {
    select: () => ({
      from: (table: unknown) => {
        if (table === actual.workspaces) return chain(h.workspaceRows);
        if (table === actual.workspaceMembers) {
          h.memberReads++;
          return chain(h.memberRows);
        }
        if (table === actual.entities) return chain([], h.entityCountRows);
        if (table === actual.projects) return chain([]);
        return chain([{ count: 0, oldest: null }]);
      },
    }),
  };
  return {
    ...actual,
    db: fakeDb,
    profileSlugScopeCondition: async () => ({ _tag: "profileSlugScope" }),
  };
});

vi.mock("../../utils/workspace-membership.js", () => ({
  // Imported by the contract read; orient passes `accessChecked`, so never called.
  getUserWorkspaceIds: async () => [],
  resolveFacetVisibilityScope: async () => ({
    userId: "u1",
    workspaceId: undefined,
    allowedWorkspaceIds: [],
  }),
}));

vi.mock("../../routers/hub-protocol/rest/_shared.js", () => ({
  getUserAccessibleWorkspaceIds: async () => ["ws-a", "ws-b"],
}));

vi.mock("../team-roster-context.js", () => ({
  loadTeamRosterForCapture: async () => ({
    members: [],
    names: [],
    instructionBlock: null,
  }),
  formatTeamRosterBlock: () => null,
}));

const contractRead = vi.hoisted(() => ({
  calls: [] as Array<{ userId: string; workspaceId: string }>,
  fail: null as Error | null,
}));
vi.mock("../space-contract/space-contract-sources.js", () => ({
  readSpaceContract: async (
    reader: { userId: string },
    workspaceId: string
  ) => {
    contractRead.calls.push({ userId: reader.userId, workspaceId });
    if (contractRead.fail) throw contractRead.fail;
    return { workspaceId, derivedAt: "now" };
  },
}));

vi.mock("./start-here.js", () => ({
  readRankedLensProfiles: () => Promise.resolve([]),
  buildStartHere: async (p: { learnMoreSkill: string }) => ({
    pendingReview: { count: 0 },
    openSessions: { count: 0, countIsLowerBound: false },
    topKinds: [],
    actions: { count: 0, examples: [], lens: "pod" },
    learnMore: { skill: p.learnMoreSkill },
  }),
}));

import { clearSpaceContractCache } from "../space-contract/space-start-read.js";
import { discover } from "./discover.js";

const caller = {
  profiles: { listProfiles: async () => ({ profiles: [] }) },
} as unknown as Parameters<typeof discover>[0]["caller"];

const run = (detail: "light" | "full", workspaceId?: string) =>
  discover({
    caller,
    userId: "u1",
    authScopes: ["mcp.read"],
    detail,
    ...(workspaceId ? { workspaceId } : {}),
  });

beforeEach(() => {
  h.workspaceRows = [
    {
      id: "ws-a",
      name: "A",
      description: null,
      settings: {},
      archivedAt: null,
    },
  ];
  h.entityCountRows = [{ workspaceId: "ws-a", count: 3 }];
  h.memberRows = [];
  h.memberReads = 0;
  contractRead.calls = [];
  contractRead.fail = null;
  clearSpaceContractCache();
});

describe("orient: the space contract", () => {
  it("is present on a full orient pinned to a space, and was read for that reader and space", async () => {
    const out = await run("full", "ws-a");
    expect(out.contract).toMatchObject({ workspaceId: "ws-a" });
    // Two reads: the start scope (for `start`) and the full scope (for `contract`).
    expect(contractRead.calls).toEqual([
      { userId: "u1", workspaceId: "ws-a" },
      { userId: "u1", workspaceId: "ws-a" },
    ]);
  });

  it("is absent on a light pinned orient (its `start` block carries the read), a full unpinned one and a light unpinned one; an unpinned one never reads it", async () => {
    for (const out of [
      await run("light", "ws-a"),
      await run("full"),
      await run("light"),
    ])
      expect("contract" in out).toBe(false);
    // Only the pinned light orient read it (for `start`), once.
    expect(contractRead.calls).toEqual([{ userId: "u1", workspaceId: "ws-a" }]);
  });

  it("a failed derivation is unavailable WITH its error, and the rest of orient still answers", async () => {
    contractRead.fail = new Error("playbooks: relation does not exist");
    const out = await run("full", "ws-a");
    expect(out.contract).toEqual({
      status: "unavailable",
      error: "playbooks: relation does not exist",
    });
    expect(out.workspaces[0]).toMatchObject({ id: "ws-a" });
  });
});
