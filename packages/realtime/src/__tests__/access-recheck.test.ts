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
  verifyHandshakeUser: async (a: { userId: string }) => ({
    ok: true,
    userId: a.userId,
  }),
}));
vi.mock("../api-key-auth.js", () => ({
  validateRealtimeApiKey: async () => ({ apiKeyId: "k1" }),
}));
vi.mock("../yjs-server.js", () => ({
  authorizeRoomAccess: (room: string, userId: string) =>
    yjsAccess(room, userId),
}));

import { setupBridge } from "../bridge.js";
import { recheckAccess } from "../access-recheck.js";
import type { SweptSocket } from "../presence-sweep.js";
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
  io = new SocketIOServer(httpServer, { path: "/socket.io/" });
  setupBridge(
    io,
    httpServer,
    () => ({ documents: new Map() }),
    (who) =>
      void recheckAccess(who, {
        presence: io
          .of("/presence")
          .sockets.values() as unknown as Iterable<SweptSocket>,
        yjs,
      })
  );
  io.of("/presence").on("connection", (s) => {
    const { userId, key } = s.handshake.auth as Record<string, string>;
    s.data.principal = key
      ? { kind: "service", userId: key, ownerUserId: userId, apiKeyId: "k1" }
      : { kind: "user", userId };
    void s.join([`user:${userId}`, SPACE, "channel:c1"]);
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

  it("names a deleted space: everyone in its room is asked again", async () => {
    const ada = await open("ada");
    const ben = await open("ben");
    members.clear();
    await emit("access:lost", { workspaceId: "w1" });
    await vi.waitFor(() => {
      expect(serverSide(ada.socket)?.rooms).not.toContain(SPACE);
      expect(serverSide(ben.socket)?.rooms).not.toContain(SPACE);
    });
  });

  it("another space's changes nothing here", async () => {
    const ada = await open("ada");
    members.clear();
    await emit("access:lost", { workspaceId: "w2" });
    await emit("after", {});
    await vi.waitFor(() => expect(ada.heard).toContain("after"));
  });
});
