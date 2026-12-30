/**
 * `GET /bridge/listeners`: the users a `user:<id>` push can reach, behind the
 * bridge secret. A real Socket.IO server with connection state recovery, as
 * server.ts configures it, and real clients.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { createServer, type Server } from "http";
import type { AddressInfo } from "net";
import { Server as SocketIOServer } from "socket.io";
import { io as connect, type Socket } from "socket.io-client";
import { setupBridge } from "../bridge.js";

let httpServer: Server;
let io: SocketIOServer;
let base: string;

beforeAll(async () => {
  vi.stubEnv("BRIDGE_SECRET", "s3cret");
  httpServer = createServer();
  io = new SocketIOServer(httpServer, {
    path: "/socket.io/",
    connectionStateRecovery: { maxDisconnectionDuration: 60_000 },
  });
  setupBridge(io, httpServer, () => ({ documents: new Map() }));
  io.of("/presence").on("connection", (s) => {
    s.data.desktop = s.handshake.auth.client === "desktop";
    void s.join(`user:${s.handshake.auth.userId}`);
    void s.join("workspace:w1");
  });
  await new Promise<void>((r) => httpServer.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(httpServer.address() as AddressInfo).port}`;
});

afterAll(async () => {
  vi.unstubAllEnvs();
  await io.close();
});

async function open(userId: string, client?: string): Promise<Socket> {
  const socket = connect(`${base}/presence`, {
    auth: { userId, client },
    transports: ["websocket"],
    reconnection: false,
  });
  await new Promise<void>((r) => socket.on("connect", () => r()));
  return socket;
}

const ask = (secret?: string) =>
  fetch(`${base}/bridge/listeners`, {
    headers: secret ? { "x-bridge-secret": secret } : {},
  });
const listed = async () =>
  (
    (await (await ask("s3cret")).json()) as { userIds: string[] }
  ).userIds.sort();
const gone = () =>
  vi.waitFor(() => expect(io.of("/presence").sockets.size).toBe(0));

describe("GET /bridge/listeners", () => {
  it("refuses a caller without the bridge secret", async () => {
    expect((await ask()).status).toBe(401);
    expect((await ask("wrong")).status).toBe(401);
  });

  it("lists connected and recoverable users, not ones who left", async () => {
    const leaver = await open("leaver");
    const dropped = await open("dropped");
    await vi.waitFor(async () =>
      expect(await listed()).toEqual(["dropped", "leaver"])
    );
    // A deliberate disconnect is not recoverable; a lost transport is.
    leaver.disconnect();
    dropped.io.engine.close();
    await gone();
    expect(await listed()).toEqual(["dropped"]);
  });
});

describe("GET /bridge/screens", () => {
  const screen = async (userId: string) =>
    (
      (await (
        await fetch(`${base}/bridge/screens?userId=${userId}`, {
          headers: { "x-bridge-secret": "s3cret" },
        })
      ).json()) as { screen: boolean }
    ).screen;

  it("refuses a caller without the bridge secret", async () => {
    expect((await fetch(`${base}/bridge/screens?userId=a`)).status).toBe(401);
  });

  it("is true only while that user's desktop app is connected", async () => {
    const tab = await open("ana");
    const other = await open("bo", "desktop");
    await vi.waitFor(async () => expect(await screen("bo")).toBe(true));
    // A browser tab listens but opens nothing, and another person's app is not hers.
    expect(await screen("ana")).toBe(false);
    const app = await open("ana", "desktop");
    await vi.waitFor(async () => expect(await screen("ana")).toBe(true));
    app.io.engine.close();
    // A lost transport may never come back: no longer a screen.
    await vi.waitFor(async () => expect(await screen("ana")).toBe(false));
    tab.disconnect();
    other.disconnect();
  });
});
