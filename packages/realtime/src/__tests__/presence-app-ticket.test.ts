/**
 * The `/presence` admission (`presence-auth.ts`) for a pod APP's presence
 * ticket (0552; founder, 20 Dec 2026, the room package, plan 958051ce): an
 * app's room hears ONE conversation, as the connection key that asked.
 *
 * Rows, each ruling out a wrong outcome:
 *  - an app's ticket is admitted with its key and channel on the principal
 *    (`appTicket`), its channel's room checked at the gate AS that principal,
 *    and it is never sent to Kratos (rules out "an app ticket is a session's
 *    ticket");
 *  - its socket joins that channel's room and NOT its person's own `user:`
 *    room (`selfRoomsOf`); a session socket joins its own room (CONTROL)
 *    (rules out "an app hears every conversation of its person");
 *  - a channel the gate refuses: the handshake is refused (rules out "a
 *    socket connected deaf, or in a room it may not read");
 *  - a handshake naming a workspace or a view: refused, the ticket unspent;
 *  - it opens once, and only under its own person's id;
 *  - server.ts joins `selfRoomsOf` and holds the socket to the key
 *    (`trackTicketSocket`), read as source (it starts a server on import).
 *
 * The room gate's rule for such a principal runs on PGlite in
 * `room-authz.pglite.test.ts`; the ticket store in
 * `packages/database/src/realtime-room-tickets.pglite.test.ts`.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { databaseMock } from "@synap/database/testing";

const U = "user-u";
const OTHER = "user-other";
const W = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const CH = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const KEY = "kkkkkkkk-kkkk-4kkk-8kkk-kkkkkkkkkkkk";

const mocks = vi.hoisted(() => {
  // `@synap/database` validates its config on import (`databaseMock` imports
  // the real module): a run with no DATABASE_URL (the devbox gate) would fail
  // at load. Nothing here connects: the store and the gate are mocked.
  process.env.DATABASE_URL ??= "postgresql://test:test@localhost:5432/test";
  return {
    byToken: vi.fn(),
    byCookie: vi.fn(),
    canJoin: vi.fn(),
    tickets: new Map<
      string,
      { userId: string; channelId: string; consumed: boolean }
    >(),
  };
});

vi.mock("@synap/auth", () => ({
  getKratosSessionByToken: mocks.byToken,
  getKratosSessionByCookie: mocks.byCookie,
}));
vi.mock("@synap/database", (importOriginal) =>
  databaseMock(importOriginal, { db: {} })
);
vi.mock("@synap/database/person-devices", () => ({
  isPersonDeviceToken: () => false,
  resolvePersonDeviceSession: async () => null,
}));
vi.mock("@synap/database/realtime-room-tickets", () => ({
  isRoomTicket: (raw: unknown) =>
    typeof raw === "string" && raw.startsWith("synap_rt_") && raw.length > 9,
  isPresenceTicket: (raw: unknown) =>
    typeof raw === "string" && raw.startsWith("synap_pt_") && raw.length > 9,
  peekRoomTicket: async () => null,
  // The store's claim for an app's ticket: its key, channel, the key's user
  // and binding (`realtime-room-tickets.ts`).
  claimPresenceTicket: async (_db: unknown, raw: string) => {
    const t = mocks.tickets.get(raw);
    if (!t || t.consumed) return null;
    t.consumed = true;
    return {
      userId: t.userId,
      apiKeyId: KEY,
      channelId: t.channelId,
      keyUserId: t.userId,
      keyWorkspaceId: null,
    };
  },
}));
vi.mock("../vendor/document-access.js", () => ({}));
vi.mock("../vendor/access-door.js", () => ({
  canJoinRoom: vi.fn(async () => true),
  canRead: vi.fn(async () => true),
  userPrincipal: (userId: string) => ({ userId }),
}));
vi.mock("../room-authz.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  canPrincipalJoinRoom: mocks.canJoin,
}));
vi.mock("../api-key-auth.js", () => ({ validateRealtimeApiKey: vi.fn() }));

import { admitPresenceHandshake, selfRoomsOf } from "../presence-auth.js";

let seq = 0;
function appTicket(userId = U, channelId = CH): string {
  const raw = `synap_pt_${String(++seq).padStart(43, "a")}`;
  mocks.tickets.set(raw, { userId, channelId, consumed: false });
  return raw;
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.byToken.mockImplementation(async (token: string) =>
    token === "tok-u" ? { active: true, identity: { id: U } } : null
  );
  mocks.byCookie.mockResolvedValue(null);
  // The door admits the ticket's channel (and the person's workspace).
  mocks.canJoin.mockImplementation(
    async (room: string) =>
      room === `channel:${CH}` || room === `workspace:${W}`
  );
});

describe("a pod app's presence ticket opens ONE channel's room, as its key", () => {
  it("is admitted with its key and channel on the principal, the channel judged as that principal, never sent to Kratos", async () => {
    const raw = appTicket();
    const r = await admitPresenceHandshake({ userId: U, token: raw });
    if (!r.ok) throw new Error(r.error);
    const grant = {
      apiKeyId: KEY,
      channelId: CH,
      keyUserId: U,
      keyWorkspaceId: null,
    };
    expect(r.principal).toEqual({
      kind: "user",
      userId: U,
      selfRoomOnly: true,
      appTicket: grant,
    });
    expect(r.appTicket).toEqual(grant);
    expect(r).not.toHaveProperty("sessionTicket");
    expect(mocks.canJoin).toHaveBeenCalledWith(`channel:${CH}`, r.principal);
    expect(mocks.byToken).not.toHaveBeenCalled();
    expect(mocks.tickets.get(raw)!.consumed).toBe(true);
  });

  it("its socket joins that channel's room and not its person's own room; a session socket joins its own (CONTROL)", async () => {
    const r = await admitPresenceHandshake({ userId: U, token: appTicket() });
    if (!r.ok) throw new Error(r.error);
    expect(selfRoomsOf(r.principal)).toEqual([`channel:${CH}`]);
    const plain = await admitPresenceHandshake({ userId: U, token: "tok-u" });
    if (!plain.ok) throw new Error(plain.error);
    expect(selfRoomsOf(plain.principal)).toEqual([`user:${U}`]);
  });

  it("a channel the gate refuses: the handshake is refused", async () => {
    const r = await admitPresenceHandshake({
      userId: U,
      token: appTicket(U, "dddddddd-dddd-4ddd-8ddd-dddddddddddd"),
    });
    expect(r.ok).toBe(false);
  });

  it("refuses a handshake naming a workspace or a view, without spending the ticket", async () => {
    const raw = appTicket();
    for (const extra of [{ workspaceId: W }, { viewId: "view-1" }]) {
      const r = await admitPresenceHandshake({
        userId: U,
        token: raw,
        ...extra,
      });
      expect(r.ok, JSON.stringify(extra)).toBe(false);
      expect(mocks.tickets.get(raw)!.consumed).toBe(false);
    }
  });

  it("opens once, and only under its own person's id", async () => {
    const raw = appTicket();
    expect((await admitPresenceHandshake({ userId: U, token: raw })).ok).toBe(
      true
    );
    expect((await admitPresenceHandshake({ userId: U, token: raw })).ok).toBe(
      false
    );
    expect(
      (await admitPresenceHandshake({ userId: OTHER, token: appTicket(U) })).ok
    ).toBe(false);
  });

  it("server.ts joins the principal's own rooms through selfRoomsOf and holds an app ticket's socket to its key", () => {
    const src = readFileSync(
      join(dirname(fileURLToPath(import.meta.url)), "..", "server.ts"),
      "utf8"
    );
    expect(src).toMatch(
      /for \(const room of selfRoomsOf\(principal\)\) socket\.join\(room\)/
    );
    expect(src).not.toMatch(/socket\.join\(`user:\$\{userId\}`\)/);
    expect(src).toMatch(
      /trackTicketSocket\(socket, admitted\.appTicket\.apiKeyId\)/
    );
  });
});
