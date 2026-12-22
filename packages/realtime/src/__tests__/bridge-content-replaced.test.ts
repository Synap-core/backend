/**
 * `document:content-replaced` reaches the OPEN room, not only the sockets.
 *
 * Before: the bridge fanned the event out to the workspace's clients and the
 * live Y.Doc of an already-open room kept the old text. Pinned here: the
 * bridge hands the payload to the Yjs server's `noteDocumentReplaced`, which
 * (see document-room.test.ts) re-seeds an unedited room.
 */

import { describe, it, expect, vi } from "vitest";
import * as Y from "yjs";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  DOCUMENT_CONTENT_REPLACED_EVENT,
  noteReplacedDocument,
  setupBridge,
} from "../bridge.js";
import {
  applyDocumentRoomPlan,
  markRoomReplaced,
  roomMeta,
  ROOM_META_KEYS,
} from "../document-room.js";

describe("bridge → open room", () => {
  it("uses the event name the writers emit", () => {
    // Read as text: importing @synap/database here would need a database.
    const source = readFileSync(
      fileURLToPath(
        new URL(
          "../../../database/src/utils/document-content-replaced.ts",
          import.meta.url
        )
      ),
      "utf8"
    );
    expect(source).toContain(
      `DOCUMENT_CONTENT_REPLACED_EVENT = "${DOCUMENT_CONTENT_REPLACED_EVENT}"`
    );
  });

  it("hands a well-formed payload to the Yjs server's open room", () => {
    const rooms = new Map<string, Y.Doc>();
    const ydoc = new Y.Doc();
    applyDocumentRoomPlan(ydoc, { kind: "seed", revision: 1 });
    roomMeta(ydoc).set(ROOM_META_KEYS.revision, 1);
    roomMeta(ydoc).delete(ROOM_META_KEYS.seedRevision);
    rooms.set("doc-1", ydoc);
    const noteDocumentReplaced = vi.fn((id: string, revision: number) => {
      const live = rooms.get(id);
      return live ? markRoomReplaced(live, revision) : "no-room";
    });
    // setupBridge only needs `listeners`/`on`/`removeAllListeners` on the server.
    setupBridge(
      {} as never,
      {
        listeners: () => [],
        removeAllListeners: () => undefined,
        on: () => undefined,
      },
      () => ({ documents: rooms, noteDocumentReplaced })
    );

    expect(noteReplacedDocument({ documentId: "doc-1", revision: 4 })).toBe(
      "reseed"
    );
    expect(noteDocumentReplaced).toHaveBeenCalledWith("doc-1", 4);
    expect(roomMeta(ydoc).get(ROOM_META_KEYS.seedRevision)).toBe(4);
    expect(noteReplacedDocument({ documentId: "closed", revision: 4 })).toBe(
      "no-room"
    );
  });

  it("ignores a malformed payload", () => {
    expect(noteReplacedDocument({ documentId: "d" })).toBeNull();
    expect(noteReplacedDocument({ documentId: "d", revision: 1.5 })).toBeNull();
    expect(noteReplacedDocument(null)).toBeNull();
  });
});
