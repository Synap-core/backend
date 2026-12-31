/**
 * Who may join a realtime room — the gate of the `/presence` namespace, for
 * the rooms a handshake names and for every dynamic `join-room`. Rooms are
 * `<prefix>:<id>`; the gate must check the room's subject, NOT trust the
 * caller (otherwise any socket reads any channel's stream by id).
 *
 * The rule is THE access door's (`canJoinRoom`, `@synap/api/access-door`,
 * vendored): a room is one read of what it streams — a `workspace:` room the
 * space's read floor (Q-A2), a `channel:` / `view:` room that row through its
 * registered floor, a `user:` room its own person only. An API-key socket
 * (realtime:observe) is judged as its human, narrowed by the key's bound
 * workspace and its live grant.
 */
import { db, GrantRepository } from "@synap/database";
// Registers the object-room floors (a document's / entity's ONE room is
// joinable by exactly the object's readers — `channelVisibilityWhere` branch
// 5). Without it an object room fails CLOSED here: owner and roster only.
import "./vendor/document-access.js";
import {
  canJoinRoom,
  canRead,
  userPrincipal,
  type Principal,
} from "./vendor/access-door.js";

/** A socket authenticated by an API key (`validateRealtimeApiKey`). */
export interface RealtimeKeyPrincipal {
  apiKeyId: string;
  /** The key's own user (an agent key: the agent's user) — its self room. */
  userId: string;
  /** Whose data the key reads: the linked human, else the key's own user. */
  ownerUserId: string;
  /** The workspace the key is bound to; null = pod-wide. */
  workspaceId: string | null;
}

/**
 * A pod app's presence ticket (0552): the connection key it was asked with
 * and the ONE channel it opens. Its socket is judged as that key (the key's
 * own user and binding, its live grant) and may be in that channel's room
 * only: not its person's own `user:` room, which hears every conversation.
 */
export interface AppPresenceGrant {
  apiKeyId: string;
  channelId: string;
  /** The key's own user (`api_keys.user_id`). */
  keyUserId: string;
  /** The space the key is bound to; null = not bound. */
  keyWorkspaceId: string | null;
}

export type RealtimePrincipal =
  | {
      kind: "user";
      userId: string;
      /**
       * Admitted on a presence ticket (0488, pod admin): its own
       * `user:<userId>` room, and a channel's room the door admits it to
       * (frame contract 46), nothing else (`presence-auth.ts`). Also set on
       * a pod app's presence ticket (0552), narrowed by `appTicket`.
       */
      selfRoomOnly?: true;
      /** A pod app's presence ticket (0552): one channel's room, as its key. */
      appTicket?: AppPresenceGrant;
    }
  | ({ kind: "service" } & RealtimeKeyPrincipal);

/** The one room a pod app's presence ticket opens (0552). */
export function appTicketRoom(grant: AppPresenceGrant): string {
  return `channel:${grant.channelId}`;
}

/**
 * The same decision as `canPrincipalJoinRoom`, but a lookup that fails THROWS
 * instead of reading as "denied" — for the periodic re-check of open sockets
 * (presence-sweep.ts), where a database blip must not evict everyone.
 */
export async function decidePrincipalJoinRoom(
  roomId: string,
  principal: RealtimePrincipal
): Promise<boolean> {
  const self = selfRoomOnlyVerdict(roomId, principal);
  if (self !== null) return self;
  // The door's own rule (`canRead(p, {room})`, which `canJoinRoom` wraps):
  // a failed grant, team-role or row read throws here instead of denying.
  // It enters the person's team roles itself, so a role narrowed while the
  // socket is open answers here as it does at the join.
  return canRead(await principalOf(principal), { room: roomId });
}

/** THE room gate of `/presence`: handshake rooms and every `join-room`. */
export async function canPrincipalJoinRoom(
  roomId: string,
  principal: RealtimePrincipal
): Promise<boolean> {
  const self = selfRoomOnlyVerdict(roomId, principal);
  if (self !== null) return self;
  let p: Principal;
  try {
    p = await principalOf(principal);
  } catch (err) {
    // A grant that cannot be read denies: a gate that cannot decide denies.
    console.error(`[Presence] key grant read failed: ${roomId}`, err);
    return false;
  }
  return canJoinRoom(p, roomId);
}

/**
 * The one room a presence ticket's socket may join beyond its own: a
 * CHANNEL's (`channel:<id>`), so pod admin can relay the room its page shows
 * into the room cell's frame (frame contract 46, `room-events.ts`; room wave
 * lane R2, plan 6491f645). Its readers only: the door decides, as for any
 * person's socket, and the presence sweep re-checks it while it stays open.
 */
const TICKET_DOOR_ROOM_PREFIX = "channel:";

/**
 * A presence ticket's principal (0488, `selfRoomOnly`) may be in its own
 * `user:<userId>` room, a channel room the door admits it to
 * (`TICKET_DOOR_ROOM_PREFIX`), and no other, whoever asks the gate: decided
 * here, before any read, so no caller of the gate can skip it. null = the
 * door decides (not such a principal, or a channel room).
 */
function selfRoomOnlyVerdict(
  roomId: string,
  principal: RealtimePrincipal
): boolean | null {
  if (principal.kind !== "user" || !principal.selfRoomOnly) return null;
  // A pod app's ticket (0552): its one channel's room, which the door judges
  // as its key; nothing else, its person's own room included.
  if (principal.appTicket) {
    return roomId === appTicketRoom(principal.appTicket) ? null : false;
  }
  if (roomId === `user:${principal.userId}`) return true;
  if (
    roomId.startsWith(TICKET_DOOR_ROOM_PREFIX) &&
    roomId.length > TICKET_DOOR_ROOM_PREFIX.length
  )
    return null;
  return false;
}

/**
 * The door's principal for a socket. A key's grant is read on every join
 * (`resolveForKey`: revoked/expired = deny-all), so a narrowing binds the
 * next join at once.
 */
async function principalOf(principal: RealtimePrincipal): Promise<Principal> {
  if (principal.kind === "user" && principal.appTicket) {
    // A pod app's ticket is judged as the connection key that asked for it.
    const t = principal.appTicket;
    return {
      userId: principal.userId,
      grant: await new GrantRepository(db).resolveForKey(t.apiKeyId),
      key: { userId: t.keyUserId, workspaceId: t.keyWorkspaceId },
    };
  }
  if (principal.kind === "user") return userPrincipal(principal.userId);
  return {
    userId: principal.ownerUserId,
    grant: await new GrantRepository(db).resolveForKey(principal.apiKeyId),
    key: { userId: principal.userId, workspaceId: principal.workspaceId },
  };
}
