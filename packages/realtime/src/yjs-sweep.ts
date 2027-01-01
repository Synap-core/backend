/**
 * Open `/yjs` sockets follow their person's access for as long as they are
 * open, as `/presence` sockets do (`presence-sweep.ts`).
 *
 * Each sweep asks, per socket the room gate admitted:
 *   1. is its Kratos session still its person's? No → disconnect. A device
 *      token or a room ticket has its own sweep (`device-sockets.ts`,
 *      `ticket-sockets.ts`);
 *   2. what does the room floor answer now (`authorizeRoomAccess`, read once
 *      per person and room in a sweep)? `none` → disconnect. `read` for a
 *      socket that holds `edit` → lowered in place: both of the room's write
 *      paths read the socket's access live (`installReadOnlySync`). Access is
 *      never raised here, so a read ticket stays a reader.
 * A check that could not RUN is not a verdict: the socket keeps what it has
 * until the next sweep.
 *
 * A disconnected socket leaves the room as any other does: the shared document
 * and its pending save stay for the others, and the last one out saves it.
 */
import {
  PRESENCE_SWEEP_INTERVAL_MS,
  startSweepLoop,
  stillAuthenticated,
  withinLimit,
} from "./presence-sweep.js";
import { authorizeRoomAccess, type RoomAccess } from "./yjs-server.js";

/** Recorded by the room gate on every socket it admits on a proven person. */
export interface YjsAdmission {
  userId: string;
  /** Admitted on a Kratos session, which this sweep re-checks. */
  session: boolean;
}

/** The part of a Socket.IO socket the sweep needs. */
export interface SweptYjsSocket {
  id: string;
  nsp: { name: string };
  handshake: { auth: unknown };
  data: { yjsAccess?: RoomAccess; yjsAdmission?: YjsAdmission };
  emit(event: string, payload: unknown): unknown;
  disconnect(close?: boolean): unknown;
}

/** The answer of `read`, asked once per `key`. */
function once<T>(
  answers: Map<string, Promise<T>>,
  key: string,
  read: () => Promise<T>
): Promise<T> {
  let answer = answers.get(key);
  if (!answer) answers.set(key, (answer = read()));
  return answer;
}

export async function sweepYjsSockets(
  sockets: Iterable<SweptYjsSocket>
): Promise<void> {
  const sessions = new Map<string, Promise<boolean | null>>();
  const floors = new Map<string, Promise<RoomAccess | null>>();

  for (const socket of [...sockets]) {
    // No admission recorded: only `ALLOW_INSECURE_YJS` (dev) admits so.
    const admission = socket.data.yjsAdmission;
    if (!admission) continue;
    const { userId, session } = admission;
    const room = socket.nsp.name.replace(/^\/yjs\|/, "");
    try {
      if (session) {
        const auth = (socket.handshake.auth ?? {}) as Record<string, unknown>;
        const authenticated = await once(
          sessions,
          JSON.stringify([userId, auth.token]),
          () => withinLimit(stillAuthenticated(auth, { kind: "user", userId }))
        );
        if (authenticated === false) {
          console.log(`[Yjs] sweep ${socket.id}: disconnected (session)`);
          socket.disconnect(true);
          continue;
        }
        if (authenticated === null) continue;
      }

      const floor = await once(floors, JSON.stringify([userId, room]), () =>
        withinLimit(authorizeRoomAccess(room, userId)).catch((err) => {
          console.error(`[Yjs] sweep: access read failed for ${room}:`, err);
          return null;
        })
      );
      if (floor === "none") {
        console.log(`[Yjs] sweep ${socket.id}: disconnected from ${room}`);
        socket.disconnect(true);
      } else if (floor === "read" && socket.data.yjsAccess === "edit") {
        console.log(`[Yjs] sweep ${socket.id}: read-only in ${room}`);
        socket.data.yjsAccess = "read";
        socket.emit("yjs-access", { access: "read" });
      }
    } catch (err) {
      console.error(`[Yjs] sweep of ${socket.id} failed:`, err);
    }
  }
}

/** Start the periodic re-check of `sockets()`; returns its stop. */
export function startYjsSweep(
  sockets: () => Iterable<SweptYjsSocket>,
  intervalMs: number = PRESENCE_SWEEP_INTERVAL_MS
): () => void {
  return startSweepLoop(() => sweepYjsSockets(sockets()), intervalMs);
}
