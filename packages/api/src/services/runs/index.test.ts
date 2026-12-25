import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Regression lock: `listRunGroups` (the grouped/collapsed runs view — one row
 * per automation/playbook) MUST apply the SAME `userVisibleWhere` user-floor
 * predicate that `listRuns` applies per-row. Without it, a group's counts
 * (runCount/completedCount/latestRunId/...) would silently fold in runs from
 * workspaces the caller cannot see — a cross-workspace leak invisible to the
 * UI (it just shows a bigger, wrong number).
 *
 * DB is mocked (no live Postgres here, mirroring
 * `automations.match-for-entity.test.ts` / `relations.get-connections.test.ts`):
 * the assertions are on the COMPOSED query — that `userVisibleWhere` is
 * invoked with the exact same column+userId `listAutomationRuns`/
 * `listPlaybookRuns` use, and that the returned predicate actually lands in
 * the `.where(and(...))` tree passed to the DB (not silently dropped).
 */

const { mockDb, mockUserVisibleWhere } = vi.hoisted(() => ({
  mockDb: { select: vi.fn() },
  mockUserVisibleWhere: vi.fn(),
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@synap/database")>();
  return {
    ...actual,
    db: mockDb,
    and: vi.fn((...conditions: unknown[]) => ({
      and: conditions.filter((c) => c !== undefined),
    })),
    eq: vi.fn((column: unknown, value: unknown) => ({ eq: [column, value] })),
    gt: vi.fn((column: unknown, value: unknown) => ({ gt: [column, value] })),
    lt: vi.fn((column: unknown, value: unknown) => ({ lt: [column, value] })),
    or: vi.fn((...conditions: unknown[]) => ({
      or: conditions.filter((c) => c !== undefined),
    })),
    asc: vi.fn((column: unknown) => ({ asc: column })),
    desc: vi.fn((column: unknown) => ({ desc: column })),
    drizzleSql: Object.assign(
      vi.fn((strings: TemplateStringsArray) => ({ sql: strings.join("?") })),
      { raw: vi.fn() }
    ),
  };
});

vi.mock("../../utils/user-visible-where.js", () => ({
  userVisibleWhere: mockUserVisibleWhere,
  workspaceLensWhere: vi.fn(() => ({ workspaceLens: true })),
  ownerPrivateVisibleWhere: vi.fn(() => ({ ownerPrivate: true })),
}));

vi.mock("../../utils/project-scope.js", () => ({
  accessScopeWhere: vi.fn(() => ({ accessScope: true })),
}));
// A run's content by its reader's rights: `run-content.pglite.test.ts`.
const mockReadRunContent = vi.hoisted(() => vi.fn());
vi.mock("./run-content.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./run-content.js")>()),
  readRunContent: mockReadRunContent,
}));

import {
  buildNodeLabelMap,
  buildNodeTypeMap,
  compareRunsForPage,
  getRun,
  listRunGroups,
  listRunGroupsPage,
  listRuns,
  listRunsPage,
  parseRunDefinitionSnapshot,
  parseRunPathTaken,
} from "./index.js";
import {
  decodeRunCursor,
  decodeRunGroupCursor,
  encodeRunCursor,
} from "../../utils/keyset-cursor.js";

/** Chainable select() builder — supports the automation/playbook groupBy shape. */
function selectChain(rows: unknown[]) {
  const captured: { where?: unknown } = {};
  const chain = {
    from: vi.fn(),
    innerJoin: vi.fn(),
    leftJoin: vi.fn(),
    where: vi.fn(),
    groupBy: vi.fn(),
    having: vi.fn(),
    orderBy: vi.fn(),
    limit: vi.fn().mockResolvedValue(rows),
    _captured: captured,
  };
  chain.from.mockReturnValue(chain);
  chain.innerJoin.mockReturnValue(chain);
  chain.leftJoin.mockReturnValue(chain);
  chain.where.mockImplementation((w: unknown) => {
    captured.where = w;
    return chain;
  });
  chain.groupBy.mockReturnValue(chain);
  chain.having.mockReturnValue(chain);
  chain.orderBy.mockReturnValue(chain);
  return chain;
}

/** Select builder for the automation-step query, which resolves at `.where()`. */
function selectWhereChain(rows: unknown[]) {
  const chain = {
    from: vi.fn(),
    where: vi.fn().mockResolvedValue(rows),
  };
  chain.from.mockReturnValue(chain);
  return chain;
}

const USER = "user-1";

describe("runs.listRunGroups — user-floor parity with listRuns", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockUserVisibleWhere.mockReturnValue({ __userVisible: USER });
  });

  it("groupAutomationRuns applies userVisibleWhere(automationRuns.workspaceId, userId) in its WHERE", async () => {
    const chain = selectChain([
      {
        flowId: "auto-1",
        flowName: "Onboard",
        runCount: 3,
        completedCount: 2,
        failedCount: 1,
        hasRunning: false,
        latestStartedAt: new Date("2026-01-02"),
        latestRunId: "run-3",
        latestStatus: "failed",
      },
    ]);
    mockDb.select.mockReturnValue(chain);

    const groups = await listRunGroups({
      userId: USER,
      flowType: "automation",
    });

    expect(groups).toEqual([
      expect.objectContaining({
        flowType: "automation",
        flowId: "auto-1",
        runCount: 3,
      }),
    ]);

    // Same predicate call `listAutomationRuns` (listRuns' per-row ledger) makes:
    // userVisibleWhere(automationRuns.workspaceId, userId) — same column, same user.
    expect(mockUserVisibleWhere).toHaveBeenCalledTimes(1);
    const [column, userId] = mockUserVisibleWhere.mock.calls[0]!;
    expect(userId).toBe(USER);
    expect(column).toMatchObject({ name: "workspace_id" });

    // The floor actually reaches the composed WHERE — not silently dropped.
    const where = chain._captured.where as { and: unknown[] };
    expect(where.and).toContainEqual({ __userVisible: USER });
  });

  it("groupPlaybookRuns applies userVisibleWhere(playbookRuns.workspaceId, userId) in its WHERE", async () => {
    const chain = selectChain([
      {
        flowId: "pb-1",
        flowName: "Weekly digest",
        runCount: 5,
        completedCount: 5,
        failedCount: 0,
        hasRunning: false,
        latestStartedAt: new Date("2026-01-03"),
        latestRunId: "run-9",
        latestStatus: "completed",
      },
    ]);
    mockDb.select.mockReturnValue(chain);

    const groups = await listRunGroups({ userId: USER, flowType: "playbook" });

    expect(groups).toEqual([
      expect.objectContaining({
        flowType: "playbook",
        flowId: "pb-1",
        runCount: 5,
      }),
    ]);

    expect(mockUserVisibleWhere).toHaveBeenCalledTimes(1);
    const [column, userId] = mockUserVisibleWhere.mock.calls[0]!;
    expect(userId).toBe(USER);
    expect(column).toMatchObject({ name: "workspace_id" });

    const where = chain._captured.where as { and: unknown[] };
    expect(where.and).toContainEqual({ __userVisible: USER });
  });

  it("never returns groups when the user-floor predicate would exclude every row (DB does the real filtering)", async () => {
    // With a real Postgres, a userId the caller can't see any workspace for
    // yields zero rows from the ledger — assert listRunGroups just forwards
    // that (no client-side fallback that would re-admit unfiltered rows).
    const chain = selectChain([]);
    mockDb.select.mockReturnValue(chain);

    const groups = await listRunGroups({
      userId: USER,
      flowType: "automation",
    });

    expect(groups).toEqual([]);
  });

  it("merges automation+playbook groups and sorts them when latestStartedAt arrives as a STRING (postgres.js reality)", async () => {
    // `max(startedAt)` comes back from postgres.js as a STRING, not a Date. The
    // merge-sort did `latestStartedAt.getTime()` on it → "getTime is not a
    // function", which broke the diagnose door LIVE (it calls listRunGroups with
    // no flowType, so both ledgers merge and this sort runs). Feed strings and
    // assert: no throw, coerced to real Dates, newest-first order.
    mockDb.select
      .mockReturnValueOnce(
        selectChain([
          {
            flowId: "auto-1",
            flowName: "Onboard",
            runCount: 1,
            completedCount: 1,
            failedCount: 0,
            hasRunning: false,
            latestStartedAt: "2026-01-02T00:00:00.000Z", // STRING, older
            latestRunId: "run-a",
            latestStatus: "completed",
          },
        ])
      )
      .mockReturnValueOnce(
        selectChain([
          {
            flowId: "pb-1",
            flowName: "Digest",
            runCount: 1,
            completedCount: 1,
            failedCount: 0,
            hasRunning: false,
            latestStartedAt: "2026-03-05T00:00:00.000Z", // STRING, newer
            latestRunId: "run-b",
            latestStatus: "completed",
          },
        ])
      );

    const groups = await listRunGroups({ userId: USER });

    // Newest-first: the playbook group (03-05) sorts before the automation (01-02).
    expect(groups.map((g) => g.flowId)).toEqual(["pb-1", "auto-1"]);
    // Coerced to a real Date so every downstream Date consumer is honored.
    expect(groups[0]!.latestStartedAt).toBeInstanceOf(Date);
  });

  it("uses flow kind and id as deterministic ties and returns a continuation cursor", async () => {
    const tiedAt = "2026-03-05T00:00:00.000Z";
    mockDb.select
      .mockReturnValueOnce(
        selectChain([
          {
            flowId: "00000000-0000-4000-8000-000000000001",
            flowName: "Automation",
            runCount: 1,
            completedCount: 1,
            failedCount: 0,
            hasRunning: false,
            latestStartedAt: tiedAt,
            latestRunId: "run-a",
            latestStatus: "completed",
          },
        ])
      )
      .mockReturnValueOnce(
        selectChain([
          {
            flowId: "00000000-0000-4000-8000-000000000002",
            flowName: "Playbook",
            runCount: 1,
            completedCount: 1,
            failedCount: 0,
            hasRunning: false,
            latestStartedAt: tiedAt,
            latestRunId: "run-b",
            latestStatus: "completed",
          },
        ])
      );

    const page = await listRunGroupsPage({ userId: USER, limit: 1 });

    expect(page.groups.map((group) => group.flowType)).toEqual(["automation"]);
    expect(page.nextCursor).not.toBeNull();
    expect(decodeRunGroupCursor(page.nextCursor!)).toEqual({
      at: tiedAt,
      flowType: "automation",
      id: "00000000-0000-4000-8000-000000000001",
    });
  });
});

describe("runs.getRun — exact lookup is independent from feed windows", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockUserVisibleWhere.mockReturnValue({ __userVisible: USER });
  });

  it("loads an authorized automation run by id even when it is older than the former newest-100 window", async () => {
    const oldRunId = "run-older-than-feed-window";
    const oldRun = {
      id: oldRunId,
      automationId: "automation-1",
      flowName: "Long-lived automation",
      status: "completed",
      startedAt: new Date("2024-01-01T00:00:00.000Z"),
      completedAt: new Date("2024-01-01T00:00:01.000Z"),
      workspaceId: "workspace-1",
      subjectEntityId: null,
      error: null,
      stopReason: "budget",
      outputSummary: { summary: "Done" },
      triggeredBy: "event",
      stepsCompleted: 1,
      stepsFailed: 0,
      definitionVersion: 1,
      channelId: null,
      replayOf: null,
    };
    const exactRunQuery = selectChain([oldRun]);
    mockDb.select.mockReturnValueOnce(exactRunQuery);
    mockReadRunContent.mockResolvedValueOnce({
      run: {
        triggerPayload: null,
        outputSummary: { summary: "Done" },
        errorMessage: null,
        definitionSnapshot: null,
        pathTaken: null,
      },
      steps: [],
    });

    const detail = await getRun({
      userId: USER,
      flowType: "automation",
      id: oldRunId,
    });

    expect(detail?.run.id).toBe(oldRunId);
    // The row's stop reason reaches the wire (a no-change turn reads so).
    expect(detail?.run.stopReason).toBe("budget");
    // The one run says what its list row leaves out.
    expect(detail?.run.summary).toBe("Done");
    // The detail query is a direct by-id lookup, not "newest 100 then filter".
    expect(exactRunQuery.limit).toHaveBeenCalledWith(1);
    const where = exactRunQuery._captured.where as {
      and: Array<{ eq?: [unknown, unknown] } | { __userVisible?: string }>;
    };
    expect(
      where.and.some(
        (condition) => "eq" in condition && condition.eq?.[1] === oldRunId
      )
    ).toBe(true);
    // Direct lookup keeps the same user visibility floor as the list query.
    expect(where).toEqual(
      expect.objectContaining({
        and: expect.arrayContaining([{ __userVisible: USER }]),
      })
    );
  });
});

/**
 * `getRun`'s automation branch builds each step's `detail.errorMessage` /
 * `detail.nodeType` from `s.errorMessage` (the step row) and `buildNodeTypeMap`
 * (the run's `definitionSnapshot`) — the fields `RunDetailPanel.handleDiagnose`
 * (browser/) reads to build the "Explain failure" payload. `getRun` itself needs
 * a live Postgres to exercise end-to-end (it composes `listAutomationRuns` +
 * two more `db.select`s that the lightweight chain mock above doesn't model), so
 * this is a PURE UNIT test over the extracted mapping helper instead — it locks
 * the nodeId → nodeType resolution `getRun` depends on for a failed step.
 */
describe("buildNodeTypeMap / buildNodeLabelMap — automation step detail", () => {
  const snapshot = {
    version: 3,
    flowDefinition: {
      nodes: [
        {
          id: "node-1",
          type: "command",
          position: { x: 0, y: 0 },
          data: { label: "Send email" },
        },
        {
          id: "node-2",
          type: "condition",
          position: { x: 240, y: 0 },
          data: {},
        },
      ],
      edges: [],
    },
  };

  it("resolves a failed step's nodeType from the run's definitionSnapshot", () => {
    const nodeTypeById = buildNodeTypeMap(snapshot);
    const nodeLabelById = buildNodeLabelMap(snapshot);

    // Simulates the detail object getRun builds for a failed step row.
    const step = { nodeId: "node-1", errorMessage: "SMTP timeout" };
    const detail = {
      nodeId: step.nodeId,
      nodeLabel: nodeLabelById.get(step.nodeId) ?? null,
      errorMessage: step.errorMessage ?? null,
      nodeType: nodeTypeById.get(step.nodeId) ?? null,
    };

    expect(detail.errorMessage).toBe("SMTP timeout");
    expect(detail.nodeType).toBe("command");
    expect(detail.nodeLabel).toBe("Send email");
  });

  it("falls back to null nodeType for a nodeId absent from the snapshot", () => {
    const nodeTypeById = buildNodeTypeMap(snapshot);
    expect(nodeTypeById.get("unknown-node") ?? null).toBeNull();
  });

  it("tolerates a null/malformed snapshot without throwing", () => {
    expect(buildNodeTypeMap(null).size).toBe(0);
    expect(buildNodeTypeMap(undefined).size).toBe(0);
    expect(
      buildNodeTypeMap({ flowDefinition: { nodes: "not-an-array" } } as never)
        .size
    ).toBe(0);
  });
});

describe("run snapshot/path parsers", () => {
  it("preserves a valid immutable definition snapshot", () => {
    const snapshot = {
      version: 7,
      flowDefinition: {
        nodes: [
          {
            id: "trigger",
            type: "trigger",
            position: { x: 0, y: 0 },
            data: {
              triggerType: "manual",
              label: "On demand",
              config: {},
            },
          },
        ],
        edges: [],
      },
    };

    expect(parseRunDefinitionSnapshot(snapshot)).toEqual(snapshot);
  });

  it("rejects malformed legacy snapshots instead of claiming a graph", () => {
    expect(
      parseRunDefinitionSnapshot({
        version: 2,
        flowDefinition: {
          nodes: [{ id: "missing-position", type: "command", data: {} }],
          edges: [],
        },
      })
    ).toBeNull();
    expect(
      parseRunDefinitionSnapshot({
        version: "2",
        flowDefinition: { nodes: [], edges: [] },
      })
    ).toBeNull();
  });

  it("rejects snapshots with graph references that could not have executed truthfully", () => {
    expect(
      parseRunDefinitionSnapshot({
        version: 3,
        flowDefinition: {
          nodes: [
            {
              id: "trigger",
              type: "trigger",
              position: { x: 0, y: 0 },
              data: {
                triggerType: "manual",
                label: "On demand",
                config: {},
              },
            },
          ],
          edges: [
            {
              id: "dangling",
              source: "trigger",
              target: "missing-node",
            },
          ],
        },
      })
    ).toBeNull();
  });

  it("keeps an empty path meaningful and sanitises duplicate edge ids", () => {
    expect(
      parseRunPathTaken({ traversedEdgeIds: [], prunedEdgeIds: [] })
    ).toEqual({ traversedEdgeIds: [], prunedEdgeIds: [] });
    expect(
      parseRunPathTaken({
        traversedEdgeIds: ["e1", "e1"],
        prunedEdgeIds: ["e2", "e2"],
      })
    ).toEqual({ traversedEdgeIds: ["e1"], prunedEdgeIds: ["e2"] });
  });

  it("returns unknown for a partially malformed path", () => {
    expect(
      parseRunPathTaken({
        traversedEdgeIds: ["e1"],
        prunedEdgeIds: [42],
      })
    ).toBeNull();
  });
});

describe("runs.listRunsPage — keyset pagination over the merged feed", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockUserVisibleWhere.mockReturnValue({ __userVisible: USER });
  });

  /** An `automation_runs` row as `listAutomationRuns` selects it. */
  function automationRow(id: string, startedAt: string) {
    return {
      id,
      automationId: "automation-1",
      flowName: "Nightly digest",
      status: "completed",
      startedAt: new Date(startedAt),
      completedAt: null,
      workspaceId: "workspace-1",
      subjectEntityId: null,
      error: null,
      outputSummary: null,
      triggeredBy: "cron",
      stepsCompleted: 1,
      stepsFailed: 0,
      definitionVersion: 1,
      channelId: null,
      replayOf: null,
    };
  }

  function hasLt(where: { and: unknown[] }): boolean {
    return where.and.some(
      (c) => typeof c === "object" && c !== null && "lt" in c
    );
  }

  it("without a cursor returns what listRuns returns, plus a cursor when more exist", async () => {
    const rows = [
      automationRow("run-3", "2026-03-03T00:00:00.000Z"),
      automationRow("run-2", "2026-03-02T00:00:00.000Z"),
      automationRow("run-1", "2026-03-01T00:00:00.000Z"),
    ];
    const pageQuery = selectChain(rows);
    mockDb.select.mockReturnValueOnce(pageQuery);
    const page = await listRunsPage({
      userId: USER,
      flowType: "automation",
      limit: 2,
    });

    mockDb.select.mockReturnValueOnce(selectChain(rows.slice(0, 2)));
    const legacy = await listRuns({
      userId: USER,
      flowType: "automation",
      limit: 2,
    });

    expect(page.runs.map((r) => r.id)).toEqual(legacy.map((r) => r.id));
    // Two rows of over-fetch: the cursor's own row (re-read) and the one that
    // says "more exists" without a count.
    expect(pageQuery.limit).toHaveBeenCalledWith(4);
    // No cursor → no bound pushed into the ledger.
    expect(hasLt(pageQuery._captured.where as { and: unknown[] })).toBe(false);
    expect(decodeRunCursor(page.nextCursor!)).toEqual({
      at: "2026-03-02T00:00:00.000Z",
      flowType: "automation",
      id: "run-2",
    });
  });

  it("returns no cursor on the last page", async () => {
    mockDb.select.mockReturnValueOnce(
      selectChain([automationRow("run-1", "2026-03-01T00:00:00.000Z")])
    );
    const page = await listRunsPage({
      userId: USER,
      flowType: "automation",
      limit: 2,
    });
    expect(page.runs).toHaveLength(1);
    expect(page.nextCursor).toBeNull();
  });

  it("pushes the bound down to the millisecond's end and drops rows the previous page returned", async () => {
    const at = "2026-03-02T00:00:00.000Z";
    const cursor = encodeRunCursor({
      at: new Date(at),
      flowType: "automation",
      id: "run-b",
    });
    const pageQuery = selectChain([
      // Same millisecond: `run-a` and `run-b` sort at or before the cursor, so
      // the previous page already returned them; `run-c` sorts after it.
      automationRow("run-a", at),
      automationRow("run-b", at),
      automationRow("run-c", at),
      automationRow("run-older", "2026-03-01T00:00:00.000Z"),
    ]);
    mockDb.select.mockReturnValueOnce(pageQuery);

    const page = await listRunsPage({
      userId: USER,
      flowType: "automation",
      limit: 5,
      cursor,
    });

    expect(page.runs.map((r) => r.id)).toEqual(["run-c", "run-older"]);
    expect(page.nextCursor).toBeNull();
    const where = pageQuery._captured.where as { and: unknown[] };
    expect(where.and).toContainEqual({
      lt: [
        expect.objectContaining({ name: "started_at" }),
        new Date(new Date(at).getTime() + 1),
      ],
    });
  });

  it("rejects a malformed cursor as a caller error", async () => {
    await expect(
      listRunsPage({ userId: USER, flowType: "automation", cursor: "nope" })
    ).rejects.toThrow("Invalid pagination cursor");
  });
});

describe("compareRunsForPage — the feed's total order", () => {
  it("orders newest first, then flow kind, then id", () => {
    const at = new Date("2026-03-02T00:00:00.000Z");
    const rows = [
      { startedAt: at, flowType: "playbook" as const, id: "a" },
      { startedAt: at, flowType: "automation" as const, id: "b" },
      { startedAt: at, flowType: "automation" as const, id: "a" },
      {
        startedAt: new Date("2026-03-03T00:00:00.000Z"),
        flowType: "chat" as const,
        id: "z",
      },
    ];
    rows.sort(compareRunsForPage);
    expect(rows.map((r) => `${r.flowType}:${r.id}`)).toEqual([
      "chat:z",
      "automation:a",
      "automation:b",
      "playbook:a",
    ]);
  });
});
