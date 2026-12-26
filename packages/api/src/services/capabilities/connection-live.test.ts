/**
 * `readConnectionLive`: the live read of a source. SEAM: the real handlers and
 * mapping reader built from the tool row; faked: the registry row, the row ->
 * sync tool join, the run state and the page read (`fetchListPage`, the one
 * place that calls the provider's verb).
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  row: null as null | {
    id: string;
    userId: string;
    capabilityId: string | null;
    deletedAt: Date | null;
  },
  keep: false,
  paused: false,
  fetchListPage: vi.fn(),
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

const readDecl = {
  verb: "acme_list_playlists",
  collection: "items",
  pageBy: "offset",
  pageMax: 50,
  params: { limit: "{pageSize}", offset: "{offset}" },
};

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
            "record.playlist": {
              mapping: {
                version: 1,
                shape: "record",
                form: "declared",
                ...(h.keep ? {} : { mode: "live" }),
                read: {
                  ...readDecl,
                  items: {
                    read: {
                      verb: "acme_list_playlist_tracks",
                      collection: "items",
                      pageMax: 50,
                      params: { id: "{id}", limit: "{pageSize}" },
                    },
                    record: {
                      id: "track.id",
                      title: "track.name",
                      properties: { artist: "track.artist" },
                    },
                  },
                },
                record: {
                  kind: "playlist",
                  id: "id",
                  title: "name",
                  url: "link",
                  image: "pic",
                  properties: { owner: "owner", tracks: "count" },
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
  readConnectionSync: vi.fn(
    async () =>
      new Map(
        h.paused ? [["record.playlist", { state: { paused: true } }]] : []
      )
  ),
}));

vi.mock("../event-sync/declared-sync-kind.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  fetchListPage: h.fetchListPage,
}));

import {
  clearLiveRecordsCache,
  readConnectionLive,
  liveKindsOfImport,
} from "./connection-live.js";
import { SyncReadError } from "../event-sync/sync-kind-registry.js";

const ASK = {
  userId: "u1",
  connectionId: "conn-1",
  kind: "record.playlist",
};

beforeEach(() => {
  vi.clearAllMocks();
  clearLiveRecordsCache();
  h.keep = false;
  h.paused = false;
  h.row = {
    id: "conn-1",
    userId: "u1",
    capabilityId: "cap-1",
    deletedAt: null,
  };
});

describe("readConnectionLive", () => {
  it("shapes a page to the few fields; the raw payload never leaves", async () => {
    h.fetchListPage.mockResolvedValue({
      items: [
        {
          id: "p1",
          name: "Morning",
          link: "https://open.example.com/p1",
          pic: "http://insecure.example.com/p1.jpg",
          owner: "me",
          count: 12,
          secretPayload: "must-not-leak",
        },
        { name: "no id: dropped" },
      ],
      nextPageToken: "50",
    });
    const out = await readConnectionLive(ASK);
    expect(out).toEqual({
      ok: true,
      items: [
        {
          id: "p1",
          title: "Morning",
          url: "https://open.example.com/p1",
          image: null, // not https
          fields: { owner: "me", tracks: 12 },
        },
      ],
      nextCursor: "50",
    });
    expect(JSON.stringify(out)).not.toContain("must-not-leak");
  });

  it("a record's items read the items verb with the parent id, one level", async () => {
    h.fetchListPage.mockResolvedValue({
      items: [{ track: { id: "t1", name: "Song", artist: "Band" } }],
      nextPageToken: null,
    });
    const out = await readConnectionLive({ ...ASK, parentId: "p1" });
    expect(out).toMatchObject({
      ok: true,
      items: [{ id: "t1", title: "Song", fields: { artist: "Band" } }],
    });
    const [, , mapping, parentId] = h.fetchListPage.mock.calls[0]!;
    expect(mapping.read.verb).toBe("acme_list_playlist_tracks");
    expect(parentId).toBe("p1");
  });

  it("a parent id that is not an id is refused before any read", async () => {
    const out = await readConnectionLive({ ...ASK, parentId: "../x" });
    expect(out).toMatchObject({ ok: false, reason: "invalid" });
    expect(h.fetchListPage).not.toHaveBeenCalled();
  });

  it("a failed read is a classified failure, never an empty list, and is not cached", async () => {
    h.fetchListPage.mockRejectedValue(
      new SyncReadError("429 quote: Secret Title", "acme_list_playlists", {
        errorClass: "rate_limited",
        retryAt: "2026-12-26T12:00:00.000Z",
      })
    );
    const out = await readConnectionLive(ASK);
    expect(out).toMatchObject({
      ok: false,
      reason: "failed",
      failure: { errorClass: "rate_limited", retryAt: expect.any(String) },
    });
    // The raw message (it may quote the service) is not in the answer.
    expect(JSON.stringify(out)).not.toContain("Secret Title");
    await readConnectionLive(ASK);
    expect(h.fetchListPage).toHaveBeenCalledTimes(2); // not retried here, not cached
  });

  it("a page is cached for the same person, kind, parent and cursor", async () => {
    h.fetchListPage.mockResolvedValue({ items: [], nextPageToken: null });
    await readConnectionLive(ASK);
    await readConnectionLive(ASK);
    expect(h.fetchListPage).toHaveBeenCalledTimes(1);
    await readConnectionLive({ ...ASK, cursor: "50" });
    expect(h.fetchListPage).toHaveBeenCalledTimes(2);
  });

  it("a paused source is refused with its own reason, before any read", async () => {
    h.paused = true;
    await expect(readConnectionLive(ASK)).resolves.toMatchObject({
      ok: false,
      reason: "paused",
    });
    expect(h.fetchListPage).not.toHaveBeenCalled();
  });

  it("a kind kept in the pod is not read live", async () => {
    h.keep = true;
    await expect(readConnectionLive(ASK)).resolves.toMatchObject({
      ok: false,
      reason: "not_live",
    });
    expect(h.fetchListPage).not.toHaveBeenCalled();
  });

  it("another user's connection is not found", async () => {
    h.row!.userId = "someone-else";
    await expect(readConnectionLive(ASK)).resolves.toMatchObject({
      ok: false,
      reason: "not_found",
    });
  });

  it("an offset cursor that is not a number is refused", async () => {
    await expect(
      readConnectionLive({ ...ASK, cursor: "abc" })
    ).resolves.toMatchObject({ ok: false, reason: "invalid" });
    expect(h.fetchListPage).not.toHaveBeenCalled();
  });
});

describe("liveKindsOfImport", () => {
  const data = (
    kinds: string[],
    connectionId = "3f2a1c4e-8b7d-4e6f-9a10-2b3c4d5e6f70"
  ) => ({ connectionSync: { connectionId, kinds } });

  it("names the live kinds of a pending import", async () => {
    await expect(liveKindsOfImport(data(["record.playlist"]))).resolves.toEqual(
      ["record.playlist"]
    );
  });

  it("a kind kept in the pod, or a proposal that is no connection import, has none", async () => {
    h.keep = true;
    await expect(liveKindsOfImport(data(["record.playlist"]))).resolves.toEqual(
      []
    );
    await expect(liveKindsOfImport({})).resolves.toEqual([]);
    await expect(liveKindsOfImport(null)).resolves.toEqual([]);
  });

  it("an id that names no stored connection has none, and is not looked up", async () => {
    await expect(
      liveKindsOfImport(data(["record.playlist"], "conn-1"))
    ).resolves.toEqual([]);
  });
});
