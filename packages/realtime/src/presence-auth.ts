/**
 * Who may open a `/presence` socket, and which rooms it may join: the ONE
 * admission of the namespace (server.ts calls it from its middleware and its
 * `join-room` handler), kept out of server.ts so it can be tested without
 * starting a server.
 *
 * Three credentials, exactly one per handshake:
 *   • `apiKey` — a service-account key with `realtime:observe`
 *     (`validateRealtimeApiKey`); its rooms pass `canPrincipalJoinRoom`,
 *     narrowed by its bound workspace and grant.
 *   • `userId` + `token` — a person, proven by a Kratos session or a Synap
 *     app's device token (`verifyHandshakeUser`); the handshake's workspace and
 *     view rooms and every later `join-room` pass the same gate.
 *   • `userId` + a PRESENCE ticket (`synap_pt_…`, 0488, decision 9e1e17fb) —
 *     pod admin's signed-in session, which holds no token in its page, asks
 *     tRPC `realtime.presenceTicket` and connects with it. The socket hears
 *     its person's OWN `user:<id>` room (needs-you changes: `notification:new`,
 *     `focus_session:updated`, a pod-wide `proposal:reviewed`), and the room
 *     of a CHANNEL it asks with `join-room` when the room gate admits it (its
 *     readers only: pod admin relays the room its page shows into the room
 *     cell's frame, frame contract 46). Nothing else: a handshake naming a
 *     workspace or a view is refused BEFORE the ticket is claimed, and a
 *     `join-room` of any other room is refused. It is held to the
 *     Kratos session the ticket recorded (the ticket sweep, `ticket-sockets.ts`),
 *     not re-proven by the presence sweep (the ticket is single use).
 *   • `userId` + a pod APP's presence ticket (0552, the room package): its
 *     server asked `POST /api/hub/realtime/presence-ticket {channelId}` with
 *     the connection's key. The socket hears ONE channel's room
 *     (`channel:<id>`), joined at the handshake when the door admits it AS
 *     THAT KEY (the person's channel rule, the key's binding and live grant),
 *     and nothing else: not its person's own `user:` room, no handshake
 *     workspace or view room, no other `join-room`. It is held to the
 *     connection key (the ticket sweep, as a room ticket's socket).
 * A room ticket (`synap_rt_…`) is refused here: it opens one `/yjs` room.
 */
import {
  isPresenceTicket,
  type SessionTicketHolder,
} from "@synap/database/realtime-room-tickets";
import { validateRealtimeApiKey } from "./api-key-auth.js";
import { verifyHandshakeUser } from "./session-auth.js";
import {
  appTicketRoom,
  canPrincipalJoinRoom,
  type AppPresenceGrant,
  type RealtimePrincipal,
} from "./room-authz.js";
import { firstDeniedHandshakeRoom, handshakeRooms } from "./presence-rooms.js";

export type PresencePrincipal = RealtimePrincipal & {
  keyName?: string;
  scopes?: string[];
};

export type PresenceAdmission =
  | {
      ok: true;
      principal: PresencePrincipal;
      /** A device token's socket: it lives only as long as the device. */
      deviceId?: string;
      /** A presence ticket's socket: held to this Kratos session. */
      sessionTicket?: SessionTicketHolder;
      /** A pod app's presence ticket's socket (0552): held to this key. */
      appTicket?: AppPresenceGrant;
    }
  | { ok: false; error: string };

/** The `/presence` handshake's verdict, from its `auth` payload. */
export async function admitPresenceHandshake(
  auth: Record<string, unknown> | undefined
): Promise<PresenceAdmission> {
  const a = auth ?? {};
  const apiKey = typeof a.apiKey === "string" ? a.apiKey : null;
  const userId = typeof a.userId === "string" ? a.userId : null;

  let principal: PresencePrincipal;
  let deviceId: string | undefined;
  let sessionTicket: SessionTicketHolder | undefined;
  let appTicket: AppPresenceGrant | undefined;
  if (apiKey) {
    const validated = await validateRealtimeApiKey(apiKey);
    if (!validated) {
      console.error(
        "[Presence] API-key handshake rejected (invalid / expired / wrong scope)"
      );
      return { ok: false, error: "Realtime auth: invalid api key" };
    }
    principal = {
      kind: "service" as const,
      userId: validated.userId,
      ownerUserId: validated.ownerUserId,
      workspaceId: validated.workspaceId,
      apiKeyId: validated.apiKeyId,
      keyName: validated.keyName,
      scopes: validated.scopes,
    };
  } else if (userId) {
    // A presence ticket opens its person's own room only: a handshake that
    // names another room is refused before the ticket is spent.
    if (isPresenceTicket(a.token) && handshakeRooms(a).rooms.length > 0) {
      return {
        ok: false,
        error:
          "Realtime auth: a presence ticket opens only its person's own room",
      };
    }
    const identity = await verifyHandshakeUser(a, { presenceTicket: true });
    if (!identity.ok) {
      console.error(`[Presence] User handshake rejected: ${identity.error}`);
      return { ok: false, error: identity.error };
    }
    sessionTicket = identity.presenceTicket;
    appTicket = identity.appPresenceTicket;
    principal = appTicket
      ? {
          kind: "user",
          userId: identity.userId,
          selfRoomOnly: true,
          appTicket,
        }
      : sessionTicket
        ? { kind: "user", userId: identity.userId, selfRoomOnly: true }
        : { kind: "user", userId: identity.userId };
    deviceId = identity.deviceId;
  } else {
    console.error(
      "[Presence] Missing userId or apiKey in handshake, disconnecting"
    );
    return { ok: false, error: "Realtime auth: missing userId or apiKey" };
  }

  // The connection handler joins the handshake's workspace and view rooms
  // unasked; for EVERY principal they pass the same gate as a `join-room`.
  const denied = await firstDeniedHandshakeRoom(a, principal);
  if (denied) {
    console.error(`[Presence] ${principal.userId} may not join ${denied}`);
    return { ok: false, error: "Realtime auth: room access denied" };
  }
  // A pod app's ticket opens its one channel: the socket is refused unless
  // the door admits it there as its key, so it never sits connected deaf.
  if (
    appTicket &&
    !(await canPrincipalJoinRoom(appTicketRoom(appTicket), principal))
  ) {
    console.error(
      `[Presence] ${principal.userId} may not join ${appTicketRoom(appTicket)} (app ticket)`
    );
    return { ok: false, error: "Realtime auth: room access denied" };
  }

  return {
    ok: true,
    principal,
    ...(deviceId ? { deviceId } : {}),
    ...(sessionTicket ? { sessionTicket } : {}),
    ...(appTicket ? { appTicket } : {}),
  };
}

/**
 * The rooms a `/presence` socket joins unasked, beside its handshake rooms:
 * its person's own `user:<id>` room (needs-you, every conversation's
 * durable events), or for a pod app's presence ticket (0552) its ONE channel's
 * room instead, which the handshake already admitted.
 */
export function selfRoomsOf(principal: RealtimePrincipal): string[] {
  if (principal.kind === "user" && principal.appTicket) {
    return [appTicketRoom(principal.appTicket)];
  }
  return [`user:${principal.userId}`];
}

/**
 * May this socket `join-room` `roomId`? The room gate decides for every
 * principal; for a presence ticket's it admits only a channel's room the
 * person may read (`room-authz.ts` holds that rule for every caller).
 */
export async function mayJoinPresenceRoom(
  roomId: string,
  principal: RealtimePrincipal
): Promise<boolean> {
  return canPrincipalJoinRoom(roomId, principal);
}
