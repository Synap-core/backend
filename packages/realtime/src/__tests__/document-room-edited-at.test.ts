/**
 * `documents.working_state_updated_at` says when a document's body was last
 * EDITED in its room. Closing a room used to stamp it whether or not anybody
 * typed, so a removal of many records kept each one somebody had only opened
 * ("a person changed it"). Driven through the real persistence adapter on real
 * Y.Docs; the document row is mocked.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { databaseMock } from "@synap/database/testing";
import * as Y from "yjs";

const DOC = "55555555-5555-4555-8555-555555555555";
const ROOM = DOC;

const mocks = vi.hoisted(() => ({
  findDocument: vi.fn(),
  download: vi.fn(),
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
  storage: { downloadBuffer: mocks.download, upload: vi.fn() },
}));
vi.mock("@synap/database/person-devices", () => ({
  isPersonDeviceToken: () => false,
  resolvePersonDeviceSession: async () => null,
  liveDeviceIds: async () => new Set<string>(),
}));

import { Server as SocketIOServer } from "socket.io";
import { setupYjsServer } from "../yjs-server.js";
import { roomMeta, ROOM_META_KEYS } from "../document-room.js";

const room = () =>
  (
    setupYjsServer({ io: new SocketIOServer() }) as unknown as {
      persistence: {
        bindState: (name: string, doc: Y.Doc) => Promise<void>;
        writeState: (name: string, doc: Y.Doc) => Promise<void>;
      };
    }
  ).persistence;

/** The body as the last session left it. */
function cached(): string {
  const d = new Y.Doc();
  d.getText("t").insert(0, "Hello");
  return Buffer.from(Y.encodeStateAsUpdate(d)).toString("base64");
}
const row = (over: Record<string, unknown> = {}) =>
  mocks.findDocument.mockResolvedValue({
    id: DOC,
    type: "markdown",
    storageKey: "documents/x.md",
    contentRevision: 3,
    workingState: cached(),
    workingStateRevision: 3,
    ...over,
  });

/** Did this save date the body? */
async function saveStamps(doc: Y.Doc): Promise<boolean> {
  mocks.updateSet.mockClear();
  await room().writeState(ROOM, doc);
  const saved = mocks.updateSet.mock.calls.map(
    ([v]) => v as Record<string, unknown>
  );
  expect(saved.some((v) => "workingState" in v)).toBe(true);
  return saved.some((v) => "workingStateUpdatedAt" in v);
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.download.mockResolvedValue(Buffer.from("Hello", "utf-8"));
});

describe("a document room's save dates the body only when it was edited", () => {
  it("opened from its cache and closed: no date; typed in: dated, once", async () => {
    row();
    const doc = new Y.Doc();
    await room().bindState(ROOM, doc);
    expect(doc.getText("t").toString()).toBe("Hello");
    expect(await saveStamps(doc)).toBe(false);
    doc.getText("t").insert(0, "Oh. ");
    expect(await saveStamps(doc)).toBe(true);
    expect(await saveStamps(doc)).toBe(false);
  });

  it("seeded from its stored markdown and closed: no date; typed in after: dated", async () => {
    row({ workingState: null, workingStateRevision: null });
    const doc = new Y.Doc();
    await room().bindState(ROOM, doc);
    doc.getText("t").insert(0, "Hello");
    roomMeta(doc).set(ROOM_META_KEYS.revision, 3);
    expect(await saveStamps(doc)).toBe(false);
    doc.getText("t").insert(0, "Oh. ");
    // The room writes its markdown back: settled, still an edit to date.
    roomMeta(doc).set(ROOM_META_KEYS.revision, 4);
    expect(await saveStamps(doc)).toBe(true);
  });
});
