import { describe, it, expect, beforeEach, vi } from "vitest";

const {
  findFirstMock,
  channelFindFirstMock,
  insertValuesMock,
  returningMock,
  recordSessionSpawnMock,
} = vi.hoisted(() => {
  const returningMock = vi.fn(async () => [{ id: "new-session-id" }]);
  const insertValuesMock = vi.fn((_values: Record<string, unknown>) => ({
    returning: returningMock,
  }));
  return {
    findFirstMock: vi.fn(),
    channelFindFirstMock: vi.fn(async () => undefined),
    insertValuesMock,
    returningMock,
    recordSessionSpawnMock: vi.fn(async () => ({
      linked: true as const,
      suspendedIntentRecorded: false,
    })),
  };
});

vi.mock("../client-pg.js", () => ({
  db: {
    // `channels` is here because `openRunSession` now resolves a project
    // placement, and the ladder's rung 3 reads the bound channel's projectId.
    // Defaults to no row ⇒ the resolver ABSTAINS and the session is written
    // with `projectId: null` — which is the behaviour these tests assert, and
    // the safety property the ladder is built around (project placement
    // abstains where workspace placement would default).
    query: {
      focusSessions: { findFirst: findFirstMock },
      channels: { findFirst: channelFindFirstMock },
      relations: { findMany: vi.fn(async () => []) },
    },
    insert: () => ({ values: insertValuesMock }),
  },
}));
vi.mock("../schema/focus-sessions.js", () => ({ focusSessions: {} }));
vi.mock("../schema/links.js", () => ({ links: {} }));
vi.mock("../schema/channels.js", () => ({ channels: {} }));
vi.mock("../schema/relations.js", () => ({ relations: {} }));
// `openRunSession` now imports the `spawned_from` producer (session-spawn.js),
// which pulls in `inArray` + `sql`. A vi.mock factory is a TOTAL replacement, so
// a named export it omits is an import-time failure for the whole file — the
// exact trap that has silently killed mocking tests here before.
// The spawn producer is stubbed so the call SITE's contract can be tested:
// `openRunSession` runs inside the jobs layer, where a throw from a best-effort
// lineage write would fail the whole run over an already-committed session.
vi.mock("./session-spawn.js", () => ({
  recordSessionSpawn: recordSessionSpawnMock,
}));
// The space ladder echoes the caller's space: placement is not what this file
// tests (`create-session.space-ladder.pglite.test.ts` drives the real ladder
// through this door on PGlite).
vi.mock("./resolve-session-workspace.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  resolveSessionWorkspacePlacement: vi.fn(
    async (_db: unknown, ctx: { explicitWorkspaceId?: string | null }) => ({
      workspaceId: ctx.explicitWorkspaceId ?? null,
      rung: ctx.explicitWorkspaceId ? "explicit" : null,
    })
  ),
}));
// PARTIAL mock, deliberately. A total `() => ({...})` replacement is the
// documented trap in this repo: the moment the module under test reaches a NEW
// drizzle export, every test in the file dies with "No <x> export is defined on
// the mock" — which is what happened when `openRunSession` began resolving a
// project placement and pulled in `relations`. `importOriginal` keeps every
// real export and overrides only the query builders this file asserts on.
vi.mock("drizzle-orm", async (importOriginal) => ({
  ...(await importOriginal<typeof import("drizzle-orm")>()),
  and: vi.fn(),
  desc: vi.fn(),
  eq: vi.fn(),
  inArray: vi.fn(),
  sql: Object.assign(vi.fn(), { raw: vi.fn() }),
}));

import { openRunSession } from "./open-run-session.js";

beforeEach(() => {
  findFirstMock.mockReset();
  insertValuesMock.mockClear();
  returningMock.mockReset();
  returningMock.mockResolvedValue([{ id: "new-session-id" }]);
  recordSessionSpawnMock.mockReset();
  recordSessionSpawnMock.mockResolvedValue({
    linked: true,
    suspendedIntentRecorded: false,
  });
});

describe("openRunSession", () => {
  it("reuses the channel's active RUN session (has metadata.source)", async () => {
    findFirstMock.mockResolvedValue({
      id: "existing-run-session",
      metadata: { source: "automation" },
    });

    const result = await openRunSession({
      userId: "u1",
      goal: "Daily digest for #general",
      channelId: "chan-1",
      source: "automation",
    });

    expect(result).toEqual({ sessionId: "existing-run-session", reused: true });
    expect(insertValuesMock).not.toHaveBeenCalled();
  });

  it("does NOT hijack a human session (no metadata.source) — opens its own", async () => {
    // A human's interactive session is active on the channel.
    findFirstMock.mockResolvedValue({ id: "human-session", metadata: {} });

    const result = await openRunSession({
      userId: "u1",
      goal: "run",
      channelId: "chan-1",
      source: "automation",
    });

    // Never reuses the human session; inserts its own instead.
    expect(result.reused).toBe(false);
    expect(result.sessionId).toBe("new-session-id");
    expect(insertValuesMock).toHaveBeenCalledTimes(1);
  });

  it("creates a fresh session (with automation data) when the channel has none", async () => {
    findFirstMock.mockResolvedValue(undefined);

    const result = await openRunSession({
      userId: "u1",
      goal: "Daily digest for #general",
      channelId: "chan-1",
      workspaceId: "ws-1",
      agentUserId: "agent-1",
      source: "automation",
      automationId: "auto-1",
      automationRunId: "run-1",
    });

    expect(result).toEqual({ sessionId: "new-session-id", reused: false });
    const inserted = insertValuesMock.mock.calls[0][0];
    expect(inserted.status).toBe("active");
    expect(inserted.channelId).toBe("chan-1");
    expect(inserted.agentIds).toEqual(["agent-1"]);
    expect(inserted.metadata).toMatchObject({
      source: "automation",
      automationId: "auto-1",
      automationRunId: "run-1",
    });
    expect(inserted.templateId).toBe("auto-1");
  });

  it("skips the channel lookup for a channel-less run (always fresh)", async () => {
    const result = await openRunSession({
      userId: "u1",
      goal: "Sweep",
      source: "automation",
    });

    expect(findFirstMock).not.toHaveBeenCalled();
    expect(result).toEqual({ sessionId: "new-session-id", reused: false });
    const inserted = insertValuesMock.mock.calls[0][0];
    expect(inserted.channelId).toBeNull();
    // No title given ⇒ the row writer names it from the goal (`derived`).
    expect(inserted.metadata).toEqual({
      source: "automation",
      titleSource: "derived",
    });
  });

  it("recovers from a concurrent unique-index race by reusing the winner's run session", async () => {
    // 1st reuse-check: no session yet. After our insert loses the race (23505),
    // 2nd reuse-check finds the winner's run session.
    findFirstMock.mockResolvedValueOnce(undefined).mockResolvedValueOnce({
      id: "winner-session",
      metadata: { source: "automation" },
    });
    // First insert throws a unique-violation; there is no second insert.
    returningMock.mockRejectedValueOnce(
      Object.assign(new Error("duplicate key"), { code: "23505" })
    );

    const result = await openRunSession({
      userId: "u1",
      goal: "race",
      channelId: "chan-1",
      source: "automation",
    });

    expect(result).toEqual({ sessionId: "winner-session", reused: true });
  });
});

describe("openRunSession detour lineage", () => {
  it("keeps the session when the spawn edge throws — best effort, not best case", async () => {
    findFirstMock.mockResolvedValue(undefined);
    recordSessionSpawnMock.mockRejectedValue(
      new Error('22P02 invalid input syntax for type uuid: "not-a-uuid"')
    );
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

    const result = await openRunSession({
      userId: "u1",
      goal: "run",
      source: "automation",
      parentSessionId: "not-a-uuid",
    });

    // The session row is already committed at this point. A rejected lineage
    // write must cost the EDGE, never the run.
    expect(result).toEqual({ sessionId: "new-session-id", reused: false });
    expect(recordSessionSpawnMock).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });
});

describe("openRunSession title", () => {
  it("writes the caller's derived name beside an unchanged goal, marked `derived`", async () => {
    await openRunSession({
      userId: "u1",
      goal: "Enrich Acme Corp",
      title: "Enrich Acme Corp",
      source: "enrichment",
    });
    const inserted = insertValuesMock.mock.calls[0][0];
    expect(inserted.title).toBe("Enrich Acme Corp");
    expect(inserted.goal).toBe("Enrich Acme Corp");
    expect(inserted.metadata).toEqual({
      source: "enrichment",
      titleSource: "derived",
    });
  });

  it("honours an explicit source", async () => {
    await openRunSession({
      userId: "u1",
      goal: "g",
      title: "Named by the agent",
      titleSource: "agent",
      source: "agent-write",
    });
    const inserted = insertValuesMock.mock.calls[0][0];
    expect(inserted.metadata).toMatchObject({ titleSource: "agent" });
  });

  it("no title ⇒ named from the goal, marked `derived` (the titler may still improve it)", async () => {
    // No session is stored nameless: THE row writer (`insert-focus-session.ts`)
    // derives the name, the same rule every birth door follows.
    await openRunSession({ userId: "u1", goal: "Sweep", source: "automation" });
    const inserted = insertValuesMock.mock.calls[0][0];
    expect(inserted.title).toBe("Sweep");
    expect(inserted.metadata).toMatchObject({ titleSource: "derived" });
  });

  it("a REUSED channel session keeps its own name — nothing is inserted", async () => {
    findFirstMock.mockResolvedValue({
      id: "existing-run-session",
      metadata: { source: "automation" },
    });
    const result = await openRunSession({
      userId: "u1",
      goal: "g",
      title: "Would overwrite",
      channelId: "chan-1",
      source: "automation",
    });
    expect(result.reused).toBe(true);
    expect(insertValuesMock).not.toHaveBeenCalled();
  });
});

describe("openRunSession — a goal's worker files its run in the goal (R3)", () => {
  it("writes the goal with its project", async () => {
    findFirstMock.mockResolvedValue(undefined);
    await openRunSession({
      userId: "u1",
      goal: "Daily check",
      source: "automation",
      projectId: "proj-1",
      trackId: "goal-1",
    });
    expect(insertValuesMock.mock.calls[0]![0]).toMatchObject({
      projectId: "proj-1",
      trackId: "goal-1",
    });
  });

  it("never writes a goal without its project", async () => {
    findFirstMock.mockResolvedValue(undefined);
    await openRunSession({
      userId: "u1",
      goal: "Daily check",
      source: "automation",
      trackId: "goal-1",
    });
    expect(insertValuesMock.mock.calls[0]![0]).toMatchObject({
      projectId: null,
      trackId: null,
    });
  });
});

describe("openRunSession — a run that follows a playbook its door names", () => {
  const stages = [
    { key: "collect", name: "Collect", category: "started" },
    { key: "structure", name: "Structure", category: "started" },
  ];

  it("snapshots the playbook's stages, its first stage and its criteria at birth", async () => {
    findFirstMock.mockResolvedValue(undefined);
    await openRunSession({
      userId: "u1",
      goal: "Import 3 markdown items",
      source: "intake:import",
      playbook: { id: "pb-import", name: "Import", stages },
      criteria: [
        { key: "items-accounted", statement: "s", check: { kind: "evidence" } },
      ],
    });
    const inserted = insertValuesMock.mock.calls[0]![0];
    expect(inserted).toMatchObject({
      playbookId: "pb-import",
      stages,
      currentStage: "collect",
      // Not a playbook RUN: the door's own origin and no template pointer.
      origin: "agent",
      templateId: null,
    });
    expect(inserted.criteria).toEqual([
      expect.objectContaining({ key: "items-accounted" }),
    ]);
  });

  it("no playbook named ⇒ no process: no stages, no stage", async () => {
    findFirstMock.mockResolvedValue(undefined);
    await openRunSession({ userId: "u1", goal: "g", source: "intake:capture" });
    expect(insertValuesMock.mock.calls[0]![0]).toMatchObject({
      playbookId: null,
      stages: [],
      currentStage: null,
    });
  });
});
