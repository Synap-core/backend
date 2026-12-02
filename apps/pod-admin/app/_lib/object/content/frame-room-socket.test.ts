/**
 * The page's connection to a live room (`frame-room-socket.ts`), on a fake
 * provider: the ticket is asked for the PAGE's document; the room is the one
 * the pod named for it (any other is refused); every connect carries a fresh
 * ticket; and each way the room can fail ends in the right word.
 */
import { describe, expect, it, vi } from "vitest";

vi.mock("../../../../lib/trpc", () => ({ trpc: {}, POD_URL: "" }));

import * as Y from "yjs";
import { Awareness } from "y-protocols/awareness";
import type { FrameRoomRefusal } from "@synap-core/types/cell-bridge";
import {
  isRoomOf,
  roomRetryDelay,
  roomWriteBackThrough,
  socketRoomConnection,
  ticketRefusal,
  type RoomProviderLike,
} from "./frame-room-socket";
import { createLoadingRoomGate, roomTargetFor } from "./use-frame-room";
import type { FrameRoomRelay } from "./frame-room-relay";

const PAGE_DOC = "11111111-1111-4111-8111-111111111111";
const CELL = "cell:synap:document";

const flush = () => new Promise((r) => setTimeout(r, 0));

function fakeProvider() {
  const socketHandlers = new Map<string, ((...a: unknown[]) => void)[]>();
  const handlers = new Map<string, ((...a: unknown[]) => void)[]>();
  const add = (
    map: Map<string, ((...a: unknown[]) => void)[]>,
    e: string,
    l: (...a: unknown[]) => void
  ) => map.set(e, [...(map.get(e) ?? []), l]);
  let connects = 0;
  let destroyed = 0;
  const provider: RoomProviderLike & {
    active: boolean;
    fireSocket(e: string, ...a: unknown[]): void;
    fire(e: string, ...a: unknown[]): void;
    connects(): number;
    destroyed(): number;
  } = {
    active: true,
    socket: {
      on: (e, l) => add(socketHandlers, e, l),
      get active() {
        return provider.active;
      },
    },
    on: (e, l) => add(handlers, e, l),
    connect: () => void (connects += 1),
    destroy: () => void (destroyed += 1),
    fireSocket: (e, ...a) => socketHandlers.get(e)?.forEach((l) => l(...a)),
    fire: (e, ...a) => handlers.get(e)?.forEach((l) => l(...a)),
    connects: () => connects,
    destroyed: () => destroyed,
  };
  return provider;
}

function setup(
  answers: Array<unknown | { throw: unknown }>,
  editorSchema?: number
) {
  const asked: unknown[] = [];
  const created: { url: string; room: string }[] = [];
  const access: unknown[] = [];
  const refused: FrameRoomRefusal[] = [];
  let offline = 0;
  let synced = 0;
  const timers: (() => void)[] = [];
  const provider = fakeProvider();
  let auth: ((cb: (d: Record<string, unknown>) => void) => void) | null = null;
  const open = socketRoomConnection({
    url: "https://pod.example",
    documentId: PAGE_DOC,
    forCell: CELL,
    ...(editorSchema !== undefined ? { editorSchema } : {}),
    askTicket: async (input) => {
      asked.push(input);
      const next = answers.shift();
      if (next && typeof next === "object" && "throw" in next)
        throw (next as { throw: unknown }).throw;
      return next;
    },
    createProvider: (args) => {
      created.push({ url: args.url, room: args.room });
      auth = args.auth;
      return provider;
    },
    setTimer: (fn) => {
      timers.push(fn);
      return timers.length;
    },
    clearTimer: () => {},
  });
  const connection = open({
    doc: new Y.Doc(),
    awareness: new Awareness(new Y.Doc()),
    events: {
      access: (v) => access.push(v),
      synced: () => void (synced += 1),
      offline: () => void (offline += 1),
      refused: (r) => refused.push(r),
    },
  });
  return {
    connection,
    provider,
    asked,
    created,
    access,
    refused,
    timers,
    offline: () => offline,
    synced: () => synced,
    handshake: () =>
      new Promise<Record<string, unknown>>((resolve) => auth!(resolve)),
  };
}

const ticket = (n: number, room = PAGE_DOC) => ({
  ticket: `t${n}`,
  userId: "u1",
  documentId: PAGE_DOC,
  room,
  access: "edit",
  expiresAt: "2026-12-01T00:00:00.000Z",
});

describe("socketRoomConnection", () => {
  it("asks the ticket for the page's document and opens the room the pod named", async () => {
    const t = setup([ticket(1, `whiteboard-${PAGE_DOC}`), ticket(2)], 4);
    await flush();
    expect(t.asked).toEqual([{ documentId: PAGE_DOC, forCell: CELL }]);
    expect(t.created).toEqual([
      { url: "https://pod.example", room: `whiteboard-${PAGE_DOC}` },
    ]);
    expect(t.provider.connects()).toBe(1);
    // The first connect uses that ticket; every later one asks a fresh one.
    expect(await t.handshake()).toEqual({
      userId: "u1",
      token: "t1",
      editorSchema: 4,
    });
    expect(await t.handshake()).toEqual({
      userId: "u1",
      token: "t2",
      editorSchema: 4,
    });
    expect(t.asked).toHaveLength(2);
  });

  it("refuses a ticket for another room, opening nothing", async () => {
    const t = setup([ticket(1, "22222222-2222-4222-8222-222222222222")]);
    await flush();
    expect(t.created).toEqual([]);
    expect(t.refused).toEqual(["failed"]);
  });

  it("passes the server's verdict, its sync, and a drop", async () => {
    const t = setup([ticket(1)]);
    await flush();
    t.provider.fireSocket("yjs-access", {
      access: "read",
      reason: "load-failed",
    });
    t.provider.fire("sync", true);
    t.provider.fire("status", { status: "disconnected" });
    expect(t.access).toEqual([{ access: "read", reason: "load-failed" }]);
    expect(t.synced()).toBe(1);
    expect(t.offline()).toBe(1);
  });

  it("a refused ticket ends the room with the pod's reason", async () => {
    const missing = setup([{ throw: { data: { code: "NOT_FOUND" } } }]);
    await flush();
    expect(missing.refused).toEqual(["not-found"]);
    const forbidden = setup([{ throw: { data: { code: "FORBIDDEN" } } }]);
    await flush();
    expect(forbidden.refused).toEqual(["unauthorized"]);
  });

  it("a busy pod is tried again later, offline meanwhile", async () => {
    const t = setup([
      { throw: { data: { code: "INTERNAL_SERVER_ERROR", httpStatus: 500 } } },
      ticket(1),
    ]);
    await flush();
    expect(t.offline()).toBe(1);
    expect(t.refused).toEqual([]);
    expect(t.timers).toHaveLength(1);
    t.timers[0]!();
    await flush();
    expect(t.created).toHaveLength(1);
  });

  it("the pod refusing the handshake ends it as unauthorized; a server close too", async () => {
    const t = setup([ticket(1)]);
    await flush();
    t.provider.active = false;
    t.provider.fireSocket("connect_error", new Error("Unauthorized"));
    expect(t.refused).toEqual(["unauthorized"]);

    const u = setup([ticket(1)]);
    await flush();
    u.provider.fireSocket("disconnect", "io server disconnect");
    expect(u.refused).toEqual(["unauthorized"]);
  });

  it("a transport failure is offline, not refused", async () => {
    const t = setup([ticket(1)]);
    await flush();
    t.provider.fireSocket("connect_error", new Error("websocket error"));
    expect(t.offline()).toBe(1);
    expect(t.refused).toEqual([]);
  });

  it("destroy leaves the room", async () => {
    const t = setup([ticket(1)]);
    await flush();
    t.connection.destroy();
    expect(t.provider.destroyed()).toBe(1);
  });
});

describe("the room's small rules", () => {
  it("a document has two room names, and only those", () => {
    expect(isRoomOf(PAGE_DOC, PAGE_DOC)).toBe(true);
    expect(isRoomOf(`whiteboard-${PAGE_DOC}`, PAGE_DOC)).toBe(true);
    expect(isRoomOf("whiteboard-other", PAGE_DOC)).toBe(false);
  });

  it("ticket refusals map to the frame's words", () => {
    expect(ticketRefusal({ data: { code: "NOT_FOUND" } })).toBe("not-found");
    expect(ticketRefusal({ data: { code: "FORBIDDEN" } })).toBe("unauthorized");
    expect(ticketRefusal({ data: { code: "BAD_REQUEST" } })).toBe("failed");
  });

  it("retries pause longer each time, at most 30 s", () => {
    expect(roomRetryDelay(0)).toBe(1000);
    expect(roomRetryDelay(2)).toBe(4000);
    expect(roomRetryDelay(20)).toBe(30_000);
  });

  it("the write-back saves the page's document, collab, and names a conflict", async () => {
    const calls: unknown[] = [];
    const ok = roomWriteBackThrough(PAGE_DOC, async (input) => {
      calls.push(input);
      return { revision: 8 };
    });
    expect(await ok({ markdown: "# x", baseRevision: 7 })).toEqual({
      ok: true,
      revision: 8,
    });
    expect(calls).toEqual([
      {
        documentId: PAGE_DOC,
        delta: [{ content: "# x" }],
        baseRevision: 7,
        collab: true,
      },
    ]);
    const conflict = roomWriteBackThrough(PAGE_DOC, async () => {
      throw { data: { code: "CONFLICT" } };
    });
    expect(await conflict({ markdown: "", baseRevision: 1 })).toEqual({
      ok: false,
      refused: "conflict",
    });
    const odd = roomWriteBackThrough(PAGE_DOC, async () => ({}));
    expect(await odd({ markdown: "", baseRevision: 1 })).toEqual({
      ok: false,
      refused: "failed",
    });
  });

  it("a cell gets a room only when it declares document.room and the page shows a document", () => {
    const declared = {
      writes: [{ op: "document.room" }],
      defaultConfig: { editorSchema: 4 },
    };
    expect(roomTargetFor(declared, CELL, PAGE_DOC)).toEqual({
      documentId: PAGE_DOC,
      forCell: CELL,
      editorSchema: 4,
    });
    expect(roomTargetFor(declared, CELL, null)).toBeNull();
    expect(roomTargetFor({ writes: [] }, CELL, PAGE_DOC)).toBeNull();
    expect(
      roomTargetFor(
        {
          writes: [{ op: "document.room" }],
          defaultConfig: { editorSchema: "4" },
        },
        CELL,
        PAGE_DOC
      )
    ).toEqual({ documentId: PAGE_DOC, forCell: CELL });
  });

  it("room messages wait for the relay to load, in order, and too many end it", () => {
    let overflow = 0;
    const gate = createLoadingRoomGate({
      max: 2,
      onOverflow: () => (overflow += 1),
    });
    const open = { type: "synap:room:open", v: 1, clientId: 1 };
    const close = { type: "synap:room:close", v: 1 };
    expect(gate.receive({ type: "synap:query" })).toBe(false);
    expect(gate.receive(open)).toBe(true);
    expect(gate.receive(close)).toBe(true);
    const got: unknown[] = [];
    const relay: FrameRoomRelay = {
      receive: (d) => (got.push(d), true),
      setUser: () => {},
      destroy: () => {},
    };
    gate.attach(relay);
    expect(got).toEqual([open, close]);

    const full = createLoadingRoomGate({
      max: 1,
      onOverflow: () => (overflow += 1),
    });
    full.receive(open);
    full.receive(close);
    expect(overflow).toBe(1);
  });
});
