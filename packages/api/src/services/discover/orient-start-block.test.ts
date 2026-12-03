/**
 * Orient pinned on a space returns the START BLOCK (`start`), derived from the
 * space contract (space contract L2).
 *
 * Reachability, not shape: the contract the (mocked) source reads is the one
 * the block is built from, so a test that renames a status in the source sees
 * it in `start`. `start` is on a pinned orient of any detail, never on an
 * unpinned one; `contract` stays on full only; a failed derivation is
 * `{ status: "unavailable" }`, never an empty block; a full orient reads fresh.
 *
 * DB-independent: same fake `db` seam as `orient-unjoined-space.test.ts`.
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

const shared = vi.hoisted(() => ({
  read: vi.fn(),
}));
vi.mock("../space-contract/space-start-read.js", () => ({
  readSpaceContractShared: (...a: unknown[]) => shared.read(...a),
}));
vi.mock("./space-brief.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./space-brief.js")>()),
  buildSpaceBrief: async () => ({ name: "A" }),
}));

import { assembleSpaceContract } from "../space-contract/space-contract.js";
import { discover } from "./discover.js";

const caller = {
  profiles: { listProfiles: async () => ({ profiles: [] }) },
} as unknown as Parameters<typeof discover>[0]["caller"];

const contractWithStatus = (status: string) =>
  assembleSpaceContract("ws-a", {
    now: () => new Date("2026-12-02T10:00:00Z"),
    space: async () => ({
      id: "ws-a",
      name: "A",
      updatedAt: null,
      purpose: "Make posts",
      persona: null,
      rules: [],
      skills: [],
      intents: [],
      primaryOutput: "post",
      produces: ["post"],
      helpers: [],
      sourceRoles: {},
      defaultSources: [],
      hiddenSources: 0,
    }),
    flow: async () => ({
      profileSlug: "post",
      states: [
        {
          key: status,
          label: status,
          category: "open",
          humanOnly: false,
          count: 0,
          owners: [],
        },
      ],
      flows: [],
      withheld: [],
    }),
    playbooks: async () => ({ rows: [], truncated: false }),
    uses: async () => ({ rows: [], truncated: false }),
    surfaces: async () => ({ rows: [], unavailable: [] }),
  });

const run = (over: Record<string, unknown> = {}) =>
  discover({
    caller,
    userId: "u1",
    authScopes: ["mcp.read"],
    detail: "light",
    ...over,
  } as Parameters<typeof discover>[0]);

beforeEach(() => {
  h.workspaceRows = [
    { id: "ws-a", name: "A", description: null, settings: {} },
  ];
  h.entityCountRows = [{ workspaceId: "ws-a", count: 3 }];
  h.memberRows = [];
  h.memberReads = 0;
  shared.read.mockReset();
});

describe("orient: the start block", () => {
  it("a pinned light orient carries start, built from the contract read", async () => {
    shared.read.mockResolvedValue(await contractWithStatus("brainstorm"));
    const out = await run({ workspaceId: "ws-a" });
    expect(out.start).toMatchObject({
      name: "A",
      path: {
        status: "derived",
        value: { main: "post", steps: [{ key: "brainstorm" }] },
      },
    });
    // `contract` is the full orient's; `start` first after startHere.
    expect(out.contract).toBeUndefined();
    expect(Object.keys(out).slice(0, 2)).toEqual(["startHere", "start"]);
    expect(shared.read.mock.calls[0]![2]).toMatchObject({
      scope: "start",
      timeoutMs: 2_500,
    });
  });

  it("a full orient carries both: start from the start-scope read, contract from the full-scope read", async () => {
    shared.read.mockResolvedValue(await contractWithStatus("brainstorm"));
    const out = await run({ workspaceId: "ws-a", detail: "full" });
    expect(out.start).toMatchObject({ name: "A" });
    expect(out.contract).toMatchObject({ workspaceId: "ws-a" });
    const scopes = shared.read.mock.calls.map((c) => c[2].scope).sort();
    expect(scopes).toEqual(["full", "start"]);
    for (const c of shared.read.mock.calls)
      expect(c[2]).toMatchObject({ accessChecked: true, timeoutMs: 2_500 });
  });

  it("a full orient still returns a start when the full contract read is slow or fails", async () => {
    const good = await contractWithStatus("brainstorm");
    shared.read.mockImplementation(
      async (_r: unknown, _w: unknown, o: { scope: string }) => {
        if (o.scope === "full")
          throw new Error("the space contract could not be read yet: retry");
        return good;
      }
    );
    const out = await run({ workspaceId: "ws-a", detail: "full" });
    expect(out.start).toMatchObject({
      name: "A",
      ageSeconds: expect.any(Number),
    });
    expect(out.contract).toMatchObject({ status: "unavailable" });
  });

  it("an unpinned orient reads no contract and has no start", async () => {
    const out = await run();
    expect(out.start).toBeUndefined();
    expect(shared.read).not.toHaveBeenCalled();
  });

  it("a failed derivation is unavailable, not an empty block", async () => {
    shared.read.mockRejectedValue(new Error("flow down"));
    const out = await run({ workspaceId: "ws-a", detail: "full" });
    expect(out.start).toEqual({ status: "unavailable", error: "flow down" });
    expect(out.contract).toEqual({ status: "unavailable", error: "flow down" });
  });
});
