/**
 * Open `/yjs` sockets follow their person's access while they stay open.
 * The write paths of a lowered socket are driven through the real y-socket.io
 * hooks in `yjs-room-auth.test.ts`.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { readFileSync } from "fs";
import { dirname, join } from "path";
import { fileURLToPath } from "url";

const verifyHandshakeUser = vi.fn();
const authorizeRoomAccess = vi.fn();
vi.mock("../session-auth.js", () => ({
  verifyHandshakeUser: (a: unknown) => verifyHandshakeUser(a),
}));
vi.mock("../api-key-auth.js", () => ({ validateRealtimeApiKey: vi.fn() }));
vi.mock("../room-authz.js", () => ({ decidePrincipalJoinRoom: vi.fn() }));
vi.mock("../yjs-server.js", () => ({
  authorizeRoomAccess: (r: unknown, u: unknown) => authorizeRoomAccess(r, u),
}));

import {
  startYjsSweep,
  sweepYjsSockets,
  type SweptYjsSocket,
} from "../yjs-sweep.js";

function socket(
  userId: string,
  { session = true, access = "edit" as "edit" | "read", room = "doc-1" } = {}
) {
  return {
    id: `sock-${userId}`,
    nsp: { name: `/yjs|${room}` },
    handshake: { auth: { userId, token: `tok-${userId}` } },
    data: {
      yjsAccess: access,
      yjsAdmission: { userId, session },
    } as SweptYjsSocket["data"],
    emit: vi.fn(),
    disconnect: vi.fn(),
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  verifyHandshakeUser.mockImplementation(async (a: { userId: string }) => ({
    ok: true,
    userId: a.userId,
  }));
  authorizeRoomAccess.mockResolvedValue("edit");
});
afterEach(() => vi.useRealTimers());

describe("sweepYjsSockets", () => {
  it("disconnects a person the room no longer admits, and only that person", async () => {
    authorizeRoomAccess.mockImplementation(async (_r, u) =>
      u === "gone" ? "none" : "edit"
    );
    const gone = socket("gone");
    const stays = socket("stays");
    await sweepYjsSockets([gone, stays]);
    expect(gone.disconnect).toHaveBeenCalledWith(true);
    expect(stays.disconnect).not.toHaveBeenCalled();
    expect(stays.data.yjsAccess).toBe("edit");
    expect(authorizeRoomAccess).toHaveBeenCalledWith("doc-1", "gone");
  });

  it("lowers edit to read in place and tells the client", async () => {
    authorizeRoomAccess.mockResolvedValue("read");
    const s = socket("u1");
    await sweepYjsSockets([s]);
    expect(s.data.yjsAccess).toBe("read");
    expect(s.emit).toHaveBeenCalledWith("yjs-access", { access: "read" });
    expect(s.disconnect).not.toHaveBeenCalled();
  });

  it("never raises read to edit", async () => {
    const s = socket("u1", { access: "read" });
    await sweepYjsSockets([s]);
    expect(s.data.yjsAccess).toBe("read");
    expect(s.emit).not.toHaveBeenCalled();
  });

  it("disconnects a socket whose session ended", async () => {
    verifyHandshakeUser.mockResolvedValue({ ok: false, error: "invalid" });
    const s = socket("u1");
    await sweepYjsSockets([s]);
    expect(s.disconnect).toHaveBeenCalledWith(true);
  });

  it("changes nothing when the access read fails", async () => {
    authorizeRoomAccess.mockRejectedValue(new Error("connection terminated"));
    const s = socket("u1");
    await sweepYjsSockets([s]);
    expect(s.disconnect).not.toHaveBeenCalled();
    expect(s.data.yjsAccess).toBe("edit");
  });

  it("changes nothing when the session check could not run", async () => {
    verifyHandshakeUser.mockResolvedValue({
      ok: false,
      error: "unavailable",
      unavailable: true,
    });
    authorizeRoomAccess.mockResolvedValue("none");
    const s = socket("u1");
    await sweepYjsSockets([s]);
    expect(s.disconnect).not.toHaveBeenCalled();
  });

  it("reads once per person and room, however many sockets", async () => {
    await sweepYjsSockets([
      socket("u1"),
      socket("u1"),
      socket("u1", { room: "doc-2" }),
      socket("u2"),
    ]);
    expect(authorizeRoomAccess).toHaveBeenCalledTimes(3);
    expect(verifyHandshakeUser).toHaveBeenCalledTimes(2);
  });

  it("a ticket or device socket is not re-authenticated, its room access is", async () => {
    authorizeRoomAccess.mockResolvedValue("none");
    const s = socket("u1", { session: false, access: "read" });
    await sweepYjsSockets([s]);
    expect(verifyHandshakeUser).not.toHaveBeenCalled();
    expect(s.disconnect).toHaveBeenCalledWith(true);
  });

  it("leaves a socket with no recorded admission (insecure dev mode)", async () => {
    const s = socket("u1");
    s.data.yjsAdmission = undefined;
    await sweepYjsSockets([s]);
    expect(authorizeRoomAccess).not.toHaveBeenCalled();
    expect(s.disconnect).not.toHaveBeenCalled();
  });

  it("never runs two sweeps at once", async () => {
    vi.useFakeTimers();
    authorizeRoomAccess.mockReturnValue(new Promise(() => {}));
    const s = socket("u1");
    const stop = startYjsSweep(() => [s], 1000);
    await vi.advanceTimersByTimeAsync(3000);
    expect(authorizeRoomAccess).toHaveBeenCalledTimes(1);
    stop();
  });
});

describe("server.ts wiring", () => {
  it("starts the sweep over the open /yjs sockets", () => {
    const src = readFileSync(
      join(dirname(fileURLToPath(import.meta.url)), "..", "server.ts"),
      "utf8"
    );
    expect(src).toContain("startYjsSweep(() => yjsServer.openSockets());");
  });
});
