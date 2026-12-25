/**
 * A live board holds references only, whoever writes to it, and what the room
 * SENDS never carries more, not even for the time of one update. Driven
 * through the real persistence adapter and the real y-socket.io hooks, on real
 * Y.Docs; storage and the document row are mocked.
 */
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { databaseMock } from "@synap/database/testing";
import * as Y from "yjs";

const BOARD = "44444444-4444-4444-8444-444444444444";
const ROOM = `whiteboard-${BOARD}`;
const KEY = `whiteboards/u/${BOARD}.json`;

const mocks = vi.hoisted(() => ({
  findDocument: vi.fn(),
  download: vi.fn(),
  upload: vi.fn(),
  updateSet: vi.fn(),
}));

vi.mock("@synap/api/document-access", () => ({
  resolveDocumentRoomAccess: vi.fn(),
}));
vi.mock("@synap/auth", () => ({
  getKratosSessionByToken: vi.fn(),
  getKratosSessionByCookie: vi.fn(),
}));
vi.mock("@synap/database", (importOriginal) =>
  databaseMock(importOriginal, {
    db: {
      query: { documents: { findFirst: mocks.findDocument } },
      update: () => ({
        set: (values: unknown) => {
          mocks.updateSet(values);
          return { where: async () => undefined };
        },
      }),
    },
    eq: (_column: unknown, value: unknown) => ({ value }),
    and: vi.fn(),
    claimDocumentRevision: vi.fn(),
    INHERIT_LAST_AUTHOR: Symbol("inherit"),
  })
);
vi.mock("@synap/database/schema", () => ({
  documents: { id: "documents.id" },
  documentSessions: {},
}));
vi.mock("@synap/storage", () => ({
  storage: { downloadBuffer: mocks.download, upload: mocks.upload },
}));
vi.mock("@synap/database/person-devices", () => ({
  isPersonDeviceToken: () => false,
  resolvePersonDeviceSession: async () => null,
  liveDeviceIds: async () => new Set<string>(),
}));

import { Server as SocketIOServer } from "socket.io";
import { setupYjsServer } from "../yjs-server.js";

type Persistence = {
  bindState: (name: string, doc: Y.Doc) => Promise<void>;
  writeState: (name: string, doc: Y.Doc) => Promise<void>;
};
type Hooks = {
  initSyncListeners: (s: unknown, d: Y.Doc) => void;
  startSynchronization: (s: unknown, d: Y.Doc) => void;
  persistence: Persistence;
};

const server = () =>
  setupYjsServer({ io: new SocketIOServer() }) as unknown as Hooks;

/** A room's Y.Doc as y-socket.io hands it to the hooks (named, with awareness). */
function roomDoc(): Y.Doc {
  return Object.assign(new Y.Doc(), {
    name: ROOM,
    awareness: {
      getStates: () => new Map(),
      states: new Map(),
      meta: new Map(),
    },
  });
}

function fakeSocket(access: "edit" | "read") {
  const handlers = new Map<string, (...args: any[]) => void>();
  const emits: Array<[string, ...any[]]> = [];
  return {
    data: { yjsAccess: access },
    handlers,
    emits,
    on(event: string, fn: (...args: any[]) => void) {
      handlers.set(event, fn);
      return this;
    },
    emit(event: string, ...args: any[]) {
      emits.push([event, ...args]);
      return true;
    },
  };
}

const MAP = `tl_map_${BOARD}`;
const card = (id: string, title?: string) => ({
  typeName: "shape",
  id: `shape:${id}`,
  type: "entityCard",
  x: 1,
  props: { entityId: id, entityType: "task", ...(title ? { title } : {}) },
});
const sticky = {
  typeName: "shape",
  id: "shape:sticky",
  type: "sticky",
  props: { content: "Written by a person" },
};
const text = (d: Y.Doc) => JSON.stringify(d.getMap(MAP));

/** A browser holding `records`, as an app that stores copies would send them. */
function browser(...records: Array<{ id: string }>): Y.Doc {
  const d = new Y.Doc();
  for (const r of records) d.getMap(MAP).set(r.id, r);
  return d;
}

/** An open room, and every byte it sent since. */
async function openRoom() {
  const s = server();
  const doc = roomDoc();
  const sent: Uint8Array[] = [];
  doc.on("update", (u: Uint8Array) => sent.push(u));
  await s.persistence.bindState(ROOM, doc);
  const socket = fakeSocket("edit");
  s.initSyncListeners(socket, doc);
  s.startSynchronization(socket, doc);
  const answer = socket.emits.find(([e]) => e === "sync-step-1")![2] as (
    u: Uint8Array
  ) => void;
  return {
    s,
    doc,
    sent: () => sent.map((u) => Buffer.from(u).toString("latin1")).join(""),
    update: (u: Uint8Array) => socket.handlers.get("sync-update")!(u),
    answer,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.findDocument.mockResolvedValue({
    id: BOARD,
    type: "whiteboard",
    storageKey: KEY,
    userId: "u",
  });
  mocks.download.mockResolvedValue(
    Buffer.from(
      JSON.stringify({
        store: { "shape:a": card("a", "COPY a"), "shape:sticky": sticky },
      })
    )
  );
  mocks.upload.mockResolvedValue({ path: KEY });
});

describe("a live board holds references only", () => {
  it("the stored file as it loads; what a person wrote stays", async () => {
    const room = await openRoom();
    expect(room.doc.getMap(MAP).get("shape:a")).toEqual(card("a"));
    expect(room.doc.getMap(MAP).get("shape:sticky")).toEqual(sticky);
    expect(room.sent()).not.toContain("COPY");
  });

  it.each([
    ["beside the records", (r: object) => ({ store: r })],
    ["among them", (r: object) => r],
  ])("an old list %s stays in the file", async (_where, body) => {
    const file = JSON.stringify({
      ...body({ "shape:a": card("a") }),
      elements: [{ text: "COPY old list" }],
    });
    mocks.download.mockResolvedValue(Buffer.from(file));
    const room = await openRoom();
    expect([...room.doc.getMap(MAP).keys()]).toEqual(["shape:a"]);
    expect(room.sent()).not.toContain("COPY");
    expect(mocks.upload).not.toHaveBeenCalled();
  });

  it("an older body, kept as editor state", async () => {
    const old = Y.encodeStateAsUpdate(browser(card("a", "COPY a")));
    mocks.download.mockResolvedValue(
      Buffer.from(`yjs:${Buffer.from(old).toString("base64")}`)
    );
    const room = await openRoom();
    expect(room.doc.getMap(MAP).get("shape:a")).toEqual(card("a"));
    expect(room.sent()).not.toContain("COPY");
  });

  it.each(["update", "answer"] as const)(
    "an app that sends a copy (%s): the room never sends it on, and corrects the sender",
    async (door) => {
      const room = await openRoom();
      const app = browser(card("a", "COPY a"), card("b", "COPY b"));
      room[door](Y.encodeStateAsUpdate(app));
      expect(room.sent()).toContain("shape:b");
      expect(room.sent()).not.toContain("COPY");
      const late = Y.encodeStateAsUpdate(room.doc);
      expect(Buffer.from(late).toString("latin1")).not.toContain("COPY");
      Y.applyUpdate(app, late);
      expect(text(app)).not.toContain("COPY");
      expect(app.getMap(MAP).size).toBe(3);
    }
  );

  it("a move keeps the card and is not lost", async () => {
    const room = await openRoom();
    const app = new Y.Doc();
    Y.applyUpdate(app, Y.encodeStateAsUpdate(room.doc));
    app.getMap(MAP).set("shape:a", { ...card("a", "COPY a"), x: 99 });
    room.update(Y.encodeStateAsUpdate(app));
    expect(room.doc.getMap(MAP).get("shape:a")).toEqual({
      ...card("a"),
      x: 99,
    });
  });

  it("a clean write is passed on as it is: the room adds nothing", async () => {
    const room = await openRoom();
    const app = new Y.Doc();
    Y.applyUpdate(app, Y.encodeStateAsUpdate(room.doc));
    app.getMap(MAP).set("shape:c", card("c"));
    room.update(Y.encodeStateAsUpdate(app));
    expect(Y.encodeStateVector(room.doc)).toEqual(Y.encodeStateVector(app));
  });

  it("an old slide's typed title survives opening, saving and opening again", async () => {
    const slide = {
      typeName: "shape",
      id: "shape:slide",
      type: "artboard",
      props: { presetId: "slide-16-9", pageIndex: 3, title: "My own title" },
    };
    const page = {
      typeName: "shape",
      id: "shape:page",
      type: "cell",
      parentId: "shape:slide",
      props: { cellInstanceId: "c1", cellKey: "html-embed", title: "" },
    };
    const stored = (store: unknown) => Buffer.from(JSON.stringify({ store }));
    mocks.download.mockResolvedValue(
      stored({ [slide.id]: slide, [page.id]: page })
    );
    const first = await openRoom();
    first.update(Y.encodeStateAsUpdate(browser(card("b"))));
    await first.s.persistence.writeState(ROOM, first.doc);
    const saved = JSON.parse(String(mocks.upload.mock.calls.at(-1)![1])).store;
    expect(saved[slide.id]).toEqual(slide);
    mocks.download.mockResolvedValue(stored(saved));
    const again = await openRoom();
    expect(again.doc.getMap(MAP).get(slide.id)).toEqual(slide);
  });

  it("an old browser copy cannot bring a deleted shape back", async () => {
    // Its room once held a whole snapshot under one key.
    const old = browser(card("b"));
    old.getMap(MAP).set("store", { "shape:gone": card("gone", "COPY gone") });
    old.getMap(MAP).set("schema", { schemaVersion: 2 });
    const room = await openRoom();
    room.update(Y.encodeStateAsUpdate(old));
    expect([...room.doc.getMap(MAP).keys()].sort()).toEqual([
      "shape:a",
      "shape:b",
      "shape:sticky",
    ]);
    expect(room.sent()).not.toContain("COPY");
    await room.s.persistence.writeState(ROOM, room.doc);
    const saved = String(mocks.upload.mock.calls.at(-1)![1]);
    expect(saved).toContain("shape:b");
    expect(saved).not.toContain("shape:gone");
  });

  it("whatever reached the room, only records are saved", async () => {
    const room = await openRoom();
    // Past the room's own rule: written straight into the doc.
    room.doc.getMap(MAP).set("store", { "shape:gone": card("gone") });
    await room.s.persistence.writeState(ROOM, room.doc);
    expect(mocks.upload).not.toHaveBeenCalled(); // that alone is no change
    room.doc.getMap(MAP).set("shape:c", card("c"));
    await room.s.persistence.writeState(ROOM, room.doc);
    const saved = JSON.parse(String(mocks.upload.mock.calls.at(-1)![1])).store;
    expect(Object.keys(saved).sort()).toEqual([
      "shape:a",
      "shape:c",
      "shape:sticky",
    ]);
  });

  it("every record is saved, as a reference", async () => {
    const room = await openRoom();
    room.update(Y.encodeStateAsUpdate(browser(card("b", "COPY b"))));
    await room.s.persistence.writeState(ROOM, room.doc);
    const saved = JSON.parse(String(mocks.upload.mock.calls.at(-1)![1]));
    expect(saved.store).toEqual({
      "shape:a": card("a"),
      "shape:b": card("b"),
      "shape:sticky": sticky,
    });
  });
});

describe("the file from before the names were taken out", () => {
  const MISSING = Object.assign(new Error("no key"), { name: "NoSuchKey" });
  const FIRST = JSON.stringify({ store: { "shape:a": card("a", "COPY a") } });
  let files: Record<string, string>;
  beforeEach(() => {
    files = { [KEY]: FIRST };
    mocks.download.mockImplementation(async (key: string) => {
      if (!(key in files)) throw MISSING;
      return Buffer.from(files[key]!);
    });
    mocks.upload.mockImplementation(async (key: string, body: Buffer) => {
      files[key] = body.toString();
      return { path: key };
    });
  });

  /** One session: open, maybe draw, everyone leaves. */
  async function session(...drawn: string[]) {
    const room = await openRoom();
    for (const id of drawn)
      room.update(Y.encodeStateAsUpdate(browser(card(id))));
    (room.s as unknown as { emit: (e: string, args: unknown[]) => void }).emit(
      "all-document-connections-closed",
      [room.doc]
    );
    await room.s.persistence.writeState(ROOM, room.doc);
    return room;
  }

  it("opened and closed: every file is left as it was", async () => {
    files[`${KEY}.bak`] = "the backup";
    await session();
    expect(files).toEqual({ [KEY]: FIRST, [`${KEY}.bak`]: "the backup" });
  });

  it("is kept at the first change, and never replaced after", async () => {
    await session("b");
    expect(files[KEY]).not.toContain("COPY");
    expect(files[`${KEY}.original`]).toBe(FIRST);
    await session("c");
    // An older app put names back in the file: still not the first original.
    files[KEY] = JSON.stringify({ store: { "shape:z": card("z", "COPY z") } });
    await session("d");
    expect(files[`${KEY}.original`]).toBe(FIRST);
  });

  it("a board that never held a name keeps none", async () => {
    files[KEY] = JSON.stringify({ store: { "shape:a": card("a") } });
    await session("b");
    expect(Object.keys(files).sort()).toEqual([KEY, `${KEY}.bak`]);
  });

  it("cannot be kept: the board is not saved, and the next save tries again", async () => {
    const room = await openRoom();
    room.update(Y.encodeStateAsUpdate(browser(card("b"))));
    const working = mocks.upload.getMockImplementation()!;
    mocks.upload.mockRejectedValue(new Error("full"));
    await room.s.persistence.writeState(ROOM, room.doc);
    expect(files).toEqual({ [KEY]: FIRST });
    mocks.upload.mockImplementation(working);
    await room.s.persistence.writeState(ROOM, room.doc);
    expect(files[`${KEY}.original`]).toBe(FIRST);
    expect(files[KEY]).toContain("shape:b");
  });
});

describe("a version restored into an open board", () => {
  it("the room is sent references only, and the board is the version's", async () => {
    const { createServer } = await import("http");
    const { setupBridge } = await import("../bridge.js");
    const room = await openRoom();
    const http = createServer();
    setupBridge(new SocketIOServer(), http, () => ({
      documents: new Map([[ROOM, room.doc]]),
    }));
    await new Promise<void>((r) => http.listen(0, "127.0.0.1", () => r()));
    const { port } = http.address() as { port: number };
    try {
      const state = Y.encodeStateAsUpdate(browser(card("v", "COPY v")));
      const res = await fetch(`http://127.0.0.1:${port}/yjs/${ROOM}/restore`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ state: Buffer.from(state).toString("base64") }),
      });
      expect(await res.json()).toMatchObject({ applied: true });
    } finally {
      await new Promise<void>((r) => http.close(() => r()));
    }
    expect(room.doc.getMap(MAP).get("shape:v")).toEqual(card("v"));
    expect(room.sent()).toContain("shape:v");
    expect(room.sent()).not.toContain("COPY");
  });

  it("no update is applied to a room outside the rule", () => {
    const src = fileURLToPath(new URL("..", import.meta.url));
    // A document room's own cache: never a board's room.
    const DOCUMENTS: Record<string, number> = {
      "document-room.ts": 1,
      "yjs-server.ts": 1,
    };
    const bare: Record<string, number> = {};
    for (const file of readdirSync(src).filter((f) => f.endsWith(".ts"))) {
      const code = readFileSync(join(src, file), "utf8")
        .replace(/\/\*[\s\S]*?\*\//g, "")
        .replace(/^\s*\/\/.*$/gm, "");
      const all = code.match(/\bapplyUpdate(?:V2)?\(/g)?.length ?? 0;
      const held =
        code.match(/writeAsReferences\(\s*\w+,\s*\(\) =>\s*Y\.applyUpdate\(/g)
          ?.length ?? 0;
      if (all > held) bare[file] = all - held;
    }
    expect(bare).toEqual(DOCUMENTS);
  });
});
