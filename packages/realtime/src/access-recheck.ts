/**
 * Open sockets follow access that was taken away at once, on every client.
 *
 * Open sockets are re-checked every two minutes (`presence-sweep.ts`,
 * `yjs-sweep.ts`). When the pod says access was taken (`accessLostOf`,
 * bridge.ts: after it is gone), the same re-check runs now, for the sockets it
 * concerns: one person's, or, for a space, every one (a channel's or a view's
 * room does not say its space). The gates decide, as in every sweep: whoever
 * still reaches a room another way keeps it, and a document they may only read
 * now is lowered in place.
 *
 * Three things a list of open sockets does not show:
 *   - a connection that dropped is kept by Socket.IO for a while, with its
 *     rooms and what it missed, and gets both back when it returns
 *     (connection state recovery). What is kept for the person is forgotten
 *     here, so they come back through the gates (`StoredSessions`);
 *   - a room asked for just before can be joined just after: a second pass
 *     follows a few seconds later;
 *   - several announcements at once must not ask the pod everything at once:
 *     one pass at a time, those waiting are one pass, a few sockets in
 *     parallel.
 */
import type { AccessLost } from "./bridge.js";
import type { RealtimePrincipal } from "./room-authz.js";
import { sweepPresenceSocket, type SweptSocket } from "./presence-sweep.js";
import {
  sweepYjsSockets,
  type SweptYjsSocket,
  type YjsAdmission,
} from "./yjs-sweep.js";

/** A space was deleted: every open socket is asked. */
const EVERYONE = Symbol("everyone");
/** The second pass, for what was being decided during the first. */
export const ACCESS_RECHECK_AGAIN_MS = 5_000;
/** Sockets asked at the same time. */
const IN_PARALLEL = 8;

/**
 * What an adapter keeps of dropped connections, by private id
 * (`SessionAwareAdapter.sessions`, socket.io-adapter 2.5; `bridge.ts`
 * `listeningUserIds` reads the same map).
 */
export type StoredSessions = Map<
  string,
  { data?: { principal?: RealtimePrincipal; yjsAdmission?: YjsAdmission } }
>;

/** Whose it is: the person, or the person an API key reads for. */
function isOf(p: RealtimePrincipal | undefined, personId: string): boolean {
  if (!p) return false;
  return p.kind === "service"
    ? p.ownerUserId === personId || p.userId === personId
    : p.userId === personId;
}

export function createAccessRecheck(open: {
  presence(): Iterable<SweptSocket>;
  yjs(): Iterable<SweptYjsSocket>;
  /** One per namespace. */
  stored(): Iterable<StoredSessions>;
  /** Timers (tests); `setTimeout` otherwise. */
  setTimer?: (fn: () => void, ms: number) => unknown;
}): (who: AccessLost) => void {
  const setTimer =
    open.setTimer ?? ((fn, ms) => void setTimeout(fn, ms).unref?.());
  const waiting = new Set<string | typeof EVERYONE>();
  let running = false;

  const forget = (of: ReadonlySet<string | typeof EVERYONE>) => {
    for (const sessions of open.stored())
      for (const [pid, { data }] of sessions)
        if (
          concerns(
            of,
            (id) =>
              isOf(data?.principal, id) || data?.yjsAdmission?.userId === id
          )
        )
          sessions.delete(pid);
  };

  const pass = async (of: ReadonlySet<string | typeof EVERYONE>) => {
    forget(of);
    const presence = [...open.presence()].filter((s) =>
      concerns(of, (id) => isOf(s.data.principal, id))
    );
    const next = presence.values();
    await Promise.all(
      Array.from({ length: IN_PARALLEL }, async () => {
        for (const socket of next) {
          try {
            await sweepPresenceSocket(socket);
          } catch (err) {
            // The periodic sweep asks again.
            console.error(`[Presence] re-check of ${socket.id} failed:`, err);
          }
        }
      })
    );
    await sweepYjsSockets(
      [...open.yjs()].filter((s) =>
        concerns(of, (id) => s.data.yjsAdmission?.userId === id)
      )
    );
  };

  const run = async () => {
    if (running) return;
    running = true;
    try {
      while (waiting.size > 0) {
        const of = new Set(waiting);
        waiting.clear();
        await pass(of);
      }
    } catch (err) {
      console.error("[Realtime] access re-check failed:", err);
    } finally {
      running = false;
    }
  };

  return (who) => {
    const of = "personId" in who ? who.personId : EVERYONE;
    // Before anything is awaited: a dropped connection may return right now.
    forget(new Set([of]));
    waiting.add(of);
    void run();
    setTimer(() => {
      waiting.add(of);
      void run();
    }, ACCESS_RECHECK_AGAIN_MS);
  };
}

/**
 * A connection back from a drop with the rooms it had (state recovery): the
 * handshake asked again about its own rooms, this asks about the others.
 * Never rejects: the periodic sweep asks again.
 */
export async function recheckRecovered(
  socket: SweptSocket & { recovered: boolean }
): Promise<void> {
  if (!socket.recovered) return;
  try {
    await sweepPresenceSocket(socket);
  } catch (err) {
    console.error(`[Presence] re-check of ${socket.id} failed:`, err);
  }
}

function concerns(
  of: ReadonlySet<string | typeof EVERYONE>,
  isOfPerson: (personId: string) => boolean
): boolean {
  for (const id of of)
    if (id === EVERYONE || isOfPerson(id as string)) return true;
  return false;
}
