/**
 * A person removed from a space stops hearing it at once, on every client.
 *
 * Open sockets are re-checked every two minutes (`presence-sweep.ts`,
 * `yjs-sweep.ts`). When the pod announces a removal (`workspace:member_removed`
 * on `/bridge/emit`, after the membership is gone), the same re-check runs now
 * for that person's sockets, and only theirs. The gates decide, as in every
 * sweep: a person who still reaches the room another way keeps it.
 */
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

export async function recheckPerson(
  personId: string,
  open: {
    presence: Iterable<SweptSocket>;
    yjs: Iterable<SweptYjsSocket>;
  }
): Promise<void> {
  const presence = [...open.presence].filter((s) => isOf(s, personId));
  const yjs = [...open.yjs].filter(
    (s) => s.data.yjsAdmission?.userId === personId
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
