/**
 * Contract test for views.updateContent — a canvas view's content save.
 *
 * `version` is the CONTENT FORMAT version (ViewContentSchema: literal 1, what
 * WhiteboardCanvas sends), not the document version; the document version is
 * the server's `currentVersion + 1`.
 *
 * The door: load the view → assertViewAccess(write) → canvas views only →
 * validate the content → push a whiteboard's content to its storage key →
 * snapshot a new document version (currentVersion + 1) → bump the document →
 * broadcast `yjs:reload` to the view's presence room.
 *
 * The view under test is pod-wide (workspaceId NULL) and owned by the caller,
 * so assertViewAccess decides by identity and touches no database.
 * DB is mocked — asserts control flow, not Postgres semantics.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const VIEW_ID = "00000000-0000-4000-8000-0000000000aa";
const DOCUMENT_ID = "00000000-0000-4000-8000-0000000000bb";
const OWNER = "user-1";
const STORAGE_KEY = `whiteboards/${OWNER}/${DOCUMENT_ID}.json`;

const { mockDb, insertValues, updateSet, updateWhere, upload, snapshot } =
  vi.hoisted(() => {
    const insertValues = vi.fn().mockResolvedValue(undefined);
    const updateWhere = vi.fn().mockResolvedValue(undefined);
    const updateSet = vi.fn(() => ({ where: updateWhere }));
    const mockDb = {
      insert: vi.fn(() => ({ values: insertValues })),
      update: vi.fn(() => ({ set: updateSet })),
      query: {
        views: { findFirst: vi.fn() },
        documents: { findFirst: vi.fn() },
      },
    };
    return {
      mockDb,
      insertValues,
      updateSet,
      updateWhere,
      upload: vi.fn().mockResolvedValue(undefined),
      snapshot: vi.fn().mockResolvedValue({ storageKey: "snap-key" }),
    };
  });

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
  return {
    ...actual,
    db: mockDb,
    getDb: vi.fn().mockResolvedValue(mockDb),
    uploadDocumentVersionSnapshot: snapshot,
    storedVersionValues: (s: { storageKey: string }) => ({
      storageKey: s.storageKey,
    }),
  };
});

vi.mock("@synap/storage", () => ({
  storage: {
    buildPath: vi.fn(),
    upload,
    // No file yet: there is no original to keep.
    downloadBuffer: vi.fn(async () => {
      throw Object.assign(new Error("no key"), { name: "NoSuchKey" });
    }),
  },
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

// The board as it is now (optimistic concurrency): the reader's records, or
// a failed read.
const board = vi.hoisted(() => ({
  records: {} as Record<string, unknown>,
  fail: false,
  reads: [] as Array<[string, string]>,
}));
vi.mock(
  "../services/whiteboards/read-board-scene.js",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("../services/whiteboards/read-board-scene.js")
      >();
    return {
      ...actual,
      loadBoardRecords: async (roomId: string, documentId: string) => {
        board.reads.push([roomId, documentId]);
        if (board.fail)
          throw new actual.BoardSceneReadError(
            "live_unavailable",
            "The realtime server did not answer."
          );
        return { records: board.records, source: "live", asOf: "now" };
      },
    };
  }
);

import { viewsRouter } from "./views.js";
import { boardContentVersion } from "../services/whiteboards/board-scene.js";

function whiteboardView(overrides: Record<string, unknown> = {}) {
  return {
    id: VIEW_ID,
    type: "whiteboard",
    workspaceId: null,
    userId: OWNER,
    documentId: DOCUMENT_ID,
    ...overrides,
  };
}

function presence() {
  const emit = vi.fn();
  const to = vi.fn(() => ({ emit }));
  const of = vi.fn(() => ({ to }));
  return { socketIO: { of }, of, to, emit };
}

function caller(socketIO?: unknown) {
  return viewsRouter.createCaller({
    authenticated: true,
    userId: OWNER,
    socketIO,
  } as never);
}

const store = {
  "shape:test": {
    id: "shape:test",
    type: "geo",
    x: 100,
    y: 100,
    props: { w: 50, h: 50, text: "test" },
  },
};

beforeEach(() => {
  vi.clearAllMocks();
  board.records = {};
  board.fail = false;
  board.reads = [];
  mockDb.query.views.findFirst.mockResolvedValue(whiteboardView());
  mockDb.query.documents.findFirst.mockResolvedValue({
    id: DOCUMENT_ID,
    storageKey: STORAGE_KEY,
    currentVersion: 4,
    type: "whiteboard",
    mimeType: "application/json",
  });
});

describe("views.updateContent — a whiteboard save", () => {
  it("pushes the content to the document's storage key", async () => {
    await caller().updateContent({ viewId: VIEW_ID, store, version: 1 });

    expect(upload).toHaveBeenCalledTimes(1);
    const [key, body, opts] = upload.mock.calls[0];
    expect(key).toBe(STORAGE_KEY);
    expect(JSON.parse((body as Buffer).toString("utf-8"))).toEqual({
      version: 1,
      category: "canvas",
      store,
    });
    expect(opts).toEqual({ contentType: "application/json" });
  });

  it("snapshots version currentVersion + 1 and bumps the document to it", async () => {
    const result = await caller().updateContent({
      viewId: VIEW_ID,
      store,
      version: 1,
    });

    expect(snapshot).toHaveBeenCalledWith(
      expect.objectContaining({ userId: OWNER, documentId: DOCUMENT_ID })
    );
    expect(insertValues).toHaveBeenCalledWith(
      expect.objectContaining({
        documentId: DOCUMENT_ID,
        version: 5,
        storageKey: "snap-key",
        author: "user",
        authorId: OWNER,
        message: "Content update",
      })
    );
    expect(updateSet).toHaveBeenCalledWith({
      currentVersion: 5,
      lastSavedVersion: 5,
      updatedAt: expect.any(Date),
    });
    expect(updateWhere).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({
      success: true,
      viewId: VIEW_ID,
      version: 5,
      status: "updated",
    });
  });

  it("tells the view's presence room to reload, with the new version", async () => {
    const p = presence();
    const result = await caller(p.socketIO).updateContent({
      viewId: VIEW_ID,
      store,
      version: 1,
    });

    expect(p.of).toHaveBeenCalledWith("/presence");
    expect(p.to).toHaveBeenCalledWith(`view:whiteboard-${DOCUMENT_ID}`);
    expect(p.emit).toHaveBeenCalledWith(
      "yjs:reload",
      expect.objectContaining({
        viewId: VIEW_ID,
        documentId: DOCUMENT_ID,
        version: 5,
        timestamp: expect.any(Number),
      })
    );
    expect(result.broadcastSuccess).toBe(true);
  });

  it("a failed storage push fails the save before any version is written", async () => {
    upload.mockRejectedValueOnce(new Error("storage down"));

    await expect(
      caller().updateContent({ viewId: VIEW_ID, store, version: 1 })
    ).rejects.toThrow("storage down");
    expect(insertValues).not.toHaveBeenCalled();
    expect(updateSet).not.toHaveBeenCalled();
  });
});

describe("views.updateContent — refusals write nothing", () => {
  function expectNoWrites() {
    expect(upload).not.toHaveBeenCalled();
    expect(insertValues).not.toHaveBeenCalled();
    expect(updateSet).not.toHaveBeenCalled();
  }

  it("a missing view is NOT_FOUND", async () => {
    mockDb.query.views.findFirst.mockResolvedValue(undefined);
    await expect(
      caller().updateContent({ viewId: VIEW_ID, store, version: 1 })
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    expectNoWrites();
  });

  it("someone else's pod-wide view is FORBIDDEN", async () => {
    mockDb.query.views.findFirst.mockResolvedValue(
      whiteboardView({ userId: "someone-else" })
    );
    await expect(
      caller().updateContent({ viewId: VIEW_ID, store, version: 1 })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expectNoWrites();
  });

  it("a non-canvas view does not take content", async () => {
    mockDb.query.views.findFirst.mockResolvedValue(
      whiteboardView({ type: "kanban" })
    );
    await expect(
      caller().updateContent({ viewId: VIEW_ID, store, version: 1 })
    ).rejects.toMatchObject({
      code: "BAD_REQUEST",
      message: expect.stringContaining("does not support content updates"),
    });
    expectNoWrites();
  });

  it("a content format other than version 1 is refused", async () => {
    await expect(
      caller().updateContent({ viewId: VIEW_ID, store, version: 2 })
    ).rejects.toMatchObject({
      code: "BAD_REQUEST",
      message: "Invalid view content structure",
    });
    expectNoWrites();
  });

  it("the content format version is required", async () => {
    await expect(
      caller().updateContent({ viewId: VIEW_ID, store } as never)
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(mockDb.query.views.findFirst).not.toHaveBeenCalled();
    expectNoWrites();
  });
});

describe("views.updateContent — a board changed since it was read is refused", () => {
  const before = {
    "shape:note": { id: "shape:note", type: "note", props: { text: "kept" } },
  };
  const NOTE_ADDED = {
    ...before,
    "shape:person": {
      id: "shape:person",
      type: "note",
      props: { text: "a person's note, added after the read" },
    },
  };

  it("the version read is the version now: the write lands and returns the next base", async () => {
    board.records = before;
    const result = await caller().updateContent({
      viewId: VIEW_ID,
      store,
      version: 1,
      baseContentVersion: boardContentVersion(before),
    });
    expect(board.reads).toEqual([[`whiteboard-${DOCUMENT_ID}`, DOCUMENT_ID]]);
    expect(upload).toHaveBeenCalledTimes(1);
    expect(result.contentVersion).toBe(boardContentVersion(store));
  });

  it("a note added since the read: CONFLICT naming the current version, nothing written", async () => {
    board.records = NOTE_ADDED;
    const base = boardContentVersion(before);
    const now = boardContentVersion(NOTE_ADDED);
    expect(now).not.toBe(base);
    await expect(
      caller().updateContent({
        viewId: VIEW_ID,
        store,
        version: 1,
        baseContentVersion: base,
      })
    ).rejects.toMatchObject({
      code: "CONFLICT",
      message: expect.stringContaining(`currentContentVersion: ${now}`),
    });
    expect(upload).not.toHaveBeenCalled();
    expect(insertValues).not.toHaveBeenCalled();
    expect(updateSet).not.toHaveBeenCalled();
  });

  it("a board whose content cannot be read is refused, never written blind", async () => {
    board.fail = true;
    await expect(
      caller().updateContent({
        viewId: VIEW_ID,
        store,
        version: 1,
        baseContentVersion: boardContentVersion(before),
      })
    ).rejects.toMatchObject({
      code: "PRECONDITION_FAILED",
      message: expect.stringContaining("board_unreadable"),
    });
    expect(upload).not.toHaveBeenCalled();
  });

  it("opening an older board does not change its version, and the write returns the one read next", async () => {
    const card = (extra: object) => ({
      "shape:c": {
        id: "shape:c",
        typeName: "shape",
        type: "entityCard",
        props: { entityId: "e1", ...extra },
      },
    });
    const closed = card({ title: "An older copy", status: "open" });
    const open = card({});
    expect(boardContentVersion(closed)).toBe(boardContentVersion(open));

    // Read closed, then somebody opens it: the write still lands.
    board.records = open;
    const result = await caller().updateContent({
      viewId: VIEW_ID,
      store: closed,
      version: 1,
      baseContentVersion: boardContentVersion(closed),
    });
    const stored = JSON.parse(String(upload.mock.calls.at(-1)![1])).store;
    expect(stored).toEqual(open);
    expect(result.contentVersion).toBe(boardContentVersion(stored));
  });

  it("a store no board could open is refused, nothing written", async () => {
    await expect(
      caller().updateContent({
        viewId: VIEW_ID,
        store: { error: { code: 500 } },
        version: 1,
      })
    ).rejects.toMatchObject({
      code: "BAD_REQUEST",
      // What is wrong, that nothing happened, and what to send instead.
      message: expect.stringMatching(
        /"error".*Nothing was written.*`store` maps.*"shape:a".*empty board send `store: \{\}`/s
      ),
    });
    expect(upload).not.toHaveBeenCalled();
    expect(insertValues).not.toHaveBeenCalled();
  });

  it("tldraw's own snapshot is refused with the part to send", async () => {
    await expect(
      caller().updateContent({
        viewId: VIEW_ID,
        store: { document: { store, schema: {} }, session: {} },
        version: 1,
      })
    ).rejects.toMatchObject({
      code: "BAD_REQUEST",
      message: expect.stringContaining("send its `document.store` as `store`"),
    });
    expect(upload).not.toHaveBeenCalled();
  });

  it.each([
    ["no store", {}],
    ["an old list alone", { elements: [{ id: "old" }] }],
  ])("%s never empties a board that holds records", async (_what, body) => {
    board.records = before;
    const write = () =>
      caller().updateContent({ viewId: VIEW_ID, version: 1, ...body });
    await expect(write()).rejects.toMatchObject({
      code: "BAD_REQUEST",
      message: expect.stringMatching(
        /holds records \(1\).*Nothing was written.*`store: \{\}`/s
      ),
    });
    // Nor one whose records cannot be read.
    board.fail = true;
    await expect(write()).rejects.toMatchObject({
      code: "PRECONDITION_FAILED",
    });
    expect(upload).not.toHaveBeenCalled();
  });

  it("an empty store empties it: that is asked for", async () => {
    board.records = before;
    await caller().updateContent({ viewId: VIEW_ID, version: 1, store: {} });
    expect(upload).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["an empty store", { store: {} }],
    ["no store", {}],
    ["an old list alone", { elements: [{ id: "old" }] }],
  ])("an empty board stays a valid write: %s", async (_what, body) => {
    const result = await caller().updateContent({
      viewId: VIEW_ID,
      version: 1,
      ...body,
    });
    expect(upload).toHaveBeenCalledTimes(1);
    expect(result.contentVersion).toBe(boardContentVersion({}));
  });

  it("the version ignores key order: the same records read from either copy match", () => {
    const a = {
      "shape:a": { id: "shape:a", props: { w: 1, h: 2 } },
      "page:p": { id: "page:p" },
    };
    const b = {
      "page:p": { id: "page:p" },
      "shape:a": { props: { h: 2, w: 1 }, id: "shape:a" },
    };
    expect(boardContentVersion(a)).toBe(boardContentVersion(b));
    expect(boardContentVersion(a)).not.toBe(
      boardContentVersion({
        ...a,
        "shape:a": { id: "shape:a", props: { w: 1, h: 3 } },
      })
    );
  });
});
