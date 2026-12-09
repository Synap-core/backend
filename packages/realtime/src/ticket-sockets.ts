/**
 * Sockets opened with a ROOM TICKET live only as long as what asked for it
 * (0438 board lane wb-room; 0470 session tickets).
 *
 * A ticket is claimed once at the `/yjs` room gate; the socket then stays
 * open for hours. Each such socket is tracked by its holder, and a sweep asks
 * the database which holders still stand, then disconnects every socket of
 * one that does not:
 *   - a pod app's ticket, by the connection key that asked for it
 *     (`liveTicketConnections`: the key, or the live successor of a pod app's
 *     rotated key in the same connection slot, and the person still on the
 *     pod);
 *   - a signed-in session's ticket (pod admin, 0470), by its Kratos session
 *     (`liveSessionTickets`: the session has not expired and its person still
 *     holds access to the pod). Tracked as `session:<id>`. A presence
 *     ticket's `/presence` socket (0488, pod admin's needs-you stream) is
 *     tracked the same way.
 * The device sweep (`device-sockets.ts`) is the same shape for device tokens.
 *
 * A failed read disconnects nothing: an unanswered question is not "ended".
 * The sweep runs again at the next tick.
 */
import { db } from "@synap/database";
import {
  liveSessionTickets,
  liveTicketConnections,
  type SessionTicketHolder,
} from "@synap/database/realtime-room-tickets";
import type { DeviceSocket } from "./device-sockets.js";

/** How often tracked connections are re-checked. */
export const TICKET_SWEEP_INTERVAL_MS = 15_000;

/** A session holder's tracking id (never a uuid key id). */
const SESSION_PREFIX = "session:";

const socketsByConnection = new Map<string, Set<DeviceSocket>>();
/** The session behind each `session:<id>` tracking id. */
const sessionHolders = new Map<string, SessionTicketHolder>();

function track(socket: DeviceSocket, id: string) {
  let sockets = socketsByConnection.get(id);
  if (!sockets) socketsByConnection.set(id, (sockets = new Set()));
  sockets.add(socket);
  socket.once("disconnect", () => {
    const set = socketsByConnection.get(id);
    set?.delete(socket);
    if (set?.size === 0) forget(id);
  });
}

function forget(id: string) {
  socketsByConnection.delete(id);
  sessionHolders.delete(id);
}

/** Track a socket admitted on a ticket of `apiKeyId` until it disconnects. */
export function trackTicketSocket(socket: DeviceSocket, apiKeyId: string) {
  track(socket, apiKeyId);
}

/**
 * Track a socket admitted on a signed-in session's ticket (0470) until it
 * disconnects: it ends with that session's expiry or its person's access.
 */
export function trackSessionTicketSocket(
  socket: DeviceSocket,
  holder: SessionTicketHolder
) {
  const id = `${SESSION_PREFIX}${holder.sessionId}`;
  sessionHolders.set(id, holder);
  track(socket, id);
}

/**
 * How long a presence ticket's socket (0488) may stay open. The sweep sees a
 * session's expiry and its person's pod access, never a sign-out (the
 * realtime server holds no Kratos admin access): bounding the socket's age
 * makes the client ask a fresh ticket, which a signed-out session cannot get.
 * A tab signed out elsewhere stops hearing its needs-you stream within this.
 */
export const PRESENCE_TICKET_SOCKET_MAX_AGE_MS = 10 * 60_000;

/**
 * Track a socket admitted on a PRESENCE ticket (0488): held to its session
 * like a session room ticket's, and closed by the server once it is
 * `maxAgeMs` old (the client reconnects with a fresh ticket).
 */
export function trackPresenceTicketSocket(
  socket: DeviceSocket,
  holder: SessionTicketHolder,
  maxAgeMs: number = PRESENCE_TICKET_SOCKET_MAX_AGE_MS
) {
  trackSessionTicketSocket(socket, holder);
  const timer = setTimeout(() => socket.disconnect(true), maxAgeMs);
  timer.unref?.();
  socket.once("disconnect", () => clearTimeout(timer));
}

/** The tracked holders with an open ticket socket (`session:<id>` for a session). */
export function trackedTicketConnections(): string[] {
  return [...socketsByConnection.keys()];
}

/** Which tracked holders still stand, by their tracking ids. */
async function liveHolders(ids: string[]): Promise<Set<string>> {
  const keyIds = ids.filter((id) => !id.startsWith(SESSION_PREFIX));
  const sessions = ids.flatMap((id) => {
    const holder = sessionHolders.get(id);
    return holder ? [holder] : [];
  });
  const [keys, liveSessions] = await Promise.all([
    liveTicketConnections(db, keyIds),
    sessions.length > 0
      ? liveSessionTickets(db, sessions)
      : Promise.resolve(new Set<string>()),
  ]);
  return new Set([
    ...keys,
    ...[...liveSessions].map((s) => `${SESSION_PREFIX}${s}`),
  ]);
}

/**
 * Disconnect every socket of a tracked holder that no longer stands.
 * Returns the tracking ids whose sockets were closed. Throws when it could
 * not be read, having closed nothing.
 */
export async function sweepTicketSockets(
  isLive: (ids: string[]) => Promise<Set<string>> = liveHolders
): Promise<string[]> {
  const tracked = trackedTicketConnections();
  if (tracked.length === 0) return [];
  const live = await isLive(tracked);
  const ended = tracked.filter((id) => !live.has(id));
  for (const id of ended) {
    for (const socket of socketsByConnection.get(id) ?? [])
      socket.disconnect(true);
    forget(id);
  }
  return ended;
}

/** Start the periodic sweep; returns its stop. */
export function startTicketSocketSweep(
  intervalMs: number = TICKET_SWEEP_INTERVAL_MS
): () => void {
  const timer = setInterval(() => {
    sweepTicketSockets().catch((err) => {
      console.error(
        "[Realtime] Ticket holders' liveness unavailable; ticket sockets kept until the next sweep:",
        err
      );
    });
  }, intervalMs);
  timer.unref?.();
  return () => clearInterval(timer);
}
