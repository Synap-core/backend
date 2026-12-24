import { beforeEach, describe, expect, it, vi } from "vitest";

const {
  mockAccessScopeWhere,
  mockChannelVisibilityWhere,
  mockDb,
  mockLoadFacetSlugsBatch,
  mockOwnerPrivateVisibleWhere,
  mockWorkspaceLensWhere,
} = vi.hoisted(() => ({
  mockAccessScopeWhere: vi.fn(() => ({ access: true })),
  mockChannelVisibilityWhere: vi.fn(() => ({ channel: true })),
  mockDb: {
    query: {
      relations: { findMany: vi.fn() },
      entities: { findMany: vi.fn() },
      channels: { findMany: vi.fn() },
      focusSessions: { findMany: vi.fn() },
    },
    select: vi.fn(),
  },
  mockLoadFacetSlugsBatch: vi.fn(),
  mockOwnerPrivateVisibleWhere: vi.fn(() => ({ ownerPrivate: true })),
  mockWorkspaceLensWhere: vi.fn(() => ({ workspace: true })),
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@synap/database")>();
  return {
    ...actual,
    db: mockDb,
    and: vi.fn((...conditions) => ({ and: conditions })),
    or: vi.fn((...conditions) => ({ or: conditions })),
    eq: vi.fn((column, value) => ({ column, value })),
    isNull: vi.fn((column) => ({ isNull: column })),
    desc: vi.fn((column) => ({ desc: column })),
    inArray: vi.fn((column, values) => ({ column, values })),
    loadFacetSlugsBatch: mockLoadFacetSlugsBatch,
  };
});

// importOriginal, NOT a hand-written export list. This factory named only
// VISIBLE_TO + accessScopeWhere while relations.ts also imports
// BELONGS_TO_PROJECT (present at HEAD) — hence the
// `No "BELONGS_TO_PROJECT" export is defined` death. Naming the one missing
// export would have reopened the identical failure within the hour:
// relations.ts is concurrently gaining an `EXPOSURE_RELATION_TYPES` import from
// this same module. Spreading the original absorbs both, and every future one.
vi.mock("../utils/project-scope.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../utils/project-scope.js")>()),
  accessScopeWhere: mockAccessScopeWhere,
}));
// Spread for the same reason as project-scope above: the session read predicate
// (access/session-visibility.ts) imports SESSION_ROOM_CONTEXT_TYPE from here.
vi.mock("../utils/channel-visibility.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../utils/channel-visibility.js")>()),
  channelVisibilityWhere: mockChannelVisibilityWhere,
}));
vi.mock("../utils/user-visible-where.js", () => ({
  workspaceLensWhere: mockWorkspaceLensWhere,
  ownerPrivateVisibleWhere: mockOwnerPrivateVisibleWhere,
}));
vi.mock("../utils/workspace-membership.js", () => ({
  resolveFacetVisibilityScope: vi.fn().mockResolvedValue({ userId: "user-1" }),
}));

// The dependency projection has its own suite; here it is a seam whose rows
// must arrive as graph connections marked `storedAs: "link"`.
const { mockReadDependencyRelations } = vi.hoisted(() => ({
  mockReadDependencyRelations: vi.fn(async (_q: unknown) => [] as unknown[]),
}));
vi.mock(
  "../services/links/dependency-relation-read.js",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("../services/links/dependency-relation-read.js")
    >()),
    readDependencyRelations: mockReadDependencyRelations,
  })
);

import { relationsRouter } from "./relations.js";

const FOCUS = "00000000-0000-4000-8000-000000000001";
const OUTGOING = "00000000-0000-4000-8000-000000000002";
const INCOMING = "00000000-0000-4000-8000-000000000003";
const HIDDEN = "00000000-0000-4000-8000-000000000004";
const WORKSPACE = "00000000-0000-4000-8000-000000000010";

function selectChain(rows: unknown[]) {
  const chain = {
    from: vi.fn(),
    innerJoin: vi.fn(),
    where: vi.fn(),
    orderBy: vi.fn(),
    limit: vi.fn().mockResolvedValue(rows),
  };
  chain.from.mockReturnValue(chain);
  chain.innerJoin.mockReturnValue(chain);
  chain.where.mockReturnValue(chain);
  chain.orderBy.mockReturnValue(chain);
  return chain;
}

describe("relations.getConnections", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockDb.query.relations.findMany.mockResolvedValue([
      {
        id: "00000000-0000-4000-8000-000000000020",
        sourceEntityId: FOCUS,
        targetEntityId: OUTGOING,
        type: "depends_on",
        createdAt: new Date("2026-01-01"),
      },
      {
        id: "00000000-0000-4000-8000-000000000021",
        sourceEntityId: FOCUS,
        targetEntityId: HIDDEN,
        type: "private_edge",
        createdAt: new Date("2026-01-02"),
      },
    ]);
    mockDb.query.entities.findMany.mockResolvedValue([
      {
        id: OUTGOING,
        title: "Visible outgoing",
        type: "task",
        workspaceId: WORKSPACE,
      },
      {
        id: INCOMING,
        title: "Visible incoming",
        type: "project",
        workspaceId: WORKSPACE,
      },
    ]);
    mockDb.query.channels.findMany.mockResolvedValue([]);
    mockDb.query.focusSessions.findMany.mockResolvedValue([]);
    mockLoadFacetSlugsBatch.mockResolvedValue(new Map());
    mockDb.select.mockImplementation((fields: Record<string, unknown>) =>
      selectChain(
        "targetEntityId" in fields
          ? [
              {
                sourceEntityId: FOCUS,
                targetEntityId: OUTGOING,
                propertySlug: "assignee",
                propertyUiHints: { label: "Assignee" },
              },
              {
                sourceEntityId: INCOMING,
                targetEntityId: FOCUS,
                propertySlug: "project",
                propertyUiHints: {},
              },
              {
                sourceEntityId: HIDDEN,
                targetEntityId: FOCUS,
                propertySlug: "private_link",
                propertyUiHints: {},
              },
            ]
          : []
      )
    );
  });

  it("returns relation ids, both structural directions, and only resolved neighbours", async () => {
    const caller = relationsRouter.createCaller({
      authenticated: true,
      userId: "user-1",
      workspaceId: WORKSPACE,
    } as never);

    const result = await caller.getConnections({
      entityId: FOCUS,
      workspaceId: WORKSPACE,
      limit: 50,
    });

    expect(result.connections).toEqual([
      expect.objectContaining({
        entityId: OUTGOING,
        relationId: "00000000-0000-4000-8000-000000000020",
        source: "graph",
      }),
      expect.objectContaining({
        entityId: OUTGOING,
        direction: "outgoing",
        source: "property",
        propertySlug: "assignee",
      }),
      expect.objectContaining({
        entityId: INCOMING,
        direction: "incoming",
        source: "property",
        propertySlug: "project",
      }),
    ]);
    expect(
      result.connections.map((connection) => connection.entityId)
    ).not.toContain(HIDDEN);
    // Relations: the lensed owner-private floor (pod-wide edges stay their
    // author's).
    expect(mockOwnerPrivateVisibleWhere).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      "user-1",
      { lens: WORKSPACE }
    );
    expect(mockAccessScopeWhere).toHaveBeenCalledWith(
      expect.objectContaining({ userId: "user-1", workspaceLens: WORKSPACE })
    );
  });

  it("a dependency (links blocked_by) arrives as a graph connection marked storedAs:'link'", async () => {
    mockDb.query.relations.findMany.mockResolvedValue([]);
    mockReadDependencyRelations.mockResolvedValueOnce([
      {
        id: "00000000-0000-4000-8000-0000000000aa",
        sourceEntityId: FOCUS,
        targetEntityId: OUTGOING,
        type: "depends_on",
        storedAs: "link",
        createdAt: new Date("2026-01-03"),
      },
    ]);
    const caller = relationsRouter.createCaller({
      authenticated: true,
      userId: "user-1",
      workspaceId: WORKSPACE,
    } as never);

    const result = await caller.getConnections({
      entityId: FOCUS,
      workspaceId: WORKSPACE,
      limit: 50,
    });

    expect(result.connections).toContainEqual(
      expect.objectContaining({
        entityId: OUTGOING,
        source: "graph",
        relationId: "00000000-0000-4000-8000-0000000000aa",
        relationType: "depends_on",
        storedAs: "link",
      })
    );
    expect(mockReadDependencyRelations.mock.calls[0]![0]).toMatchObject({
      touching: { entityIds: [FOCUS], mode: "either" },
    });
  });

  describe("channel connections", () => {
    const CHANNEL_SEEN = "00000000-0000-4000-8000-000000000030";
    const CHANNEL_HIDDEN = "00000000-0000-4000-8000-000000000031";
    const ROOM = "00000000-0000-4000-8000-000000000032";

    /** The select chains the door built, by the fields each one selects. */
    function routeSelects(rows: {
      threadCandidates: unknown[];
      roomCandidates: unknown[];
      visible: unknown[];
    }) {
      const chains: Array<{
        fields: string[];
        chain: ReturnType<typeof selectChain>;
      }> = [];
      mockDb.select.mockImplementation((fields: Record<string, unknown>) => {
        const keys = Object.keys(fields);
        const chain = selectChain(
          "targetEntityId" in fields
            ? []
            : "relationshipType" in fields
              ? rows.threadCandidates
              : "channelType" in fields
                ? rows.visible
                : keys.length === 1 && "id" in fields
                  ? rows.roomCandidates
                  : []
        );
        chains.push({ fields: keys, chain });
        return chain;
      });
      return chains;
    }

    const call = () =>
      relationsRouter
        .createCaller({
          authenticated: true,
          userId: "user-1",
          workspaceId: WORKSPACE,
        } as never)
        .getConnections({ entityId: FOCUS, workspaceId: WORKSPACE, limit: 50 });

    it("with no candidate channel, the channel read floor is never built or run", async () => {
      const chains = routeSelects({
        threadCandidates: [],
        roomCandidates: [],
        visible: [],
      });

      const result = await call();

      expect(result.counts.threads).toBe(0);
      expect(result.counts.contextChannels).toBe(0);
      expect(mockChannelVisibilityWhere).not.toHaveBeenCalled();
      expect(chains.filter((c) => c.fields.includes("channelType"))).toEqual(
        []
      );
    });

    it("checks every candidate in ONE floored read and drops the hidden ones", async () => {
      const chains = routeSelects({
        threadCandidates: [
          {
            channelId: CHANNEL_SEEN,
            relationshipType: "mentioned",
            createdAt: new Date("2026-02-02"),
          },
          {
            channelId: CHANNEL_HIDDEN,
            relationshipType: "mentioned",
            createdAt: new Date("2026-02-01"),
          },
        ],
        roomCandidates: [{ id: ROOM }, { id: CHANNEL_HIDDEN }],
        visible: [
          {
            id: CHANNEL_SEEN,
            title: "Kickoff thread",
            channelType: "thread",
            workspaceId: WORKSPACE,
            createdAt: new Date("2026-02-02"),
          },
          {
            id: ROOM,
            title: null,
            channelType: "group",
            workspaceId: WORKSPACE,
            createdAt: new Date("2026-02-03"),
          },
        ],
      });

      const result = await call();

      expect(mockChannelVisibilityWhere).toHaveBeenCalledTimes(1);
      const floored = chains.filter((c) => c.fields.includes("channelType"));
      expect(floored).toHaveLength(1);
      // The candidate ids, each once.
      const { inArray } = await import("@synap/database");
      const inArrayIds = vi.mocked(inArray).mock.calls.map((c) => c[1]);
      expect(inArrayIds).toContainEqual([CHANNEL_SEEN, CHANNEL_HIDDEN, ROOM]);

      const channelRows = result.connections.filter(
        (c) => c.source === "thread" || c.source === "context_channel"
      );
      expect(channelRows).toEqual([
        expect.objectContaining({
          source: "thread",
          channelId: CHANNEL_SEEN,
          label: "Kickoff thread",
          channelWorkspaceId: WORKSPACE,
          channelRelationshipType: "mentioned",
        }),
        expect.objectContaining({
          source: "context_channel",
          channelId: ROOM,
          label: "group",
        }),
      ]);
      expect(channelRows.map((c) => c.channelId)).not.toContain(CHANNEL_HIDDEN);
    });
  });
});
