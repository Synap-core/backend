/**
 * Open sockets follow access that was taken away at once, on every client.
 *
 * Open sockets are re-checked every two minutes (`presence-sweep.ts`,
 * `yjs-sweep.ts`). When the pod says access was taken (`accessLostOf`,
 * bridge.ts: after it is gone), the same re-check runs now, for the sockets it
 * concerns: one person's, or, for a space, those in its room and every open
 * document. The gates decide, as in every sweep: whoever still reaches a room
 * another way keeps it.
 */
import type { AccessLost } from "./bridge.js";
import { sweepPresenceSocket, type SweptSocket } from "./presence-sweep.js";
import { sweepYjsSockets, type SweptYjsSocket } from "./yjs-sweep.js";

/** Whose socket it is: the person, or the person an API key reads for. */
function isOf(socket: SweptSocket, personId: string): boolean {
  const p = socket.data.principal;
  if (!p) return false;
  return p.kind === "service"
    ? p.ownerUserId === personId || p.userId === personId
    : p.userId === personId;
}

export async function recheckAccess(
  who: AccessLost,
  open: {
    presence: Iterable<SweptSocket>;
    yjs: Iterable<SweptYjsSocket>;
  }
): Promise<void> {
  const presence = [...open.presence].filter((s) =>
    "personId" in who
      ? isOf(s, who.personId)
      : s.rooms.has(`workspace:${who.workspaceId}`)
  );
  const yjs = [...open.yjs].filter(
    (s) => !("personId" in who) || s.data.yjsAdmission?.userId === who.personId
  );
  await Promise.all([
    ...presence.map(async (socket) => {
      try {
        await sweepPresenceSocket(socket);
      } catch (err) {
        // The periodic sweep asks again.
        console.error(`[Presence] re-check of ${socket.id} failed:`, err);
      }
    }),
    sweepYjsSockets(yjs),
  ]);
}
