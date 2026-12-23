/**
 * "Bring in again from a date" (`rereadConnectionKind`, behind
 * `connectors.rereadKind`; Sources wave 9783abbc S-B).
 *
 * Pinned:
 *  - only the connection's OWNER moves it (checked in code: the db stub
 *    returns the row asked for, owned by whoever the fixture says); another
 *    user's or a deleted row is `not_found`, and nothing is moved or queued;
 *  - the date is bounded by the kind's own window and never in the future;
 *  - a kind whose import waits for review, or that is turned off, is refused;
 *  - the position moves through the store's ONE door (`rereadKindFrom`, whose
 *    SQL has its pglite suite: rules kept), THEN a sync is queued; a run in
 *    progress moves nothing and queues nothing.
 *
 * SEAM: the REAL Google kind handlers and kind config; faked: the registry row
 * read, the row → sync tool join, the store, the queue.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  row: null as null | {
    id: string;
    userId: string;
    capabilityId: string | null;
    deletedAt: Date | null;
  },
  metadata: {} as Record<string, unknown>,
  records: new Map<string, { state: object; intake?: unknown }>(),
  reread: vi.fn(),
  enqueue: vi.fn(),
  proposalStatus: vi.fn(),
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    // Reads only: any write through `db` would throw here.
    db: {
      select: () => ({
        from: () => ({
          where: () => ({ limit: async () => (h.row ? [h.row] : []) }),
        }),
      }),
    },
  };
});

vi.mock("./capability-nango-sync.js", () => ({
  resolveRowSyncProvider: vi.fn(async () => ({
    provider: "google",
    tool: {
      id: "tool-1",
      createdBy: "u1",
      workspaceId: "ws-1",
      metadata: h.metadata,
    },
  })),
}));

vi.mock("../event-sync/sync-state-store.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  readConnectionSync: vi.fn(async () => h.records),
  rereadKindFrom: h.reread,
  proposalStatus: h.proposalStatus,
}));

vi.mock("../event-sync/connection-sync.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  enqueueConnectionSync: h.enqueue,
}));

import { rereadConnectionKind } from "./connection-intake.js";

const NOW = Date.parse("2026-12-19T12:00:00.000Z");
const DAY = 86_400_000;
const ask = (over: Partial<Parameters<typeof rereadConnectionKind>[0]> = {}) =>
  rereadConnectionKind({
    userId: "u1",
    connectionId: "conn-1",
    kind: "email.thread",
    since: new Date(NOW - 2 * DAY),
    now: NOW,
    ...over,
  });

beforeEach(() => {
  vi.clearAllMocks();
  h.row = {
    id: "conn-1",
    userId: "u1",
    capabilityId: "cap-1",
    deletedAt: null,
  };
  h.metadata = {
    sync: {
      enabled: true,
      kinds: { "email.thread": { enabled: true, windowDays: 30 } },
    },
  };
  h.records = new Map([
    ["email.thread", { state: { phase: "synced", cursor: "2026-12-18" } }],
  ]);
  h.reread.mockImplementation(async () => ({ ok: true, state: {} }));
  h.enqueue.mockResolvedValue({ queued: true, jobId: "job-1" });
  h.proposalStatus.mockResolvedValue(null);
});

describe("ownership", () => {
  it("another user's connection is not found: nothing moves, nothing is queued", async () => {
    h.row = { ...h.row!, userId: "someone-else" };
    await expect(ask()).resolves.toMatchObject({
      ok: false,
      reason: "not_found",
    });
    expect(h.reread).not.toHaveBeenCalled();
    expect(h.enqueue).not.toHaveBeenCalled();
  });

  it("a deleted connection is not found", async () => {
    h.row = { ...h.row!, deletedAt: new Date() };
    await expect(ask()).resolves.toMatchObject({ reason: "not_found" });
    expect(h.reread).not.toHaveBeenCalled();
  });
});

describe("the date", () => {
  it("moves the owner's kind back to the date through the store's door, then queues a sync", async () => {
    const since = new Date(NOW - 2 * DAY);
    await expect(ask({ since })).resolves.toEqual({
      ok: true,
      kind: "email.thread",
      since: since.toISOString(),
      queued: true,
    });
    expect(h.reread).toHaveBeenCalledWith(
      { toolId: "tool-1", kind: "email.thread", connectionId: "conn-1" },
      since.toISOString()
    );
    expect(h.enqueue).toHaveBeenCalledWith({
      provider: "google",
      connectionId: "conn-1",
      workspaceId: null,
      reason: "manual",
    });
    // Moved first, queued after: the run reads the new position.
    expect(h.reread.mock.invocationCallOrder[0]).toBeLessThan(
      h.enqueue.mock.invocationCallOrder[0]!
    );
  });

  it("refuses a date older than the kind's window, or in the future", async () => {
    for (const since of [
      new Date(NOW - 32 * DAY),
      new Date(NOW + DAY),
      new Date(Number.NaN),
    ]) {
      await expect(ask({ since })).resolves.toMatchObject({
        ok: false,
        reason: "invalid_since",
      });
    }
    // The window's first day is still in reach.
    await expect(
      ask({ since: new Date(NOW - 30 * DAY) })
    ).resolves.toMatchObject({ ok: true });
    expect(h.reread).toHaveBeenCalledTimes(1);
  });
});

describe("refusals", () => {
  it("a kind the connection does not bring", async () => {
    await expect(ask({ kind: "invoice" })).resolves.toMatchObject({
      reason: "unknown_kind",
    });
  });

  it("a kind turned off", async () => {
    h.metadata = {
      sync: { enabled: true, kinds: { "email.thread": { enabled: false } } },
    };
    await expect(ask()).resolves.toMatchObject({ reason: "turned_off" });
    expect(h.reread).not.toHaveBeenCalled();
  });

  it("a kind whose import waits for review", async () => {
    h.records = new Map([
      [
        "email.thread",
        { state: { phase: "review_ready", proposalId: "p-1", cursor: "x" } },
      ],
    ]);
    h.proposalStatus.mockResolvedValue("pending");
    await expect(ask()).resolves.toMatchObject({ reason: "awaiting_review" });
    expect(h.reread).not.toHaveBeenCalled();
  });

  it("a run in progress: nothing is queued", async () => {
    h.reread.mockResolvedValue({ ok: false, reason: "busy" });
    await expect(ask()).resolves.toMatchObject({ reason: "busy" });
    expect(h.enqueue).not.toHaveBeenCalled();
  });

  it("a kind that never completed a run", async () => {
    h.reread.mockResolvedValue({ ok: false, reason: "never_ran" });
    await expect(ask()).resolves.toMatchObject({ reason: "never_ran" });
    expect(h.enqueue).not.toHaveBeenCalled();
  });
});
