/**
 * `views.getAvailableColumns` judges a view by its TYPE's category, not the
 * stored `views.category`: rows written before the one derivation hold
 * 'structured' for a pipeline, which has no entity-query columns.
 */
import { describe, expect, it, vi } from "vitest";

const VIEW_ID = "00000000-0000-4000-8000-0000000000d2";
const USER = "user-1";

const h = vi.hoisted(() => ({ viewRow: {} as Record<string, unknown> }));

vi.mock("@synap-core/core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@synap-core/core")>()),
  createLogger: () => ({
    warn: vi.fn(),
    info: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  }),
}));
vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@synap/database")>();
  const fakeDb = {
    query: { views: { findFirst: vi.fn(async () => h.viewRow) } },
  };
  return { ...actual, db: fakeDb, getDb: vi.fn(async () => fakeDb) };
});
vi.mock("@synap/storage", () => ({
  storage: { buildPath: vi.fn(), upload: vi.fn() },
}));
vi.mock("@synap/events", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  emitSideEffects: vi.fn(),
  // Durable events: a door owes its fact in its write; not under test here.
  oweEvent: async () => ({
    id: "owed-1",
    at: new Date(),
    type: "x",
    duplicate: false,
  }),
  dispatchOwed: async () => 1,
}));
vi.mock("../utils/split-brain-service.js", () => ({
  isPodReadOnly: vi.fn(async () => false),
  getSyncGenerationState: vi.fn(async () => ({
    role: "primary",
    splitBrainDetected: false,
    generation: 0,
  })),
  invalidateSyncGenerationCache: vi.fn(),
}));
vi.mock("../utils/audit-log.js", () => ({
  auditLog: vi.fn().mockResolvedValue({ id: "evt-1" }),
}));

import { viewsRouter } from "./views.js";

const caller = () =>
  viewsRouter.createCaller({ authenticated: true, userId: USER } as never);

describe("views.getAvailableColumns reads the type's category", () => {
  it("a pipeline stored as 'structured' (old row) has no columns", async () => {
    h.viewRow = {
      id: VIEW_ID,
      workspaceId: null,
      userId: USER,
      type: "pipeline",
      category: "structured",
      scopeProfileIds: ["p1"],
    };
    await expect(
      caller().getAvailableColumns({ id: VIEW_ID })
    ).resolves.toEqual({ columns: [] });
  });
});
