/**
 * Realtime room tickets (0438) — the ONE store behind how a pod app, or pod
 * admin's signed-in session (0470), opens a live Yjs room. Shared by the api
 * (`POST /api/hub/realtime/room-ticket` and tRPC `realtime.roomTicket` mint)
 * and the realtime server (the `/yjs` gate claims, the ticket sweep
 * re-checks), which run as two processes: the ticket is a row, never memory.
 *
 *   mint   → a raw `synap_rt_…` ticket, answered once; its sha256 is stored
 *            with the person, ONE document, the access (read | edit) and its
 *            holder (a connection's key, or a session's cell), for 60 s.
 *   peek   → the handshake gate: is this a live ticket of this person? It
 *            consumes nothing (the handshake does not know the room yet).
 *   claim  → the room gate: one UPDATE flips `consumed_at` for THIS document
 *            while unexpired and unclaimed, so a ticket opens one room once;
 *            the loser of a race, a replay, another document or an expired
 *            ticket all get null.
 *   live   → the sweep: which connections behind open ticket sockets still
 *            stand (the key, or for a pod app's rotating key its sign-in's
 *            live successor, and the person still on the pod); for a session's ticket
 *            (0470), whether its Kratos session has not expired and its
 *            person is still on the pod (`liveSessionTickets`).
 *
 * 0488 (decision 9e1e17fb): a signed-in session's PRESENCE ticket
 * (`synap_pt_…`, tRPC `realtime.presenceTicket`) is a row of the same table
 * with `kind = 'presence'`: no document, read only, the same 60 s, single use,
 * bound to the Kratos session that asked. The `/presence` gate claims it at
 * the handshake (`claimPresenceTicket`: the room is known there, the person's
 * own `user:<id>`), then the ticket sweep holds the socket to that session
 * like a session room ticket's. A room ticket never claims as presence, nor a
 * presence ticket as a room: each read filters on its kind.
 *
 * 0552 (the room package, plan 958051ce): a pod APP's presence ticket is the
 * same `presence` row held by the connection's key (`apiKeyId`, as a room
 * ticket's) and naming ONE channel (`channelId`); no Kratos session. Its
 * claim answers the key, the key's own user and binding, and the channel, so
 * the `/presence` gate judges the room as the key (its grant) and admits that
 * one channel's room only.
 */
import { createHash, randomBytes } from "crypto";
import { and, eq, gt, inArray, isNull, lt } from "drizzle-orm";
import {
  APP_PERSON_KEY_TYPE,
  apiKeys,
  realtimeRoomTickets,
  type RoomTicketAccess,
} from "../schema/index.js";
import { personHoldsPodAccess } from "./person-devices.js";

/** Every room ticket starts with this; no other credential does. */
export const ROOM_TICKET_PREFIX = "synap_rt_";

/** Every presence ticket (0488) starts with this; no other credential does. */
export const PRESENCE_TICKET_PREFIX = "synap_pt_";

/** How long a ticket can be claimed after it is made. */
export const ROOM_TICKET_TTL_MS = 60_000;

/** Anything that can run the queries — the pool, or a transaction. */
type Executor = any;

/** Is this string shaped like a room ticket (never a proof it is one)? */
export function isRoomTicket(raw: unknown): raw is string {
  return (
    typeof raw === "string" &&
    raw.startsWith(ROOM_TICKET_PREFIX) &&
    raw.length > ROOM_TICKET_PREFIX.length
  );
}

/** Is this string shaped like a presence ticket (never a proof it is one)? */
export function isPresenceTicket(raw: unknown): raw is string {
  return (
    typeof raw === "string" &&
    raw.startsWith(PRESENCE_TICKET_PREFIX) &&
    raw.length > PRESENCE_TICKET_PREFIX.length
  );
}

/** sha256(ticket), hex — the only form of a ticket that is stored. */
export function hashRoomTicket(raw: string): string {
  return createHash("sha256").update(raw).digest("hex");
}

/**
 * Who holds a ticket: a pod app's connection key (the socket lives no longer
 * than it), or a signed-in Kratos session asking for ONE cell that relays the
 * room (0470; the socket lives no longer than that session and its person's
 * access to the pod). Exactly one (`realtime_room_tickets_holder_check`).
 */
export type RoomTicketHolder =
  | { apiKeyId: string; forCell?: undefined; session?: undefined }
  | {
      forCell: string;
      /** The Kratos session asking: its id and when it expires. */
      session: { id: string; expiresAt: Date | null };
      apiKeyId?: undefined;
    };

export type MintRoomTicketInput = {
  userId: string;
  documentId: string;
  access: RoomTicketAccess;
  now?: Date;
} & RoomTicketHolder;

/** Make a ticket. Expired rows are cleared on the way (nothing else does). */
export async function mintRoomTicket(
  db: Executor,
  input: MintRoomTicketInput
): Promise<{ ticket: string; expiresAt: Date }> {
  const byKey = !!input.apiKeyId && !input.forCell && !input.session;
  const bySession = !input.apiKeyId && !!input.forCell && !!input.session?.id;
  if (byKey === bySession) {
    throw new Error(
      "A room ticket is held by a connection key or a session's cell, exactly one."
    );
  }
  const now = input.now ?? new Date();
  const ticket = `${ROOM_TICKET_PREFIX}${randomBytes(32).toString("base64url")}`;
  const expiresAt = new Date(now.getTime() + ROOM_TICKET_TTL_MS);
  await db
    .delete(realtimeRoomTickets)
    .where(lt(realtimeRoomTickets.expiresAt, now));
  await db.insert(realtimeRoomTickets).values({
    ticketHash: hashRoomTicket(ticket),
    kind: "room",
    userId: input.userId,
    documentId: input.documentId,
    access: input.access,
    apiKeyId: input.apiKeyId ?? null,
    forCell: input.forCell ?? null,
    kratosSessionId: input.session?.id ?? null,
    sessionExpiresAt: input.session?.expiresAt ?? null,
    expiresAt,
  });
  return { ticket, expiresAt };
}

/** What an unclaimed, unexpired ticket was made for. */
export interface LiveRoomTicket {
  userId: string;
  documentId: string;
  access: RoomTicketAccess;
}

/** The handshake's look: the ticket's person while it can still be claimed. */
export async function peekRoomTicket(
  db: Executor,
  raw: string,
  now: Date = new Date()
): Promise<LiveRoomTicket | null> {
  if (!isRoomTicket(raw)) return null;
  const [row] = (await db
    .select({
      userId: realtimeRoomTickets.userId,
      documentId: realtimeRoomTickets.documentId,
      access: realtimeRoomTickets.access,
    })
    .from(realtimeRoomTickets)
    .where(
      and(
        eq(realtimeRoomTickets.ticketHash, hashRoomTicket(raw)),
        eq(realtimeRoomTickets.kind, "room"),
        isNull(realtimeRoomTickets.consumedAt),
        gt(realtimeRoomTickets.expiresAt, now)
      )
    )
    .limit(1)) as LiveRoomTicket[];
  return row ?? null;
}

/** What a claimed ticket admits. */
export interface ClaimedRoomTicket {
  userId: string;
  access: RoomTicketAccess;
  /** The connection's key; null for a session's ticket (0470). */
  apiKeyId: string | null;
  /** A session's ticket (0470): the Kratos session its socket is bound to. */
  kratosSessionId: string | null;
  /** When that session expires (null: unknown, or a key's ticket). */
  sessionExpiresAt: Date | null;
}

/**
 * The room gate's claim: once, for `documentId` only, before it expires.
 * null = refused (unknown, expired, already claimed, another document).
 */
export async function claimRoomTicket(
  db: Executor,
  raw: string,
  documentId: string,
  now: Date = new Date()
): Promise<ClaimedRoomTicket | null> {
  if (!isRoomTicket(raw)) return null;
  const [row] = (await db
    .update(realtimeRoomTickets)
    .set({ consumedAt: now })
    .where(
      and(
        eq(realtimeRoomTickets.ticketHash, hashRoomTicket(raw)),
        eq(realtimeRoomTickets.kind, "room"),
        eq(realtimeRoomTickets.documentId, documentId),
        isNull(realtimeRoomTickets.consumedAt),
        gt(realtimeRoomTickets.expiresAt, now)
      )
    )
    .returning({
      userId: realtimeRoomTickets.userId,
      access: realtimeRoomTickets.access,
      apiKeyId: realtimeRoomTickets.apiKeyId,
      kratosSessionId: realtimeRoomTickets.kratosSessionId,
      sessionExpiresAt: realtimeRoomTickets.sessionExpiresAt,
    })) as ClaimedRoomTicket[];
  return row ?? null;
}

/**
 * Who holds a presence ticket: a signed-in Kratos session (0488, pod admin:
 * its person's own room), or a pod app's connection key naming ONE channel
 * (0552: that channel's room only). Exactly one.
 */
export type PresenceTicketHolder =
  | {
      /** The Kratos session asking: the socket is bound to it. */
      session: { id: string; expiresAt: Date | null };
      apiKeyId?: undefined;
      channelId?: undefined;
    }
  | {
      /** The connection's key asking: the socket lives no longer than it. */
      apiKeyId: string;
      /** The one channel whose room the socket hears. */
      channelId: string;
      session?: undefined;
    };

/**
 * Make a PRESENCE ticket: for a signed-in Kratos session, its person's own
 * `/presence` room (0488); for a pod app's connection key, ONE channel's room
 * (0552). Read only, 60 s, single use. Expired rows are cleared on the way, as
 * `mintRoomTicket` does.
 */
export async function mintPresenceTicket(
  db: Executor,
  input: {
    userId: string;
    now?: Date;
  } & PresenceTicketHolder
): Promise<{ ticket: string; expiresAt: Date }> {
  const bySession = !!input.session?.id && !input.apiKeyId && !input.channelId;
  const byKey = !input.session && !!input.apiKeyId && !!input.channelId;
  if (!input.userId || bySession === byKey) {
    throw new Error(
      "A presence ticket is held by a signed-in session, or by a connection key for one channel."
    );
  }
  const now = input.now ?? new Date();
  const ticket = `${PRESENCE_TICKET_PREFIX}${randomBytes(32).toString("base64url")}`;
  const expiresAt = new Date(now.getTime() + ROOM_TICKET_TTL_MS);
  await db
    .delete(realtimeRoomTickets)
    .where(lt(realtimeRoomTickets.expiresAt, now));
  await db.insert(realtimeRoomTickets).values({
    ticketHash: hashRoomTicket(ticket),
    kind: "presence",
    userId: input.userId,
    documentId: null,
    access: "read",
    apiKeyId: input.apiKeyId ?? null,
    forCell: null,
    kratosSessionId: input.session?.id ?? null,
    sessionExpiresAt: input.session?.expiresAt ?? null,
    channelId: input.channelId ?? null,
    expiresAt,
  });
  return { ticket, expiresAt };
}

/** What a claimed SESSION presence ticket admits: one person, one session. */
export interface ClaimedPresenceTicket {
  userId: string;
  kratosSessionId: string;
  /** When that session expires (null: Kratos said nothing). */
  sessionExpiresAt: Date | null;
}

/**
 * What a claimed APP presence ticket admits (0552): one person, through one
 * connection key, in one channel's room. The key's own user and the space it
 * is bound to ride along, so the gate judges the room as the key.
 */
export interface ClaimedAppPresenceTicket {
  userId: string;
  apiKeyId: string;
  channelId: string;
  /** The key's own user (`api_keys.user_id`). */
  keyUserId: string;
  /** The space the key is bound to; null = not bound. */
  keyWorkspaceId: string | null;
}

/**
 * The `/presence` gate's claim: once, before it expires, a presence ticket
 * only. null = refused (unknown, expired, already claimed, a room ticket).
 * A session's ticket answers its session; a pod app's (0552) its key and
 * channel, with the key's own user and binding (a key no longer on record:
 * refused).
 */
export async function claimPresenceTicket(
  db: Executor,
  raw: string,
  now: Date = new Date()
): Promise<ClaimedPresenceTicket | ClaimedAppPresenceTicket | null> {
  if (!isPresenceTicket(raw)) return null;
  const [row] = (await db
    .update(realtimeRoomTickets)
    .set({ consumedAt: now })
    .where(
      and(
        eq(realtimeRoomTickets.ticketHash, hashRoomTicket(raw)),
        eq(realtimeRoomTickets.kind, "presence"),
        isNull(realtimeRoomTickets.consumedAt),
        gt(realtimeRoomTickets.expiresAt, now)
      )
    )
    .returning({
      userId: realtimeRoomTickets.userId,
      kratosSessionId: realtimeRoomTickets.kratosSessionId,
      sessionExpiresAt: realtimeRoomTickets.sessionExpiresAt,
      apiKeyId: realtimeRoomTickets.apiKeyId,
      channelId: realtimeRoomTickets.channelId,
    })) as Array<{
    userId: string;
    kratosSessionId: string | null;
    sessionExpiresAt: Date | null;
    apiKeyId: string | null;
    channelId: string | null;
  }>;
  if (!row) return null;
  if (row.kratosSessionId) {
    return {
      userId: row.userId,
      kratosSessionId: row.kratosSessionId,
      sessionExpiresAt: row.sessionExpiresAt,
    };
  }
  if (!row.apiKeyId || !row.channelId) return null;
  const [key] = (await db
    .select({ userId: apiKeys.userId, workspaceId: apiKeys.workspaceId })
    .from(apiKeys)
    .where(eq(apiKeys.id, row.apiKeyId))
    .limit(1)) as Array<{ userId: string; workspaceId: string | null }>;
  if (!key) return null;
  return {
    userId: row.userId,
    apiKeyId: row.apiKeyId,
    channelId: row.channelId,
    keyUserId: key.userId,
    keyWorkspaceId: key.workspaceId ?? null,
  };
}

interface KeyRow {
  id: string;
  userId: string;
  keyType: string;
  instanceId: string | null;
  oauthFamilyId: string | null;
  isActive: boolean;
  revokedAt: Date | null;
  expiresAt: Date | null;
}

const keyIsLive = (k: KeyRow, now: Date) =>
  k.isActive &&
  !k.revokedAt &&
  (!k.expiresAt || k.expiresAt.getTime() > now.getTime());

/**
 * Of these connection keys, the ones whose connection still stands: the key
 * itself is live, or — a pod app's person key rotates every hour
 * (`mintPodAppPersonToken` revokes the family's previous key) — another live
 * `app_person` key holds the same SIGN-IN: the same connection slot (person ×
 * `instance_id`) and the same refresh family (0592). A browser signed out is
 * not kept open by the person's other browser. A key from before 0592 names no
 * family: its socket closes once and the app takes a new ticket.
 * Either way the person must still hold access to the pod. A failed read
 * throws: an unanswered question is not "ended".
 */
export async function liveTicketConnections(
  db: Executor,
  apiKeyIds: readonly string[],
  opts: {
    now?: Date;
    /** Does the person still hold access to the pod (tests inject it)? */
    holdsAccess?: (userId: string) => Promise<boolean>;
  } = {}
): Promise<Set<string>> {
  const now = opts.now ?? new Date();
  const holdsAccess =
    opts.holdsAccess ?? ((userId: string) => personHoldsPodAccess(db, userId));
  const live = new Set<string>();
  if (apiKeyIds.length === 0) return live;
  const rows = (await db
    .select({
      id: apiKeys.id,
      userId: apiKeys.userId,
      keyType: apiKeys.keyType,
      instanceId: apiKeys.instanceId,
      oauthFamilyId: apiKeys.oauthFamilyId,
      isActive: apiKeys.isActive,
      revokedAt: apiKeys.revokedAt,
      expiresAt: apiKeys.expiresAt,
    })
    .from(apiKeys)
    .where(inArray(apiKeys.id, [...apiKeyIds]))) as KeyRow[];

  const standing = rows.filter((k) => keyIsLive(k, now));
  const rotated = rows.filter(
    (k) =>
      !keyIsLive(k, now) && k.keyType === APP_PERSON_KEY_TYPE && k.instanceId
  );
  if (rotated.length > 0) {
    const successors = (await db
      .select({
        id: apiKeys.id,
        userId: apiKeys.userId,
        keyType: apiKeys.keyType,
        instanceId: apiKeys.instanceId,
        oauthFamilyId: apiKeys.oauthFamilyId,
        isActive: apiKeys.isActive,
        revokedAt: apiKeys.revokedAt,
        expiresAt: apiKeys.expiresAt,
      })
      .from(apiKeys)
      .where(
        and(
          eq(apiKeys.keyType, APP_PERSON_KEY_TYPE),
          eq(apiKeys.isActive, true),
          inArray(apiKeys.instanceId, [
            ...new Set(rotated.map((k) => k.instanceId!)),
          ])
        )
      )) as KeyRow[];
    const signIn = (k: KeyRow) =>
      `${k.userId}\u0000${k.instanceId}\u0000${k.oauthFamilyId ?? ""}`;
    const signIns = new Set(
      successors.filter((s) => keyIsLive(s, now)).map(signIn)
    );
    for (const k of rotated) {
      if (signIns.has(signIn(k))) standing.push(k);
    }
  }

  const access = new Map<string, boolean>();
  for (const k of standing) {
    if (!access.has(k.userId)) {
      access.set(k.userId, await holdsAccess(k.userId));
    }
    if (access.get(k.userId)) live.add(k.id);
  }
  return live;
}

/** A socket admitted on a session's ticket (0470), as the sweep tracks it. */
export interface SessionTicketHolder {
  /** The Kratos session the ticket was asked for. */
  sessionId: string;
  userId: string;
  /** When that session expires (null: Kratos said nothing). */
  expiresAt: Date | null;
}

/**
 * Of these session-ticket holders, the session ids whose socket may stay:
 * the session has not expired and its person still holds access to the pod
 * (the same `personHoldsPodAccess` a key's connection is held to). A failed
 * read throws: an unanswered question is not "ended".
 *
 * Not seen here: a session signed out before it expires. The realtime server
 * holds no Kratos admin access, and a signed-out person's socket then lives
 * until its session's expiry or a disconnect (design 03ceae14 §2, L2).
 */
export async function liveSessionTickets(
  db: Executor,
  holders: readonly SessionTicketHolder[],
  opts: {
    now?: Date;
    /** Does the person still hold access to the pod (tests inject it)? */
    holdsAccess?: (userId: string) => Promise<boolean>;
  } = {}
): Promise<Set<string>> {
  const now = opts.now ?? new Date();
  const holdsAccess =
    opts.holdsAccess ?? ((userId: string) => personHoldsPodAccess(db, userId));
  const live = new Set<string>();
  const access = new Map<string, boolean>();
  for (const h of holders) {
    if (h.expiresAt && h.expiresAt.getTime() <= now.getTime()) continue;
    if (!access.has(h.userId))
      access.set(h.userId, await holdsAccess(h.userId));
    if (access.get(h.userId)) live.add(h.sessionId);
  }
  return live;
}
