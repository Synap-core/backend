/**
 * /api/sync/receive-file and /receive-file-version confine a peer
 * (finding 1da8d312, review 6f1cd65c S3).
 *
 * Before the fix a registered peer chose the storage key (only its characters
 * were checked), its `workspace_ids` scope was never read, and the documents
 * upsert took a peer-chosen id: a peer scoped to one space could overwrite any
 * object in the bucket and any document row. A version write uploaded to a key
 * derived from the version id BEFORE checking anything, so a re-sent id
 * overwrote the stored snapshot of whatever document owned it.
 *
 * Drives the REAL Hono app and the REAL scope functions; only the peer lookup,
 * the documents/versions reads and writes, and storage are faked. The peer
 * token goes through the real field-crypto door, as in sync.inbound-auth.
 */
import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  peers: [] as Array<{
    id: string;
    workspaceIds: string[] | null;
    authToken: string | null;
  }>,
  doc: null as null | Record<string, unknown>,
  version: null as null | { id: string },
  upload: vi.fn(async (key: string) => ({ path: key, size: 1 })),
  versionUpload: vi.fn(async () => ({ path: "v", size: 1 })),
  upserts: [] as Array<{ values: unknown; conflict: unknown }>,
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@synap/database")>();
  const insert = () => ({
    values: (values: unknown) => ({
      onConflictDoUpdate: async (conflict: unknown) => {
        m.upserts.push({ values, conflict });
      },
      onConflictDoNothing: async () => {
        m.upserts.push({ values, conflict: "nothing" });
      },
    }),
  });
  return {
    ...actual,
    db: {
      query: {
        syncPeers: { findMany: vi.fn(async () => m.peers) },
        documents: { findFirst: vi.fn(async () => m.doc) },
        documentVersions: { findFirst: vi.fn(async () => m.version) },
      },
      insert,
    },
    uploadDocumentVersionSnapshot: m.versionUpload,
    storedVersionValues: () => ({ content: "" }),
  };
});
vi.mock("@synap/storage", () => ({ storage: { upload: m.upload } }));
vi.mock("./sync-management.js", () => ({ upsertSyncPeer: vi.fn() }));
vi.mock("../utils/sync-realtime-hook.js", () => ({
  invalidateSyncPeerCache: vi.fn(),
}));

import { sealSyncPeerToken } from "@synap/database";
import { syncReceiveApp } from "./sync.js";

const saved = process.env.SYNAP_FIELD_KEYS;
process.env.SYNAP_FIELD_KEYS = `t1:${randomBytes(32).toString("base64")}`;
afterAll(() => {
  if (saved === undefined) delete process.env.SYNAP_FIELD_KEYS;
  else process.env.SYNAP_FIELD_KEYS = saved;
});

const PEER = randomUUID();
const TOKEN = `test-token-${randomUUID()}`;
const WS_MINE = randomUUID();
const WS_OTHER = randomUUID();
const DOC = randomUUID();

function post(path: string, body: unknown, init: RequestInit = {}) {
  return syncReceiveApp.request(path, {
    method: "POST",
    headers: {
      authorization: `Bearer ${TOKEN}`,
      "content-type": "application/json",
    },
    body: JSON.stringify(body),
    ...init,
  });
}

const file = (over: Record<string, unknown> = {}) => ({
  documentId: DOC,
  storageKey: "users/u1/documents/f.pdf",
  mimeType: "application/pdf",
  workspaceId: WS_MINE,
  contentBase64: Buffer.from("hello").toString("base64"),
  ...over,
});

beforeEach(() => {
  m.peers = [
    {
      id: PEER,
      workspaceIds: [WS_MINE],
      authToken: sealSyncPeerToken(TOKEN, PEER),
    },
  ];
  m.doc = null;
  m.version = null;
  m.upload.mockClear();
  m.versionUpload.mockClear();
  m.upserts = [];
});

describe("/receive-file — the peer writes only under its own namespace", () => {
  it("stores under sync/<peerId>/, never at the key the peer sent", async () => {
    const res = await post("/receive-file", file());
    expect(res.status).toBe(200);
    expect(m.upload).toHaveBeenCalledTimes(1);
    expect(m.upload.mock.calls[0]![0]).toBe(
      `sync/${PEER}/users/u1/documents/f.pdf`
    );
    expect(m.upserts[0]!.values).toMatchObject({
      storageKey: `sync/${PEER}/users/u1/documents/f.pdf`,
    });
  });

  it("a key naming another person's object on this pod cannot overwrite it", async () => {
    await post(
      "/receive-file",
      file({ storageKey: "users/victim/avatar.png" })
    );
    const keys = m.upload.mock.calls.map((c) => c[0]);
    expect(keys).toEqual([`sync/${PEER}/users/victim/avatar.png`]);
    expect(keys).not.toContain("users/victim/avatar.png");
  });

  it("a key that climbs out is a 400 and nothing is stored", async () => {
    const res = await post("/receive-file", file({ storageKey: "../x" }));
    expect(res.status).toBe(400);
    expect(m.upload).not.toHaveBeenCalled();
    expect(m.upserts).toEqual([]);
  });
});

describe("/receive-file — the peer writes only into the spaces it was granted", () => {
  it("claiming a space outside its scope is a 403, nothing stored", async () => {
    const res = await post("/receive-file", file({ workspaceId: WS_OTHER }));
    expect(res.status).toBe(403);
    expect(m.upload).not.toHaveBeenCalled();
    expect(m.upserts).toEqual([]);
  });

  it("overwriting a document of another space is a 403 even when the body claims its own space", async () => {
    m.doc = { id: DOC, workspaceId: WS_OTHER };
    const res = await post("/receive-file", file({ workspaceId: WS_MINE }));
    expect(res.status).toBe(403);
    expect(m.upload).not.toHaveBeenCalled();
    expect(m.upserts).toEqual([]);
  });

  it("a personal (space-less) document is out of a scoped peer's reach", async () => {
    // An existing personal document…
    m.doc = { id: DOC, workspaceId: null };
    expect((await post("/receive-file", file())).status).toBe(403);
    // …and a new one that claims no space.
    m.doc = null;
    expect(
      (await post("/receive-file", file({ workspaceId: undefined }))).status
    ).toBe(403);
    expect(m.upload).not.toHaveBeenCalled();
  });

  it("the upsert itself is bounded to the scope (a row moved meanwhile is left alone)", async () => {
    m.doc = { id: DOC, workspaceId: WS_MINE };
    expect((await post("/receive-file", file())).status).toBe(200);
    expect(m.upserts[0]!.conflict).toHaveProperty("setWhere");
  });

  it("a whole-pod peer (no scope) still replicates any space", async () => {
    m.peers[0]!.workspaceIds = null;
    m.doc = { id: DOC, workspaceId: WS_OTHER };
    expect((await post("/receive-file", file())).status).toBe(200);
    expect(m.upload.mock.calls[0]![0]).toBe(
      `sync/${PEER}/users/u1/documents/f.pdf`
    );
  });

  it("a non-uuid document id is a 400 (it is never looked up)", async () => {
    const res = await post("/receive-file", file({ documentId: "x" }));
    expect(res.status).toBe(400);
    expect(m.upload).not.toHaveBeenCalled();
  });
});

describe("/receive-file-version — a version of a document the peer may write, never re-uploaded", () => {
  const version = (over: Record<string, unknown> = {}) => ({
    versionId: randomUUID(),
    documentId: DOC,
    version: 2,
    contentBase64: Buffer.from("v2").toString("base64"),
    ...over,
  });

  it("a document of another space is a 403, nothing uploaded", async () => {
    m.doc = { id: DOC, userId: "u1", workspaceId: WS_OTHER, type: "pdf" };
    const res = await post("/receive-file-version", version());
    expect(res.status).toBe(403);
    expect(m.versionUpload).not.toHaveBeenCalled();
  });

  it("a document that does not exist here is a 403, nothing uploaded", async () => {
    const res = await post("/receive-file-version", version());
    expect(res.status).toBe(403);
    expect(m.versionUpload).not.toHaveBeenCalled();
  });

  it("an existing version id is acknowledged and its snapshot is NOT overwritten", async () => {
    m.doc = { id: DOC, userId: "u1", workspaceId: WS_MINE, type: "pdf" };
    m.version = { id: "existing" };
    const res = await post("/receive-file-version", version());
    expect(res.status).toBe(200);
    expect(m.versionUpload).not.toHaveBeenCalled();
  });

  it("a new version of a document in scope is stored", async () => {
    m.doc = { id: DOC, userId: "u1", workspaceId: WS_MINE, type: "pdf" };
    const res = await post("/receive-file-version", version());
    expect(res.status).toBe(200);
    expect(m.versionUpload).toHaveBeenCalledTimes(1);
  });
});

describe("body limit — counted on the bytes read, not on the header", () => {
  it("a streamed body over 20 MB with no Content-Length is a 413, nothing stored", async () => {
    const big = new TextEncoder().encode(
      JSON.stringify(file({ contentBase64: "A".repeat(21 * 1024 * 1024) }))
    );
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        for (let i = 0; i < big.length; i += 1 << 20) {
          controller.enqueue(big.subarray(i, i + (1 << 20)));
        }
        controller.close();
      },
    });
    const res = await syncReceiveApp.request("/receive-file", {
      method: "POST",
      headers: {
        authorization: `Bearer ${TOKEN}`,
        "content-type": "application/json",
      },
      body: stream,
      duplex: "half",
    } as RequestInit);
    expect(res.status).toBe(413);
    expect(m.upload).not.toHaveBeenCalled();
  });
});
