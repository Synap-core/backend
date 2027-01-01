/**
 * Access taken away stops the stream at once: a real Socket.IO
 * server and real clients, the pod's announcement posted to `/bridge/emit` in
 * the shape the pod sends (its `userId` is who DID it, its `subjectId` who was
 * removed; the pod's side is pinned in `@synap/api`
 * `domain-event-bridge.test.ts`).
 *
 * Stood in: the membership read (`room-authz`) and the credential reads. No
 * timer runs here, so nothing but the announcement can take anyone out.
 */
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { createServer, type Server } from "http";
import type { AddressInfo } from "net";
import { Server as SocketIOServer } from "socket.io";
import { io as connect, type Socket } from "socket.io-client";

const members = vi.hoisted(() => new Set<string>());
const yjsAccess = vi.hoisted(() => vi.fn());
vi.mock("../room-authz.js", () => ({
  decidePrincipalJoinRoom: async (
    room: string,
    p: { userId: string; ownerUserId?: string }
  ) => !room.startsWith("workspace:") || members.has(p.ownerUserId ?? p.userId),
}));
vi.mock("../session-auth.js", () => ({
  verifyHandshakeUser: async (a: { userId: string }) => {
    if (a.userId === "stuck") await new Promise(() => {});
    return { ok: true, userId: a.userId };
  },
}));
vi.mock("../api-key-auth.js", () => ({
  validateRealtimeApiKey: async () => ({ apiKeyId: "k1" }),
}));
vi.mock("../yjs-server.js", () => ({
  authorizeRoomAccess: (room: string, userId: string) =>
    yjsAccess(room, userId),
}));

import { setupBridge } from "../bridge.js";
import {
  createAccessRecheck,
  recheckRecovered,
  type StoredSessions,
} from "../access-recheck.js";
import { SWEEP_ANSWER_LIMIT_MS, type SweptSocket } from "../presence-sweep.js";
import type { SweptYjsSocket } from "../yjs-sweep.js";

const SPACE = "workspace:w1";
let httpServer: Server;
let io: SocketIOServer;
let base: string;
let yjs: SweptYjsSocket[] = [];
const clients: Socket[] = [];

beforeAll(async () => {
  vi.stubEnv("BRIDGE_SECRET", "s3cret");
  httpServer = createServer();
  io = new SocketIOServer(httpServer, {
    path: "/socket.io/",
    // As server.ts: a dropped connection may return with its rooms.
    connectionStateRecovery: { maxDisconnectionDuration: 60_000 },
  });
  setupBridge(
    io,
    httpServer,
    () => ({ documents: new Map() }),
    createAccessRecheck({
      presence: () =>
        io.of("/presence").sockets.values() as unknown as Iterable<SweptSocket>,
      yjs: () => yjs,
      stored: () => [
        (io.of("/presence").adapter as unknown as { sessions: StoredSessions })
          .sessions,
      ],
    })
  );
  io.of("/presence").on("connection", (s) => {
    const { userId, key } = s.handshake.auth as Record<string, string>;
    s.data.principal = key
      ? { kind: "service", userId: key, ownerUserId: userId, apiKeyId: "k1" }
      : { kind: "user", userId };
    void recheckRecovered(s as unknown as SweptSocket & { recovered: boolean });
    void s.join([`user:${userId}`, "channel:c1"]);
    if (members.has(userId)) void s.join(SPACE);
  });
  await new Promise<void>((r) => httpServer.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(httpServer.address() as AddressInfo).port}`;
});

afterAll(async () => {
  for (const c of clients) c.disconnect();
  vi.unstubAllEnvs();
  await io.close();
});

beforeEach(() => {
  members.clear();
  for (const id of ["ada", "ben", "admin"]) members.add(id);
  yjs = [];
  yjsAccess.mockReset();
});

async function open(userId: string, key?: string) {
  const socket = connect(`${base}/presence`, {
    auth: { userId, ...(key ? { key } : {}) },
    transports: ["websocket"],
    reconnection: false,
    forceNew: true,
  });
  clients.push(socket);
  const heard: string[] = [];
  socket.onAny((event: string) => heard.push(event));
  await new Promise<void>((r) => socket.on("connect", () => r()));
  await vi.waitFor(() => expect(serverSide(socket)?.rooms).toContain(SPACE));
  return { socket, heard };
}
const serverSide = (s: Socket) => io.of("/presence").sockets.get(s.id!);

const emit = (event: string, data: Record<string, unknown>) =>
  fetch(`${base}/bridge/emit`, {
    method: "POST",
    headers: { "x-bridge-secret": "s3cret" },
    body: JSON.stringify({ event, workspaceId: "w1", data }),
  });
/** Ada is removed by the admin, as the pod announces it. */
const removeAda = async () => {
  members.delete("ada");
  await emit("workspace:member_removed", {
    workspaceId: "w1",
    subjectId: "ada",
    userId: "admin",
  });
};

describe("a member removed from a space", () => {
  it("hears nothing more of it, on a socket still open; the others do", async () => {
    const ada = await open("ada");
    const ben = await open("ben");
    const admin = await open("admin");
    await removeAda();
    await vi.waitFor(() =>
      expect(serverSide(ada.socket)?.rooms).not.toContain(SPACE)
    );
    // Only that room: the socket and what she may still read stay.
    expect(ada.socket.connected).toBe(true);
    expect(serverSide(ada.socket)?.rooms).toContain("channel:c1");

    await emit("after", {});
    await vi.waitFor(() => {
      expect(ben.heard).toContain("after");
      expect(admin.heard).toContain("after");
    });
    expect(ada.heard).not.toContain("after");
  });

  it("an API key that reads for them leaves too", async () => {
    const key = await open("ada", "agent");
    await removeAda();
    await vi.waitFor(() =>
      expect(serverSide(key.socket)?.rooms).not.toContain(SPACE)
    );
  });

  it("their open documents are asked about too, and nobody else's", async () => {
    const doc = (userId: string) => ({
      id: `doc-${userId}`,
      nsp: { name: "/yjs|room" },
      handshake: { auth: {} },
      data: {
        yjsAccess: "edit" as const,
        yjsAdmission: { userId, session: false },
      },
      emit: vi.fn(),
      disconnect: vi.fn(),
    });
    const [ada, ben] = [doc("ada"), doc("ben")];
    yjs = [ada, ben];
    yjsAccess.mockResolvedValue("none");
    await removeAda();
    await vi.waitFor(() => expect(ada.disconnect).toHaveBeenCalledWith(true));
    expect(yjsAccess.mock.calls).toEqual([["room", "ada"]]);
    expect(ben.disconnect).not.toHaveBeenCalled();
  });

  it("an announcement that names nobody changes nothing", async () => {
    const ada = await open("ada");
    members.delete("ada");
    await emit("workspace:member_removed", { workspaceId: "w1" });
    await emit("after", {});
    await vi.waitFor(() => expect(ada.heard).toContain("after"));
  });
});

describe("access:lost", () => {
  it("names a person (a project seat taken back, an account deleted): only theirs are asked again", async () => {
    const ada = await open("ada");
    const ben = await open("ben");
    members.clear();
    await emit("access:lost", { personId: "ada" });
    await vi.waitFor(() =>
      expect(serverSide(ada.socket)?.rooms).not.toContain(SPACE)
    );
    expect(serverSide(ben.socket)?.rooms).toContain(SPACE);
  });

  it("names a deleted space: everyone is asked again", async () => {
    const ada = await open("ada");
    const ben = await open("ben");
    members.clear();
    await emit("access:lost", { workspaceId: "w1" });
    await vi.waitFor(() => {
      expect(serverSide(ada.socket)?.rooms).not.toContain(SPACE);
      expect(serverSide(ben.socket)?.rooms).not.toContain(SPACE);
    });
  });

  it("whoever may still be there stays", async () => {
    const ada = await open("ada");
    await emit("access:lost", { workspaceId: "w2" });
    await emit("after", {});
    await vi.waitFor(() => expect(ada.heard).toContain("after"));
    expect(serverSide(ada.socket)?.rooms).toContain(SPACE);
  });
});

describe("a connection that dropped just before", () => {
  /** The network goes; Socket.IO keeps the rooms for the return. */
  async function drop({ socket, heard }: Awaited<ReturnType<typeof open>>) {
    await emit("before", {});
    await vi.waitFor(() => expect(heard).toContain("before"));
    const id = socket.id!;
    socket.io.engine.close();
    await vi.waitFor(() =>
      expect(io.of("/presence").sockets.has(id)).toBe(false)
    );
  }
  const back = async ({ socket }: { socket: Socket }) => {
    socket.connect();
    await vi.waitFor(() => expect(socket.connected).toBe(true));
  };

  it("does not bring back the space to somebody removed meanwhile, nor what it said", async () => {
    const ada = await open("ada");
    const ben = await open("ben");
    await drop(ada);
    await drop(ben);
    await removeAda();
    await emit("missed", {});
    await back(ada);
    await back(ben);
    await emit("after", {});
    // CONTROL: the others get back what they missed, so recovery is on.
    await vi.waitFor(() =>
      expect(ben.heard).toEqual(expect.arrayContaining(["missed", "after"]))
    );
    expect(ben.socket.recovered).toBe(true);
    expect(ada.socket.recovered).toBe(false);
    expect(ada.heard).not.toContain("missed");
    expect(ada.heard).not.toContain("after");
  });
});

describe("a connection that comes back with its rooms", () => {
  it("is asked again about them, though nothing was announced", async () => {
    const ada = await open("ada");
    await emit("before", {});
    await vi.waitFor(() => expect(ada.heard).toContain("before"));
    const id = ada.socket.id!;
    ada.socket.io.engine.close();
    await vi.waitFor(() =>
      expect(io.of("/presence").sockets.has(id)).toBe(false)
    );
    members.delete("ada");
    ada.socket.connect();
    await vi.waitFor(() => expect(ada.socket.connected).toBe(true));
    expect(ada.socket.recovered).toBe(true);
    await vi.waitFor(() =>
      expect(serverSide(ada.socket)?.rooms).not.toContain(SPACE)
    );
  });

  it("a check that fails stays in the log", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const socket = {
      id: "s1",
      recovered: true,
      handshake: { auth: {} },
      data: {},
      rooms: new Set<string>(),
      leave: () => {},
      disconnect: () => {
        throw new Error("gone");
      },
    };
    await expect(recheckRecovered(socket)).resolves.toBeUndefined();
    expect(error).toHaveBeenCalledOnce();
    error.mockRestore();
  });
});

describe("a role that no longer allows editing", () => {
  it("lowers the open document to reading, and says so; the connection stays", async () => {
    const doc = {
      id: "doc-ada",
      nsp: { name: "/yjs|room" },
      handshake: { auth: {} },
      data: {
        yjsAccess: "edit" as "edit" | "read",
        yjsAdmission: { userId: "ada", session: false },
      },
      emit: vi.fn(),
      disconnect: vi.fn(),
    };
    yjs = [doc];
    yjsAccess.mockResolvedValue("read");
    // What the door that narrows a role sends.
    await emit("access:lost", { personId: "ada" });
    await vi.waitFor(() => expect(doc.data.yjsAccess).toBe("read"));
    expect(doc.emit).toHaveBeenCalledWith("yjs-access", { access: "read" });
    expect(doc.disconnect).not.toHaveBeenCalled();
  });
});

describe("the passes", () => {
  function fakes() {
    const timers: (() => void)[] = [];
    const rooms = new Set(["s1", "user:ada", SPACE]);
    const socket: SweptSocket = {
      id: "s1",
      handshake: { auth: { userId: "ada" } },
      data: { principal: { kind: "user", userId: "ada" } },
      rooms,
      leave: (room) => rooms.delete(room),
      disconnect: () => rooms.clear(),
    };
    const presence = vi.fn(() => [socket]);
    const recheck = createAccessRecheck({
      presence,
      yjs: () => [],
      stored: () => [],
      setTimer: (fn) => timers.push(fn),
    });
    return { timers, rooms, presence, recheck };
  }

  it("a room joined while the first was deciding is left at the second", async () => {
    const { timers, rooms, recheck } = fakes();
    members.delete("ada");
    recheck({ personId: "ada" });
    await vi.waitFor(() => expect(rooms.has(SPACE)).toBe(false));
    rooms.add(SPACE);
    timers[0]!();
    await vi.waitFor(() => expect(rooms.has(SPACE)).toBe(false));
  });

  it("ten announcements at once are two passes, not ten", async () => {
    const { presence, recheck } = fakes();
    for (let i = 0; i < 10; i++) recheck({ personId: `p${i}` });
    await new Promise((r) => setTimeout(r, 20));
    expect(presence).toHaveBeenCalledTimes(2);
  });

  it("a sign-in read that never answers does not hold up the next person", async () => {
    vi.useFakeTimers();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const at = (userId: string) => {
        const rooms = new Set([userId, `user:${userId}`, SPACE]);
        const socket: SweptSocket = {
          id: userId,
          handshake: { auth: { userId } },
          data: { principal: { kind: "user", userId } },
          rooms,
          leave: (room) => rooms.delete(room),
          disconnect: vi.fn(),
        };
        const doc = {
          id: `doc-${userId}`,
          nsp: { name: "/yjs|room" },
          handshake: { auth: { userId } },
          data: { yjsAccess: "edit", yjsAdmission: { userId, session: true } },
          emit: vi.fn(),
          disconnect: vi.fn(),
        } as unknown as SweptYjsSocket;
        return { socket, rooms, doc };
      };
      const [stuck, ada] = [at("stuck"), at("ada")];
      members.add("stuck");
      members.delete("ada");
      yjsAccess.mockResolvedValue("none");
      const recheck = createAccessRecheck({
        presence: () => [stuck.socket, ada.socket],
        yjs: () => [stuck.doc, ada.doc],
        stored: () => [],
        setTimer: () => undefined,
      });
      recheck({ personId: "stuck" });
      recheck({ personId: "ada" });
      await vi.advanceTimersByTimeAsync(SWEEP_ANSWER_LIMIT_MS - 1);
      expect(ada.rooms.has(SPACE)).toBe(true);
      // One limit for the stuck person's socket, one for their document.
      await vi.advanceTimersByTimeAsync(SWEEP_ANSWER_LIMIT_MS + 10);
      expect(ada.rooms.has(SPACE)).toBe(false);
      expect(ada.doc.disconnect).toHaveBeenCalled();
      // Not confirmed is not a refusal: the next pass asks them again.
      expect(stuck.socket.disconnect).not.toHaveBeenCalled();
    } finally {
      warn.mockRestore();
      vi.useRealTimers();
    }
  });
});
