/**
 * Document rooms: the Yjs state is a CACHE of the markdown (W4a).
 *
 * Pinned:
 *   - the cache is loaded ONLY when `working_state_revision === content_revision`;
 *     a stale cache (an approved edit / restore moved the revision) is ignored
 *     and the room asks for a one-time seed of the current revision;
 *   - a room is stamped trusted only when its `revision` meta equals the
 *     document's current revision, and never after a failed load.
 */

import { describe, it, expect } from "vitest";
import * as Y from "yjs";
import {
  applyDocumentRoomPlan,
  markDocumentRoomLoadFailed,
  markRoomReplaced,
  planDocumentRoomLoad,
  roomMeta,
  ROOM_META_KEYS,
  trustedCacheRevision,
} from "../document-room.js";

function cachedState(text: string): string {
  const doc = new Y.Doc();
  doc.getText("t").insert(0, text);
  return Buffer.from(Y.encodeStateAsUpdate(doc)).toString("base64");
}

describe("planDocumentRoomLoad", () => {
  it("loads the cache when it is known to equal the current revision", () => {
    const plan = planDocumentRoomLoad({
      contentRevision: 4,
      workingState: cachedState("hello"),
      workingStateRevision: 4,
    });
    expect(plan.kind).toBe("cache");
    const ydoc = new Y.Doc();
    applyDocumentRoomPlan(ydoc, plan);
    expect(ydoc.getText("t").toString()).toBe("hello");
    expect(roomMeta(ydoc).get(ROOM_META_KEYS.revision)).toBe(4);
    expect(roomMeta(ydoc).get(ROOM_META_KEYS.seedRevision)).toBeUndefined();
  });

  it("IGNORES a stale cache (the revision moved) and asks for a seed of the current revision", () => {
    const plan = planDocumentRoomLoad({
      contentRevision: 5,
      workingState: cachedState("pre-approval text"),
      workingStateRevision: 4,
    });
    expect(plan).toEqual({ kind: "seed", revision: 5 });
    const ydoc = new Y.Doc();
    applyDocumentRoomPlan(ydoc, plan);
    expect(ydoc.getText("t").toString()).toBe("");
    expect(roomMeta(ydoc).get(ROOM_META_KEYS.seedRevision)).toBe(5);
  });

  it("an untrusted (NULL) cache is never loaded", () => {
    expect(
      planDocumentRoomLoad({
        contentRevision: 1,
        workingState: cachedState("x"),
        workingStateRevision: null,
      })
    ).toEqual({ kind: "seed", revision: 1 });
  });
});

describe("trustedCacheRevision", () => {
  it("trusts only a room whose revision meta equals the document's revision", () => {
    const ydoc = new Y.Doc();
    expect(trustedCacheRevision(ydoc, 3)).toBeNull(); // never seeded
    roomMeta(ydoc).set(ROOM_META_KEYS.revision, 3);
    expect(trustedCacheRevision(ydoc, 3)).toBe(3);
    // A server replace moved the document on; the room still holds 3.
    expect(trustedCacheRevision(ydoc, 4)).toBeNull();
  });

  it("a room that failed to load is never trusted", () => {
    const ydoc = new Y.Doc();
    roomMeta(ydoc).set(ROOM_META_KEYS.revision, 2);
    markDocumentRoomLoadFailed(ydoc, "could not read");
    expect(trustedCacheRevision(ydoc, 2)).toBeNull();
  });
});

/** What the client does at seed / write-back (roomMeta.ts `markRoomSeeded`, `markRoomWrittenBack`). */
function clientSeeds(ydoc: Y.Doc, text: string, revision: number): void {
  ydoc.getText("t").insert(0, text);
  roomMeta(ydoc).set(ROOM_META_KEYS.revision, revision);
  roomMeta(ydoc).delete(ROOM_META_KEYS.seedRevision);
}

function openRoom(text: string, revision: number): Y.Doc {
  const ydoc = new Y.Doc();
  applyDocumentRoomPlan(
    ydoc,
    planDocumentRoomLoad({
      contentRevision: revision,
      workingState: cachedState(text),
      workingStateRevision: revision,
    })
  );
  return ydoc;
}

describe("markRoomReplaced (a room that is ALREADY OPEN)", () => {
  it("asks an open, unedited room to re-seed the new revision (the agent edit becomes visible)", () => {
    const ydoc = openRoom("revision one text", 1);
    expect(markRoomReplaced(ydoc, 4)).toBe("reseed");
    const meta = roomMeta(ydoc);
    // The same contract a stale-cache load uses: seedRevision ahead of revision.
    expect(meta.get(ROOM_META_KEYS.seedRevision)).toBe(4);
    expect(meta.get(ROOM_META_KEYS.revision)).toBe(1);
  });

  it("a client seed settles it: no second request, the room is at the new revision", () => {
    const ydoc = openRoom("revision one text", 1);
    markRoomReplaced(ydoc, 4);
    ydoc.transact(() => {
      ydoc.getText("t").delete(0, ydoc.getText("t").length);
      clientSeeds(ydoc, "revision four text", 4);
    });
    expect(roomMeta(ydoc).get(ROOM_META_KEYS.seedRevision)).toBeUndefined();
    expect(markRoomReplaced(ydoc, 4)).toBe("current");
    expect(trustedCacheRevision(ydoc, 4)).toBe(4);
  });

  it("never clobbers a person's unsaved typing: a room with edits is left untouched", () => {
    const ydoc = openRoom("revision one text", 1);
    ydoc.getText("t").insert(0, "typing... "); // a person edits the room
    expect(markRoomReplaced(ydoc, 4)).toBe("kept-edits");
    expect(roomMeta(ydoc).get(ROOM_META_KEYS.seedRevision)).toBeUndefined();
    expect(ydoc.getText("t").toString()).toBe("typing... revision one text");
  });

  it("edits settled by a write-back (revision moves) allow a later replacement", () => {
    const ydoc = openRoom("revision one text", 1);
    ydoc.getText("t").insert(0, "typed ");
    roomMeta(ydoc).set(ROOM_META_KEYS.revision, 2); // leader wrote back as revision 2
    expect(markRoomReplaced(ydoc, 3)).toBe("reseed");
  });

  it("is idempotent and ignores a revision the room already holds or asked for", () => {
    const ydoc = openRoom("x", 5);
    expect(markRoomReplaced(ydoc, 5)).toBe("current");
    expect(markRoomReplaced(ydoc, 4)).toBe("current");
    expect(markRoomReplaced(ydoc, 6)).toBe("reseed");
    expect(markRoomReplaced(ydoc, 6)).toBe("current");
  });

  it("a room that failed to load takes no signal", () => {
    const ydoc = new Y.Doc();
    markDocumentRoomLoadFailed(ydoc, "could not read");
    expect(markRoomReplaced(ydoc, 2)).toBe("load-failed");
  });

  it("a room nobody tracked is treated as edited (fail safe)", () => {
    const ydoc = new Y.Doc();
    roomMeta(ydoc).set(ROOM_META_KEYS.revision, 1);
    expect(markRoomReplaced(ydoc, 2)).toBe("kept-edits");
  });
});
