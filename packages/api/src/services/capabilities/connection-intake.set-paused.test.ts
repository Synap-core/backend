/**
 * `setConnectionPaused`: the owner's pause / resume of a connected source
 * moves ONLY the run state's `paused` flag, for every kind the connection
 * brings. Another user's or a deleted row is `not_found` and writes nothing.
 *
 * SEAM: the real handlers built from the tool row; faked: the registry row
 * read, the row -> sync tool join and the store's one write door.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  row: null as null | {
    id: string;
    userId: string;
    capabilityId: string | null;
    deletedAt: Date | null;
  },
  patchKindState: vi.fn(),
  records: new Map<string, { state: object }>(),
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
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
    provider: "acme-music",
    tool: {
      id: "tool-1",
      createdBy: "u1",
      workspaceId: null,
      metadata: {
        sync: {
          enabled: true,
          kinds: {
            "record.track": {
              mapping: {
                version: 1,
                shape: "record",
                form: "declared",
                read: {
                  verb: "acme_list_tracks",
                  collection: "items",
                  pageBy: "offset",
                  pageMax: 50,
                  params: { limit: "{pageSize}", offset: "{offset}" },
                },
                record: {
                  kind: "track",
                  id: "id",
                  title: "name",
                  properties: {},
                },
              },
            },
          },
        },
      },
    },
  })),
}));

vi.mock("../event-sync/sync-state-store.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  readConnectionSync: vi.fn(async () => h.records),
  patchKindState: h.patchKindState,
}));

import { setConnectionPaused } from "./connection-intake.js";
import { syncKindsFor } from "../event-sync/declared-record-kinds.js";

beforeEach(() => {
  vi.clearAllMocks();
  h.row = {
    id: "conn-1",
    userId: "u1",
    capabilityId: "cap-1",
    deletedAt: null,
  };
  h.patchKindState.mockResolvedValue(true);
  h.records = new Map();
});

describe("setConnectionPaused", () => {
  const KEYED = {
    toolId: "tool-1",
    kind: "record.track",
    connectionId: "conn-1",
  };

  it("the owner pauses: only the paused flag is written, for the kind", async () => {
    await expect(
      setConnectionPaused({
        userId: "u1",
        connectionId: "conn-1",
        paused: true,
      })
    ).resolves.toEqual({ ok: true, paused: true });
    expect(h.patchKindState).toHaveBeenCalledTimes(1);
    expect(h.patchKindState).toHaveBeenCalledWith(KEYED, { paused: true });
  });

  it("the owner resumes: the flag is cleared and nothing else is written", async () => {
    await setConnectionPaused({
      userId: "u1",
      connectionId: "conn-1",
      paused: false,
    });
    expect(h.patchKindState).toHaveBeenCalledWith(KEYED, { paused: false });
  });

  it("a kind a package update removed keeps no stale pause: resume clears every stored kind", async () => {
    h.records = new Map([["record.gone", { state: { paused: true } }]]);
    await setConnectionPaused({
      userId: "u1",
      connectionId: "conn-1",
      paused: false,
    });
    expect(h.patchKindState).toHaveBeenCalledWith(
      { ...KEYED, kind: "record.gone" },
      { paused: false }
    );
    expect(h.patchKindState).toHaveBeenCalledWith(KEYED, { paused: false });
  });

  it("another person's connection is not_found and writes nothing", async () => {
    await expect(
      setConnectionPaused({
        userId: "u2",
        connectionId: "conn-1",
        paused: true,
      })
    ).resolves.toMatchObject({ ok: false, reason: "not_found" });
    expect(h.patchKindState).not.toHaveBeenCalled();
  });

  it("a deleted or missing connection is not_found", async () => {
    h.row = { ...h.row!, deletedAt: new Date() };
    await expect(
      setConnectionPaused({
        userId: "u1",
        connectionId: "conn-1",
        paused: true,
      })
    ).resolves.toMatchObject({ ok: false, reason: "not_found" });
    h.row = null;
    await expect(
      setConnectionPaused({
        userId: "u1",
        connectionId: "conn-1",
        paused: true,
      })
    ).resolves.toMatchObject({ ok: false, reason: "not_found" });
    expect(h.patchKindState).not.toHaveBeenCalled();
  });
});

describe("a kind declared by offset", () => {
  it("says its first import continues in later runs", () => {
    const [handler] = syncKindsFor("acme-music", {
      sync: {
        enabled: true,
        kinds: {
          "record.track": {
            mapping: {
              version: 1,
              shape: "record",
              form: "declared",
              read: {
                verb: "v",
                collection: "items",
                pageBy: "offset",
                pageMax: 50,
                params: {},
              },
              record: {
                kind: "track",
                id: "id",
                title: "name",
                properties: {},
              },
            },
          },
        },
      },
    });
    expect(handler?.continuesAfterFirstImport).toBe(true);
  });
});
