/**
 * The live room's contract (frame contract v6, `live-room.ts`): the op a cell
 * declares, the messages both sides parse, their caps, and the presence rate.
 * A malformed room message is a VIOLATION (the relay closes), never dropped
 * in silence; anything that is not a room message is not ours (null).
 */
import { describe, expect, it } from "vitest";
import {
  CELL_BRIDGE_LIVE_OP_NAMES,
  FRAME_ROOM_MAX_PRESENCE_CHARS,
  FRAME_ROOM_MAX_PRESENCE_PER_SECOND,
  FRAME_ROOM_MAX_UPDATE_BYTES,
  FRAME_ROOM_OP,
  createFrameRoomPresenceGate,
  declaresFrameRoom,
  isCellBridgeLiveOp,
  isCellBridgeReadOp,
  isCellBridgeWriteOp,
  parseDeclaredWrites,
  parseFrameRoomMessage,
  parseHostRoomMessage,
  unmetRendererBundleRequirements,
} from "./index.js";

const bytes = (n: number) => new Uint8Array(n).fill(1);
const violation = (r: unknown) =>
  (r as { ok?: boolean; violation?: string }).ok === false;

describe("the live op", () => {
  it("is document.room, in its own table: not a read, not a write", () => {
    expect(FRAME_ROOM_OP).toBe("document.room");
    expect(CELL_BRIDGE_LIVE_OP_NAMES).toEqual(["document.room"]);
    expect(isCellBridgeLiveOp("document.room")).toBe(true);
    expect(isCellBridgeLiveOp("toString")).toBe(false);
    expect(isCellBridgeReadOp("document.room")).toBe(false);
    expect(isCellBridgeWriteOp("document.room")).toBe(false);
  });

  it("is declared only where the install allows it (a bundle from Synap)", () => {
    expect(parseDeclaredWrites([{ op: "document.room" }])).toEqual({
      ok: false,
      error:
        'writes[0].op "document.room" is declared only by a renderer bundle from Synap.',
    });
    expect(
      parseDeclaredWrites([{ op: "document.room" }, { op: "create_entity" }], {
        liveOps: true,
      })
    ).toEqual({
      ok: true,
      value: [{ op: "document.room" }, { op: "create_entity" }],
    });
    expect(
      parseDeclaredWrites([{ op: "document.teleport" }], { liveOps: true }).ok
    ).toBe(false);
    expect(declaresFrameRoom([{ op: "document.room" }])).toBe(true);
    expect(declaresFrameRoom([{ op: "create_entity" }])).toBe(false);
    expect(declaresFrameRoom(null)).toBe(false);
  });

  it("a bundle that calls it is met by this pod", () => {
    expect(
      unmetRendererBundleRequirements({
        bundleApi: 1,
        requires: { bridgeContract: 6, bridgeOps: ["document.room"] },
      })
    ).toEqual([]);
  });
});

describe("parseFrameRoomMessage (what the host reads from a frame)", () => {
  it("is null for anything that is not a room message", () => {
    for (const data of [
      null,
      "synap:room:open",
      { type: "synap:query", id: "1" },
      { type: "synap:roomy" },
      [{ type: "synap:room:open" }],
    ])
      expect(parseFrameRoomMessage(data)).toBeNull();
  });

  it("open and close carry nothing: a document id the frame adds is dropped, never read", () => {
    expect(
      parseFrameRoomMessage({
        type: "synap:room:open",
        v: 1,
        documentId: "someone-elses",
        user: { name: "Mallory" },
      })
    ).toEqual({ ok: true, message: { type: "synap:room:open", v: 1 } });
    expect(parseFrameRoomMessage({ type: "synap:room:close", v: 1 })).toEqual({
      ok: true,
      message: { type: "synap:room:close", v: 1 },
    });
  });

  it("a message of another version, or a type only the host sends, is a violation", () => {
    expect(violation(parseFrameRoomMessage({ type: "synap:room:open" }))).toBe(
      true
    );
    expect(
      violation(parseFrameRoomMessage({ type: "synap:room:open", v: 2 }))
    ).toBe(true);
    expect(
      violation(
        parseFrameRoomMessage({
          type: "synap:room:state",
          v: 1,
          state: { status: "access", access: "edit" },
        })
      )
    ).toBe(true);
    expect(
      violation(
        parseFrameRoomMessage({
          type: "synap:room:awareness",
          v: 1,
          update: bytes(4),
        })
      )
    ).toBe(true);
  });

  it("an update is bytes, never empty, at most 1 MiB", () => {
    const ok = parseFrameRoomMessage({
      type: "synap:room:update",
      v: 1,
      update: bytes(FRAME_ROOM_MAX_UPDATE_BYTES),
    });
    expect(ok).toMatchObject({ ok: true });
    for (const update of [
      bytes(FRAME_ROOM_MAX_UPDATE_BYTES + 1),
      new Uint8Array(0),
      [1, 2, 3],
      "AQID",
      new Uint16Array(4),
      bytes(4).buffer,
    ])
      expect(
        violation(
          parseFrameRoomMessage({ type: "synap:room:update", v: 1, update })
        ),
        String(update)
      ).toBe(true);
  });

  it("presence is a cursor of JSON relative positions, or null, at most 4 KiB", () => {
    const anchor = {
      type: null,
      tname: "default",
      item: { client: 7, clock: 12 },
      assoc: 0,
    };
    expect(
      parseFrameRoomMessage({
        type: "synap:room:presence",
        v: 1,
        cursor: { anchor, head: anchor },
        user: { name: "Mallory", color: "#f00" },
      })
    ).toEqual({
      ok: true,
      message: {
        type: "synap:room:presence",
        v: 1,
        cursor: { anchor, head: anchor },
      },
    });
    expect(
      parseFrameRoomMessage({ type: "synap:room:presence", v: 1, cursor: null })
    ).toEqual({
      ok: true,
      message: { type: "synap:room:presence", v: 1, cursor: null },
    });
    const big = "x".repeat(FRAME_ROOM_MAX_PRESENCE_CHARS);
    for (const cursor of [
      undefined,
      { anchor },
      { anchor, head: () => 1 },
      { anchor, head: Number.NaN },
      { anchor, head: big },
      "cursor",
    ])
      expect(
        violation(
          parseFrameRoomMessage({ type: "synap:room:presence", v: 1, cursor })
        ),
        JSON.stringify(cursor) ?? "undefined"
      ).toBe(true);
  });
});

describe("parseHostRoomMessage (what the frame reads from its host)", () => {
  it("reads every state the host may say, and refuses one it does not know", () => {
    for (const state of [
      { status: "connecting" },
      { status: "synced" },
      { status: "offline" },
      { status: "access", access: "edit" },
      { status: "access", access: "read" },
      { status: "access", access: "read", reason: "editor-outdated" },
      { status: "access", access: "read", reason: "load-failed" },
      { status: "refused", reason: "unauthorized" },
      { status: "refused", reason: "not-found" },
      { status: "refused", reason: "failed" },
    ])
      expect(
        parseHostRoomMessage({ type: "synap:room:state", v: 1, state })
      ).toEqual({
        ok: true,
        message: { type: "synap:room:state", v: 1, state },
      });
    for (const state of [
      { status: "access", access: "admin" },
      { status: "access", access: "read", reason: "because" },
      { status: "refused" },
      { status: "gone" },
      null,
    ])
      expect(
        violation(
          parseHostRoomMessage({ type: "synap:room:state", v: 1, state })
        ),
        JSON.stringify(state)
      ).toBe(true);
  });

  it("updates and awareness are bytes; a frame-only type is a violation", () => {
    expect(
      parseHostRoomMessage({
        type: "synap:room:awareness",
        v: 1,
        update: bytes(3),
      })
    ).toMatchObject({ ok: true, message: { type: "synap:room:awareness" } });
    expect(
      parseHostRoomMessage({
        type: "synap:room:update",
        v: 1,
        update: bytes(3),
      })
    ).toMatchObject({ ok: true, message: { type: "synap:room:update" } });
    expect(
      violation(
        parseHostRoomMessage({ type: "synap:room:update", v: 1, update: "x" })
      )
    ).toBe(true);
    expect(
      violation(parseHostRoomMessage({ type: "synap:room:open", v: 1 }))
    ).toBe(true);
    expect(
      parseHostRoomMessage({ type: "synap:theme", theme: "dark" })
    ).toBeNull();
  });
});

describe("the presence rate", () => {
  it("allows 20 a second, refuses the 21st, and allows again a second later", () => {
    const gate = createFrameRoomPresenceGate();
    const t0 = 1_000_000;
    for (let i = 0; i < FRAME_ROOM_MAX_PRESENCE_PER_SECOND; i += 1)
      expect(gate.allow(t0 + i)).toBe(true);
    expect(gate.allow(t0 + 500)).toBe(false);
    expect(gate.allow(t0 + 1000)).toBe(true);
  });
});
