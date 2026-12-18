/**
 * The `/presence` admission (`presence-auth.ts`) for a PRESENCE ticket (0488,
 * decision 9e1e17fb): pod admin's signed-in session hears its person's own
 * `user:<id>` room and nothing else.
 *
 * Rows, each ruling out a wrong outcome:
 *  - a presence ticket is admitted with its own room only (`selfRoomOnly`)
 *    and handed to the ticket sweep by the Kratos session it recorded; it is
 *    never sent to Kratos (rules out "a ticket is a session token");
 *  - a handshake naming a workspace or a view is refused, EVEN one the person
 *    may join, and the ticket is not spent (rules out "the room gate decides
 *    for a presence ticket as for a session");
 *  - every `join-room` of such a socket goes to the room gate, which holds
 *    the ticket's rule for every caller (`room-authz-self-room.test.ts`: its
 *    own room, a channel room the door admits, nothing else); a session
 *    socket's `join-room` goes to the same gate (CONTROL);
 *  - a room ticket stays refused on `/presence`, unspent;
 *  - a presence ticket opens once, and only under its own person's id.
 *
 * The ticket store is a table here with the store's rules (claim: a presence
 * row, unclaimed, unexpired); the store itself runs on PGlite in
 * `packages/database/src/realtime-room-tickets.pglite.test.ts`. The `/yjs`
 * refusal of a presence ticket is in `yjs-room-auth.test.ts`; the presence
 * sweep's exemption in `presence-sweep.test.ts`; the room gate's self-room
 * rule in `room-authz-self-room.test.ts`.
 *
 * MAX AGE: a presence ticket's socket is closed by the server once it is
 * `PRESENCE_TICKET_SOCKET_MAX_AGE_MS` old (a sign-out elsewhere is not seen by
 * the sweep; the client must then ask a fresh ticket, which a signed-out
 * session cannot get), and a socket gone earlier clears its timer.
 *
 * server.ts's wiring (it starts a server on import) is read as source only:
 * the middleware calls `admitPresenceHandshake` and
 * `trackPresenceTicketSocket`, `join-room` calls `mayJoinPresenceRoom`.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { databaseMock } from "@synap/database/testing";

const U = "user-u";
const OTHER = "user-other";
const W = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

const mocks = vi.hoisted(() => ({
  byToken: vi.fn(),
  byCookie: vi.fn(),
  canJoin: vi.fn(),
  validateKey: vi.fn(),
  tickets: new Map<
    string,
    {
      userId: string;
      kind: "room" | "presence";
      kratosSessionId: string;
      expiresAt: number;
      consumed: boolean;
    }
  >(),
}));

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
vi.mock("@synap/database/realtime-room-tickets", () => {
  const live = (raw: string) => {
    const t = mocks.tickets.get(raw);
    return t && !t.consumed && t.expiresAt > Date.now() ? t : null;
  };
  return {
    isRoomTicket: (raw: unknown) =>
      typeof raw === "string" && raw.startsWith("synap_rt_") && raw.length > 9,
    isPresenceTicket: (raw: unknown) =>
      typeof raw === "string" && raw.startsWith("synap_pt_") && raw.length > 9,
    peekRoomTicket: async (_db: unknown, raw: string) => {
      const t = live(raw);
      return t && t.kind === "room"
        ? { userId: t.userId, documentId: "doc", access: "read" }
        : null;
    },
    claimPresenceTicket: async (_db: unknown, raw: string) => {
      const t = live(raw);
      if (!t || t.kind !== "presence") return null;
      t.consumed = true;
      return {
        userId: t.userId,
        kratosSessionId: t.kratosSessionId,
        sessionExpiresAt: new Date(t.expiresAt + 3_600_000),
      };
    },
  };
});
vi.mock("../room-authz.js", () => ({ canPrincipalJoinRoom: mocks.canJoin }));
vi.mock("../api-key-auth.js", () => ({
  validateRealtimeApiKey: mocks.validateKey,
}));

import {
  admitPresenceHandshake,
  mayJoinPresenceRoom,
} from "../presence-auth.js";
import {
  PRESENCE_TICKET_SOCKET_MAX_AGE_MS,
  trackPresenceTicketSocket,
  trackedTicketConnections,
} from "../ticket-sockets.js";

let seq = 0;
function ticket(kind: "room" | "presence", userId = U): string {
  const raw = `${kind === "presence" ? "synap_pt_" : "synap_rt_"}${String(++seq).padStart(43, "x")}`;
  mocks.tickets.set(raw, {
    userId,
    kind,
    kratosSessionId: `ks-${seq}`,
    expiresAt: Date.now() + 60_000,
    consumed: false,
  });
  return raw;
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.byToken.mockImplementation(async (token: string) =>
    token === "tok-u" ? { active: true, identity: { id: U } } : null
  );
  mocks.byCookie.mockResolvedValue(null);
  // The person may join the workspace: a refusal below is the ticket's rule.
  mocks.canJoin.mockImplementation(
    async (room: string) => room === `workspace:${W}`
  );
});

describe("a presence ticket opens its person's own /presence room only", () => {
  it("is admitted with its own room only, held to the session it recorded", async () => {
    const raw = ticket("presence");
    const r = await admitPresenceHandshake({ userId: U, token: raw });
    expect(r).toMatchObject({
      ok: true,
      principal: { kind: "user", userId: U, selfRoomOnly: true },
      sessionTicket: {
        sessionId: mocks.tickets.get(raw)!.kratosSessionId,
        userId: U,
      },
    });
    expect(mocks.tickets.get(raw)!.consumed).toBe(true);
    expect(mocks.byToken).not.toHaveBeenCalled();
    expect(mocks.canJoin).not.toHaveBeenCalled();
  });

  it("refuses a handshake naming a workspace or a view, even one the person may join, without spending the ticket", async () => {
    const raw = ticket("presence");
    for (const extra of [{ workspaceId: W }, { viewId: "view-1" }]) {
      const r = await admitPresenceHandshake({
        userId: U,
        token: raw,
        ...extra,
      });
      expect(r.ok, JSON.stringify(extra)).toBe(false);
      expect(mocks.tickets.get(raw)!.consumed).toBe(false);
    }
    // Unspent: the same ticket still opens its own room.
    expect((await admitPresenceHandshake({ userId: U, token: raw })).ok).toBe(
      true
    );
  });

  it("hands every join-room of its socket to the room gate (which holds the ticket's rule); a session socket's goes to the same gate", async () => {
    const r = await admitPresenceHandshake({
      userId: U,
      token: ticket("presence"),
    });
    if (!r.ok) throw new Error(r.error);
    // The gate's verdict is the answer, for the ticket's principal as is:
    // the room gate (not mocked in room-authz-self-room.test.ts) refuses a
    // workspace for it and sends a channel to the door.
    mocks.canJoin.mockImplementation(
      async (room: string) => room === "channel:c1"
    );
    for (const room of [`workspace:${W}`, "channel:c1", "channel:c2"]) {
      expect(await mayJoinPresenceRoom(room, r.principal), room).toBe(
        room === "channel:c1"
      );
      expect(mocks.canJoin).toHaveBeenLastCalledWith(room, r.principal);
    }
    mocks.canJoin.mockImplementation(
      async (room: string) => room === `workspace:${W}`
    );
    mocks.canJoin.mockClear();
    // CONTROL: a Kratos session's socket asks the gate, which admits it.
    const plain = await admitPresenceHandshake({ userId: U, token: "tok-u" });
    if (!plain.ok) throw new Error(plain.error);
    expect(plain.principal).toEqual({ kind: "user", userId: U });
    expect(plain).not.toHaveProperty("sessionTicket");
    expect(await mayJoinPresenceRoom(`workspace:${W}`, plain.principal)).toBe(
      true
    );
    expect(mocks.canJoin).toHaveBeenCalledWith(
      `workspace:${W}`,
      plain.principal
    );
  });

  it("CONTROL: a Kratos session's handshake workspace passes the room gate", async () => {
    const r = await admitPresenceHandshake({
      userId: U,
      token: "tok-u",
      workspaceId: W,
    });
    expect(r.ok).toBe(true);
    expect(mocks.canJoin).toHaveBeenCalledWith(`workspace:${W}`, {
      kind: "user",
      userId: U,
    });
  });

  it("is spent once", async () => {
    const raw = ticket("presence");
    expect((await admitPresenceHandshake({ userId: U, token: raw })).ok).toBe(
      true
    );
    expect((await admitPresenceHandshake({ userId: U, token: raw })).ok).toBe(
      false
    );
  });

  it("refuses it under another person's id", async () => {
    const r = await admitPresenceHandshake({
      userId: OTHER,
      token: ticket("presence", U),
    });
    expect(r.ok).toBe(false);
  });
});

describe("a room ticket stays refused on /presence", () => {
  it("is refused, unspent, and never sent to Kratos", async () => {
    const raw = ticket("room");
    const r = await admitPresenceHandshake({ userId: U, token: raw });
    expect(r.ok).toBe(false);
    expect(mocks.tickets.get(raw)!.consumed).toBe(false);
    expect(mocks.byToken).not.toHaveBeenCalled();
  });
});

describe("a presence ticket's socket has a max age", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  /** A socket the server can close; `disconnect` fires its own event. */
  function fakeSocket() {
    const onDisconnect: Array<() => void> = [];
    const socket = {
      disconnect: vi.fn(() => {
        for (const l of onDisconnect.splice(0)) l();
      }),
      once: (_event: "disconnect", l: () => void) => {
        onDisconnect.push(l);
      },
    };
    return socket;
  }
  const holder = (sessionId: string) => ({
    sessionId,
    userId: U,
    // A session that lives for days: only the max age closes the socket.
    expiresAt: new Date(Date.now() + 7 * 86_400_000),
  });

  it("is closed by the server at its max age (10 minutes), not before", () => {
    expect(PRESENCE_TICKET_SOCKET_MAX_AGE_MS).toBe(10 * 60_000);
    const socket = fakeSocket();
    trackPresenceTicketSocket(socket, holder("ks-age"));
    expect(trackedTicketConnections()).toContain("session:ks-age");
    vi.advanceTimersByTime(PRESENCE_TICKET_SOCKET_MAX_AGE_MS - 1);
    expect(socket.disconnect).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(socket.disconnect).toHaveBeenCalledWith(true);
    // Forgotten by the ticket sweep once gone.
    expect(trackedTicketConnections()).not.toContain("session:ks-age");
  });

  it("a socket gone earlier clears its timer", () => {
    const socket = fakeSocket();
    trackPresenceTicketSocket(socket, holder("ks-early"));
    socket.disconnect();
    expect(socket.disconnect).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(PRESENCE_TICKET_SOCKET_MAX_AGE_MS * 2);
    expect(socket.disconnect).toHaveBeenCalledTimes(1);
  });

  it("server.ts holds every presence-ticket socket to that max age", () => {
    const src = readFileSync(
      join(dirname(fileURLToPath(import.meta.url)), "..", "server.ts"),
      "utf8"
    );
    expect(src).toMatch(
      /trackPresenceTicketSocket\(socket, admitted\.sessionTicket\)/
    );
    expect(src).not.toMatch(/trackSessionTicketSocket\(socket, admitted/);
  });
});
