/**
 * Who is connecting — the ONE server-proven identity check for a USER socket,
 * shared by the `/presence` and `/yjs` namespaces.
 *
 * The handshake carries `{ userId, token }`. The client-asserted `userId` is
 * never trusted on its own: `token` is a Kratos session, validated here, and
 * the identity it resolves to must equal `userId`. The `/yjs` gate used to take
 * `userId` at its word, so anyone who knew a user id could open that user's
 * documents.
 *
 * `token` may also be a Synap app's DEVICE token (`synap_pd_…`): it is
 * resolved by the one lookup (`resolvePersonDeviceSession`)
 * and NEVER sent to Kratos. No other credential is accepted here — API keys
 * have their own socket door (`api-key-auth.ts`, service accounts only).
 *
 * On `/yjs` only (`{ roomTicket: true }`), `token` may be a ROOM TICKET
 * (`synap_rt_…`, 0438, minted for a pod app by `POST
 * /api/hub/realtime/room-ticket`, or for pod admin's session by tRPC
 * `realtime.roomTicket`, 0470):
 * its person is read here WITHOUT consuming it, because the handshake does
 * not know the room; the room gate then claims it, once, for its one document
 * (`yjs-server.ts`). Everywhere else (`/presence`, its sweep) a ticket is
 * refused and never sent to Kratos: it opens one room, nothing more.
 *
 * On `/presence` only (`{ presenceTicket: true }`), `token` may be a PRESENCE
 * ticket (`synap_pt_…`, 0488, minted for pod admin's session by tRPC
 * `realtime.presenceTicket`, decision 9e1e17fb). It is CLAIMED here, once:
 * on `/presence` the handshake knows the one room it opens (its person's own
 * `user:<id>`; `presence-auth.ts` refuses every other room for it). The
 * identity carries the Kratos session it is bound to, for the ticket sweep.
 * A pod APP's presence ticket (0552, `POST /api/hub/realtime/presence-ticket`)
 * is claimed the same way; its identity carries the connection key and the
 * ONE channel it opens (`appPresenceTicket`), never a session.
 * Everywhere else (`/yjs`, the presence sweep) it is refused and never sent
 * to Kratos.
 */
import { getKratosSessionByCookie, getKratosSessionByToken } from "@synap/auth";
import { db } from "@synap/database";
import {
  isPersonDeviceToken,
  resolvePersonDeviceSession,
} from "@synap/database/person-devices";
import {
  claimPresenceTicket,
  isPresenceTicket,
  type ClaimedAppPresenceTicket,
  isRoomTicket,
  peekRoomTicket,
  type SessionTicketHolder,
} from "@synap/database/realtime-room-tickets";

export type HandshakeIdentity =
  | {
      ok: true;
      userId: string;
      /** Set when the token was a device's: the socket lives only as long as it. */
      deviceId?: string;
      /**
       * Set when the token was a room ticket (`/yjs` only): the raw ticket,
       * which the room gate must claim for its room before admitting.
       */
      roomTicket?: string;
      /**
       * Set when the token was a presence ticket (`/presence` only), already
       * claimed: the Kratos session its socket is bound to.
       */
      presenceTicket?: SessionTicketHolder;
      /**
       * Set when the token was a pod APP's presence ticket (0552, `/presence`
       * only), already claimed: its connection key and the one channel it
       * opens.
       */
      appPresenceTicket?: Omit<ClaimedAppPresenceTicket, "userId">;
    }
  | {
      ok: false;
      error: string;
      /** The check could not run (Kratos or the DB unreachable): not a verdict. */
      unavailable?: true;
    };

export async function verifyHandshakeUser(
  auth: Record<string, unknown> | undefined,
  opts: { roomTicket?: boolean; presenceTicket?: boolean } = {}
): Promise<HandshakeIdentity> {
  const userId = typeof auth?.userId === "string" ? auth.userId : null;
  const token = typeof auth?.token === "string" ? auth.token : null;
  if (!userId) return { ok: false, error: "Realtime auth: missing userId" };
  if (!token) {
    return { ok: false, error: "Realtime auth: missing session token" };
  }

  if (isPresenceTicket(token)) {
    if (!opts.presenceTicket) {
      return {
        ok: false,
        error:
          "Realtime auth: a presence ticket opens only its person's /presence room",
      };
    }
    let claimed: Awaited<ReturnType<typeof claimPresenceTicket>>;
    try {
      claimed = await claimPresenceTicket(db, token);
    } catch {
      return {
        ok: false,
        error: "Realtime auth: session validation unavailable",
        unavailable: true,
      };
    }
    const identity = matchIdentity(
      claimed ? { identity: { id: claimed.userId }, active: true } : null,
      userId
    );
    if (!identity.ok || !claimed) return identity;
    // A pod app's ticket (0552) answers its key and channel, never a session.
    if ("apiKeyId" in claimed) {
      return {
        ...identity,
        appPresenceTicket: {
          apiKeyId: claimed.apiKeyId,
          channelId: claimed.channelId,
          keyUserId: claimed.keyUserId,
          keyWorkspaceId: claimed.keyWorkspaceId,
        },
      };
    }
    return {
      ...identity,
      presenceTicket: {
        sessionId: claimed.kratosSessionId,
        userId: claimed.userId,
        expiresAt: claimed.sessionExpiresAt,
      },
    };
  }

  if (isRoomTicket(token)) {
    if (!opts.roomTicket) {
      return {
        ok: false,
        error: "Realtime auth: a room ticket opens only its /yjs room",
      };
    }
    let ticket: Awaited<ReturnType<typeof peekRoomTicket>>;
    try {
      ticket = await peekRoomTicket(db, token);
    } catch {
      return {
        ok: false,
        error: "Realtime auth: session validation unavailable",
        unavailable: true,
      };
    }
    const identity = matchIdentity(
      ticket ? { identity: { id: ticket.userId }, active: true } : null,
      userId
    );
    return identity.ok ? { ...identity, roomTicket: token } : identity;
  }

  let session: Awaited<ReturnType<typeof getKratosSessionByToken>> | null;
  if (isPersonDeviceToken(token)) {
    let device: Awaited<ReturnType<typeof resolvePersonDeviceSession>>;
    try {
      device = await resolvePersonDeviceSession(db, token);
    } catch {
      return {
        ok: false,
        error: "Realtime auth: session validation unavailable",
        unavailable: true,
      };
    }
    const identity = matchIdentity(device, userId);
    return identity.ok && device
      ? { ...identity, deviceId: device.device.id }
      : identity;
  }
  try {
    // The browser sends the Kratos API SESSION TOKEN (X-Session-Token), so
    // validate it AS A TOKEN first. The old `/presence` code passed it to the
    // COOKIE validator (`getKratosSessionByCookie`), which does
    // `toSession({ cookie: 'ory_kratos_session='+value })` — Kratos rejected the
    // session-token as a malformed cookie → the socket NEVER connected → the AI
    // chat showed a permanent false "Offline" banner while tRPC was perfectly
    // healthy. Fall back to cookie validation for flows that pass a raw
    // ory_kratos_session value as the token (local pod / Eve's
    // raw-token-as-cookie flow).
    session = await getKratosSessionByToken(token);
    if (!session) {
      session = await getKratosSessionByCookie(token);
    }
  } catch {
    return {
      ok: false,
      error: "Realtime auth: session validation unavailable",
      unavailable: true,
    };
  }

  return matchIdentity(session, userId);
}

/** The resolved session's person, who must be the one the handshake named. */
function matchIdentity(
  session: { identity?: { id?: unknown }; active?: boolean } | null,
  userId: string
): HandshakeIdentity {
  const resolvedUserId =
    typeof session?.identity?.id === "string" ? session.identity.id : null;
  if (!resolvedUserId || session?.active === false) {
    return { ok: false, error: "Realtime auth: invalid session" };
  }
  if (resolvedUserId !== userId) {
    return { ok: false, error: "Realtime auth: user mismatch" };
  }
  return { ok: true, userId: resolvedUserId };
}
