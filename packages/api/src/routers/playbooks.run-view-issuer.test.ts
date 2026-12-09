/**
 * `playbooks.run` from a FRAMED VIEW (frame contract 22: a command bar drawn
 * by a renderer cell runs a playbook through `run_playbook`). The host stamps
 * the view's identity (`viewContext`); the door resolves its trust from the
 * pod's own rows (`resolveViewTrust`) and hands it to the ONE gate as the
 * issuer, where an untrusted issuer always proposes (rung 4b, tested with
 * `checkPermissionOrPropose` itself in `view-trust.*` and the permission
 * tests).
 *
 * Rows, each ruling out a wrong outcome:
 *  - a view's run: the trust is resolved for THAT view, in the run's resolved
 *    space, for the caller, and reaches the gate as the issuer (rules out "the
 *    view's run is governed as the person's own");
 *  - the gate proposes: the door answers `proposed` with the proposal and
 *    starts nothing (rules out "a cell's run starts anyway");
 *  - no viewContext: no issuer, the run is governed as before (rules out "the
 *    person's own run is now proposed");
 *  - a trusted view's run that the gate allows starts (control).
 *
 * DB is mocked, as in `playbooks.run-pod-wide.test.ts`.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { TRPCError } from "@trpc/server";

const WS_A = "00000000-0000-4000-8000-00000000000a";
const WS_B = "00000000-0000-4000-8000-00000000000b";
const PB_ID = "00000000-0000-4000-8000-000000000091";

const {
  mockDb,
  mockGetDb,
  mockScopedFindFirst,
  mockAssertWorkspaceWrite,
  mockCheckPermission,
  mockRunPlaybook,
  mockFindUnenabled,
  mockEntitiesFindFirst,
  mockWorkspacesFindFirst,
} = vi.hoisted(() => {
  const entitiesFindFirst = vi.fn();
  const workspacesFindFirst = vi.fn();
  return {
    mockScopedFindFirst: vi.fn(),
    mockAssertWorkspaceWrite: vi.fn(async () => undefined),
    mockCheckPermission: vi.fn(async () => ({ allowed: true })),
    mockRunPlaybook: vi.fn(async () => ({
      run: { id: "run-1" },
      session: { id: "sess-1" },
    })),
    mockFindUnenabled: vi.fn(async () => []),
    mockEntitiesFindFirst: entitiesFindFirst,
    mockWorkspacesFindFirst: workspacesFindFirst,
    mockGetDb: vi.fn(),
    mockDb: {
      // `space_access`: the playbook is shared with no space.
      select: () => {
        const q: { from: () => unknown; where: () => Promise<never[]> } = {
          from: () => q,
          where: async () => [],
        };
        return q;
      },
      query: {
        workspaceMembers: {
          findFirst: vi.fn().mockResolvedValue({ role: "editor" }),
        },
        workspaces: { findFirst: workspacesFindFirst },
        entities: { findFirst: entitiesFindFirst },
      },
    },
  };
});

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@synap/database")>();
  return { ...actual, db: mockDb, getDb: mockGetDb };
});

vi.mock("../access/index.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../access/index.js")>();
  return {
    ...actual,
    scopedDb: vi.fn(() => ({
      findFirst: mockScopedFindFirst,
      predicate: vi.fn(() => undefined),
    })),
  };
});

vi.mock("../utils/split-brain-service.js", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../utils/split-brain-service.js")>();
  return { ...actual, isPodReadOnly: async () => false };
});

vi.mock("../utils/workspace-write-access.js", () => ({
  assertWorkspaceWrite: mockAssertWorkspaceWrite,
}));

vi.mock("../utils/permission-check.js", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../utils/permission-check.js")>();
  return { ...actual, checkPermissionOrPropose: mockCheckPermission };
});

vi.mock("../services/playbooks/run-playbook.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  runPlaybook: mockRunPlaybook,
}));

// The subject floor is SQL the mocked `findFirst` cannot apply: the test
// reads WHICH floor the door asked for, and answers as that floor would.
const mockReadFloor = vi.hoisted(() => vi.fn((userId: string) => ({ userId })));
vi.mock("../access/entity-read-floor.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  entityReadVisibleWhere: mockReadFloor,
}));
const mockResolveTrackFiling = vi.hoisted(() =>
  vi.fn(async () => ({ projectId: "00000000-0000-4000-8000-0000000000f1" }))
);
vi.mock("../services/tracks/tracks-service.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  resolveTrackFiling: mockResolveTrackFiling,
}));

vi.mock("../services/playbooks/playbook-skill-preflight.js", () => ({
  findUnenabledPlaybookSkills: mockFindUnenabled,
}));

const mockResolveViewTrust = vi.hoisted(() =>
  vi.fn(async () => ({ kind: "view", trusted: false }))
);
vi.mock("../services/view-trust-service.js", () => ({
  resolveViewTrust: mockResolveViewTrust,
}));

import { playbooksRouter } from "./playbooks.js";

function ctxWith(workspaceId: string | null) {
  return {
    authenticated: true,
    userId: "user-1",
    workspaceId,
  } as never;
}

const PLAYBOOK_IN_A = {
  id: PB_ID,
  name: "Weekly review",
  workspaceId: WS_A,
  goalTemplate: "do the thing",
  params: null,
  status: "active",
};

describe("playbooks.run — a framed view's run is governed as that view", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetDb.mockResolvedValue(mockDb);
    mockScopedFindFirst.mockResolvedValue(PLAYBOOK_IN_A);
    mockAssertWorkspaceWrite.mockResolvedValue(undefined);
    mockCheckPermission.mockResolvedValue({ allowed: true } as never);
    mockFindUnenabled.mockResolvedValue([] as never);
    mockRunPlaybook.mockResolvedValue({
      run: { id: "run-1" },
      session: { id: "sess-1" },
    } as never);
    mockWorkspacesFindFirst.mockResolvedValue({ archivedAt: null });
    mockDb.query.workspaceMembers.findFirst.mockResolvedValue({
      role: "editor",
    });
    mockResolveViewTrust.mockResolvedValue({ kind: "view", trusted: false });
  });

  const VIEW = { typeKey: "cell:synap-renderers:command-bar" };

  it("resolves the view's trust for the caller in the run's space, and hands it to the gate", async () => {
    const caller = playbooksRouter.createCaller(ctxWith(WS_B));
    await caller.run({ playbookId: PB_ID, viewContext: VIEW });
    expect(mockResolveViewTrust).toHaveBeenCalledWith(VIEW, "user-1", WS_A);
    expect(mockCheckPermission).toHaveBeenCalledWith(
      expect.objectContaining({
        subjectType: "playbook",
        action: "run",
        issuer: { kind: "view", trusted: false },
      })
    );
  });

  it("the gate proposes: the door says so and starts nothing", async () => {
    mockCheckPermission.mockResolvedValue({
      proposalId: "prop-1",
      proposalType: "playbook/run",
    } as never);
    const caller = playbooksRouter.createCaller(ctxWith(null));
    const result = await caller.run({
      playbookId: PB_ID,
      params: { topic: "launch" },
      viewContext: VIEW,
    });
    expect(result).toMatchObject({ status: "proposed", proposalId: "prop-1" });
    expect(mockRunPlaybook).not.toHaveBeenCalled();
  });

  it("no viewContext: no issuer, governed as before", async () => {
    const caller = playbooksRouter.createCaller(ctxWith(null));
    await caller.run({ playbookId: PB_ID });
    expect(mockResolveViewTrust).not.toHaveBeenCalled();
    const gate = (mockCheckPermission.mock.calls[0] as unknown[])[0] as Record<
      string,
      unknown
    >;
    expect(gate).not.toHaveProperty("issuer");
  });

  it("control: a trusted view's run that the gate allows starts", async () => {
    mockResolveViewTrust.mockResolvedValue({ kind: "view", trusted: true });
    const caller = playbooksRouter.createCaller(ctxWith(null));
    const result = await caller.run({ playbookId: PB_ID, viewContext: VIEW });
    expect(result.status).toBe("running");
    expect(mockRunPlaybook).toHaveBeenCalled();
  });
});
