/**
 * Orient's MAP only (`discoverMap`, `GET /orient?briefing=false`): the
 * workspaces, projects and a pinned space's brief, WITHOUT the agent briefing
 * (startHere, start, who, team roster, pending review).
 *
 * Why: the briefing is the costly part of orient (10 Dec 2026, live pod:
 * orient 9-16 s beside 0.25 s for `GET /workspaces` under the same load), and
 * the IS reads only the map on every chat turn, then gives up at 2.5 s
 * (finding 83764cb6). Reachability, not shape: each briefing read is a spy,
 * and the map-only answer must START none of them, not merely drop their
 * output. The full orient keeps every one.
 *
 * DB-independent: same fake `db` seam as `orient-start-block.test.ts`.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";

const h = vi.hoisted(() => ({
  workspaceRows: [] as Record<string, unknown>[],
  entityCountRows: [] as Record<string, unknown>[],
  reads: {
    startHere: 0,
    ranked: 0,
    roster: 0,
    pending: 0,
    who: 0,
    contract: 0,
    brief: 0,
  },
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
        if (table === actual.entities) return chain([], h.entityCountRows);
        if (table === actual.projects) return chain([]);
        return chain([]);
      },
    }),
  };
  return {
    ...actual,
    db: fakeDb,
    // Read only by the `who` block: its call count is the `who` read.
    profileSlugScopeCondition: async () => {
      h.reads.who++;
      return { _tag: "profileSlugScope" };
    },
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
  getUserAccessibleWorkspaceIds: async () => ["ws-a"],
}));

vi.mock("../team-roster-context.js", () => ({
  loadTeamRosterForCapture: async () => {
    h.reads.roster++;
    return {
      members: [{ displayName: "Ada", personId: "p1" }],
      names: ["Ada"],
      instructionBlock: "OUR TEAM: Ada",
    };
  },
  formatTeamRosterBlock: () => null,
}));

vi.mock("./pending-review.js", () => ({
  readPendingReviewState: async () => {
    h.reads.pending++;
    return { status: "ok", count: 2, oldestDays: 3, reviewLater: 0 };
  },
}));

vi.mock("./start-here.js", () => ({
  readRankedLensProfiles: () => {
    h.reads.ranked++;
    return Promise.resolve([]);
  },
  buildStartHere: async (p: { learnMoreSkill: string }) => {
    h.reads.startHere++;
    return {
      pendingReview: { count: 2 },
      openSessions: { count: 0, countIsLowerBound: false },
      topKinds: [],
      actions: { count: 0, examples: [], lens: "pod" },
      learnMore: { skill: p.learnMoreSkill },
    };
  },
}));

vi.mock("../space-contract/space-start-read.js", () => ({
  readSpaceContractShared: async () => {
    h.reads.contract++;
    throw new Error("not under test");
  },
}));

vi.mock("./space-brief.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./space-brief.js")>()),
  buildSpaceBrief: async () => {
    h.reads.brief++;
    return { name: "A", purpose: "Make posts" };
  },
}));

import { discover, discoverMap } from "./discover.js";

const caller = {
  profiles: { listProfiles: async () => ({ profiles: [] }) },
} as unknown as Parameters<typeof discover>[0]["caller"];

const params = (over: Record<string, unknown> = {}) =>
  ({
    caller,
    userId: "u1",
    authScopes: ["hub-protocol.read"],
    detail: "light",
    ...over,
  }) as Parameters<typeof discover>[0];

beforeEach(() => {
  h.workspaceRows = [
    {
      id: "ws-a",
      name: "A",
      description: "Make posts for the brand",
      settings: {},
    },
  ];
  h.entityCountRows = [{ workspaceId: "ws-a", count: 3 }];
  for (const k of Object.keys(h.reads) as Array<keyof typeof h.reads>)
    h.reads[k] = 0;
});

describe("orient, map only (briefing off)", () => {
  it("an unpinned map starts none of the briefing reads and says so", async () => {
    const out = await discoverMap(params());
    expect(h.reads).toEqual({
      startHere: 0,
      ranked: 0,
      roster: 0,
      pending: 0,
      who: 0,
      contract: 0,
      brief: 0,
    });
    // Marked, first on the wire: the absence is "not asked", never "nothing waits".
    expect(Object.keys(out)[0]).toBe("briefing");
    expect(out.briefing).toBe(false);
    const body = out as Record<string, unknown>;
    for (const part of [
      "startHere",
      "start",
      "who",
      "teamRoster",
      "pendingReview",
    ])
      expect(body[part]).toBeUndefined();
    // The map itself is whole: the space and its purpose line.
    expect(out.workspaces).toEqual([
      expect.objectContaining({
        id: "ws-a",
        entityCount: 3,
        description: "Make posts for the brand",
      }),
    ]);
  });

  it("a pinned map carries the space brief, read once, and no start block", async () => {
    const out = await discoverMap(params({ workspaceId: "ws-a" }));
    expect(out.brief).toMatchObject({ name: "A", purpose: "Make posts" });
    expect(h.reads).toMatchObject({
      brief: 1,
      ranked: 1,
      startHere: 0,
      roster: 0,
      pending: 0,
      who: 0,
      contract: 0,
    });
    expect((out as Record<string, unknown>).start).toBeUndefined();
  });

  it("the full orient keeps every briefing read and carries no briefing mark", async () => {
    const out = await discover(params({ workspaceId: "ws-a" }));
    expect(h.reads).toMatchObject({
      startHere: 1,
      ranked: 1,
      roster: 1,
      pending: 1,
      who: 1,
      contract: 1,
      brief: 1,
    });
    expect(Object.keys(out)[0]).toBe("startHere");
    expect((out as Record<string, unknown>).briefing).toBeUndefined();
    expect(out.pendingReview).toEqual({
      count: 2,
      oldestDays: 3,
      reviewLater: 0,
    });
    expect(out.teamRoster?.names).toEqual(["Ada"]);
  });
});
