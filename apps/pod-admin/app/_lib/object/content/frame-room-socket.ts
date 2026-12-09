/**
 * The page's ONE connection to a document's live room, for a frame's relay
 * (`frame-room-relay.ts`; design 03ceae14 §2, founder default Q1).
 *
 * Pod admin is signed in with the Kratos cookie: its script holds no token,
 * and the pod's `/yjs` handshake reads only `auth.token`. So every connect
 * asks the session's room ticket door first (`realtime.roomTicket`: one
 * person, one document, 60 s, one use, naming the cell it relays to), then
 * opens the y-socket.io room the pod named in that answer (`room`: the
 * document's id, or `whiteboard-<id>` for a canvas). Every reconnect asks a
 * FRESH ticket (`auth` is a function, called by socket.io on each attempt).
 *
 * The document is the PAGE's (`documentId`, from its route), never a frame's
 * word. The room name is the pod's answer, checked to be one of the two names
 * of that document: anything else is refused.
 *
 * The handshake's `editorSchema` is the installed cell's (`defaultConfig`),
 * never a message value. A room with a newer schema stamp, or one that failed
 * to load, is served read-only by the pod: `yjs-access` says so.
 *
 * Outcomes:
 *   - the ticket door refuses (NOT_FOUND, FORBIDDEN, …): `refused`, final
 *     (`not-found`, `unauthorized`, else `failed`);
 *   - the pod refuses the handshake (`Unauthorized`, no reconnect): refused
 *     `unauthorized`;
 *   - the ticket read fails in a way a second try may answer (no answer, a
 *     5xx, a busy pod) or the connection drops: `offline`, tried again with a
 *     growing pause, until the page leaves.
 */

import type { Awareness } from "y-protocols/awareness";
import type * as Y from "yjs";
import type { FrameRoomRefusal } from "@synap-core/types/cell-bridge";
import { looksTransient } from "./draw-failure";
import type {
  OpenRoomConnection,
  RoomConnection,
  RoomWriteBack,
} from "./frame-room-relay";

/** `realtime.roomTicket`'s answer, as this host reads it. */
export interface RoomTicket {
  ticket: string;
  userId: string;
  documentId: string;
  room: string;
  access: "read" | "edit";
}

/** What the socket.io client hands `auth` on each connect attempt. */
type AuthCallback = (data: Record<string, unknown>) => void;

/** The slice of a y-socket.io provider this connection drives. */
export interface RoomProviderLike {
  socket: {
    on(event: string, listener: (...args: unknown[]) => void): unknown;
    /** False once the server refused the handshake: no reconnect follows. */
    readonly active: boolean;
  };
  on(event: string, listener: (...args: unknown[]) => void): unknown;
  connect(): void;
  destroy(): void;
}

/** Builds the provider: `new SocketIOProvider(url, room, doc, …)` in the page. */
export type CreateRoomProvider = (args: {
  url: string;
  room: string;
  doc: Y.Doc;
  awareness: Awareness;
  auth: (cb: AuthCallback) => void;
}) => RoomProviderLike | Promise<RoomProviderLike>;

/** The pause before trying a failed connect again: 1 s, doubling, at most 30 s. */
export function roomRetryDelay(attempt: number): number {
  return Math.min(30_000, 1000 * 2 ** Math.max(0, attempt));
}

/** The two room names a document has (`roomNameFor` on the pod). */
export function isRoomOf(room: unknown, documentId: string): room is string {
  return room === documentId || room === `whiteboard-${documentId}`;
}

/** A refused ticket → the frame's refusal. */
export function ticketRefusal(error: unknown): FrameRoomRefusal {
  const code =
    error && typeof error === "object"
      ? (error as { data?: { code?: unknown } | null }).data?.code
      : undefined;
  if (code === "NOT_FOUND") return "not-found";
  if (code === "FORBIDDEN" || code === "UNAUTHORIZED") return "unauthorized";
  return "failed";
}

/** The pod answered a ticket this host cannot use: a broken answer, not a busy pod. */
class UnusableTicket extends Error {
  constructor() {
    super("The pod answered no usable room ticket.");
  }
}

function readTicket(answer: unknown, documentId: string): RoomTicket | null {
  if (!answer || typeof answer !== "object") return null;
  const a = answer as Record<string, unknown>;
  if (
    typeof a.ticket !== "string" ||
    a.ticket.length === 0 ||
    typeof a.userId !== "string" ||
    a.documentId !== documentId ||
    !isRoomOf(a.room, documentId) ||
    (a.access !== "read" && a.access !== "edit")
  )
    return null;
  return {
    ticket: a.ticket,
    userId: a.userId,
    documentId,
    room: a.room,
    access: a.access,
  };
}

/**
 * The connection factory a relay opens: one room, the page's `documentId`,
 * relayed to the cell `forCell`.
 */
export function socketRoomConnection(options: {
  /** The pod's public origin (socket.io serves `/socket.io/` there). */
  url: string;
  documentId: string;
  forCell: string;
  editorSchema?: number;
  /** `realtime.roomTicket.mutate`. */
  askTicket(input: { documentId: string; forCell: string }): Promise<unknown>;
  createProvider: CreateRoomProvider;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
}): OpenRoomConnection {
  const setTimer =
    options.setTimer ?? ((fn: () => void, ms: number) => setTimeout(fn, ms));
  const clearTimer =
    options.clearTimer ??
    ((h: unknown) => clearTimeout(h as ReturnType<typeof setTimeout>));
  const { documentId, forCell } = options;

  return ({ doc, awareness, events }): RoomConnection => {
    let gone = false;
    let provider: RoomProviderLike | null = null;
    let timer: unknown = null;
    let attempt = 0;
    /** The last ticket read's failure, judged when the handshake fails. */
    let ticketError: unknown = null;
    /** A ticket fetched for the first connect, used once. */
    let first: RoomTicket | null = null;

    const fetchTicket = async (): Promise<RoomTicket> => {
      const answer = await options.askTicket({ documentId, forCell });
      const ticket = readTicket(answer, documentId);
      if (!ticket) throw new UnusableTicket();
      return ticket;
    };

    const handshake = (t: RoomTicket) => ({
      userId: t.userId,
      token: t.ticket,
      ...(options.editorSchema !== undefined
        ? { editorSchema: options.editorSchema }
        : {}),
    });

    /** A failed ticket read: try again later, or stop for good. */
    const ticketFailed = (error: unknown, retry: () => void) => {
      if (gone) return;
      if (error instanceof UnusableTicket) {
        events.refused("failed");
        return;
      }
      if (!looksTransient(error)) {
        events.refused(ticketRefusal(error));
        return;
      }
      events.offline();
      const wait = roomRetryDelay(attempt);
      attempt += 1;
      timer = setTimer(() => {
        timer = null;
        if (!gone) retry();
      }, wait);
    };

    const auth = (cb: AuthCallback) => {
      const ready = first;
      first = null;
      if (ready) {
        cb(handshake(ready));
        return;
      }
      fetchTicket().then(
        (t) => {
          ticketError = null;
          cb(handshake(t));
        },
        (err: unknown) => {
          ticketError = err;
          // No token: the pod refuses this attempt, and `connect_error`
          // below decides what follows.
          cb({});
        }
      );
    };

    const wire = (p: RoomProviderLike) => {
      p.socket.on("yjs-access", (payload: unknown) => {
        if (gone) return;
        const v = (payload ?? {}) as { access?: unknown; reason?: unknown };
        if (v.access !== "edit" && v.access !== "read") return;
        attempt = 0;
        events.access({
          access: v.access,
          ...(typeof v.reason === "string" ? { reason: v.reason } : {}),
        });
      });
      p.on("sync", (synced: unknown) => {
        if (!gone && synced === true) events.synced();
      });
      p.on("status", (s: unknown) => {
        const status = (s as { status?: unknown } | null)?.status;
        if (!gone && status === "disconnected") events.offline();
      });
      p.socket.on("disconnect", (reason: unknown) => {
        // The pod closed the socket itself (the session it was bound to
        // expired, the person lost the pod): socket.io does not come back.
        if (!gone && reason === "io server disconnect")
          events.refused("unauthorized");
      });
      p.socket.on("connect_error", () => {
        if (gone) return;
        // Still active: a transport failure socket.io retries by itself.
        if (p.socket.active) {
          events.offline();
          return;
        }
        // The pod refused the handshake. A ticket we could not get decides
        // why; with a ticket in hand it is the pod's no.
        const error = ticketError;
        ticketError = null;
        if (error !== null) ticketFailed(error, () => p.connect());
        else events.refused("unauthorized");
      });
    };

    const begin = () => {
      fetchTicket().then(
        async (t) => {
          if (gone) return;
          attempt = 0;
          first = t;
          try {
            const p = await options.createProvider({
              url: options.url,
              room: t.room,
              doc,
              awareness,
              auth,
            });
            if (gone) {
              p.destroy();
              return;
            }
            provider = p;
            wire(p);
            p.connect();
          } catch {
            if (!gone) events.refused("failed");
          }
        },
        (err: unknown) => ticketFailed(err, begin)
      );
    };

    begin();

    return {
      destroy() {
        gone = true;
        if (timer !== null) clearTimer(timer);
        timer = null;
        const p = provider;
        provider = null;
        p?.destroy();
      },
    };
  };
}

/**
 * The relay's write-back door: the room's markdown saved to the PAGE's
 * document (`documents.update`, `collab: true`: the room's leader writing
 * back, as the desktop does), compare-and-set on `baseRevision`. A CONFLICT
 * (someone else wrote since) is `conflict`; any other failure `failed`.
 */
export function roomWriteBackThrough(
  documentId: string,
  update: (input: {
    documentId: string;
    delta: { content: string }[];
    baseRevision: number;
    collab: true;
  }) => Promise<unknown>
): RoomWriteBack {
  return async ({ markdown, baseRevision }) => {
    let answer: unknown;
    try {
      answer = await update({
        documentId,
        delta: [{ content: markdown }],
        baseRevision,
        collab: true,
      });
    } catch (error) {
      const code =
        error && typeof error === "object"
          ? (error as { data?: { code?: unknown } | null }).data?.code
          : undefined;
      return {
        ok: false,
        refused: code === "CONFLICT" ? "conflict" : "failed",
      };
    }
    const revision = (answer as { revision?: unknown } | null)?.revision;
    return typeof revision === "number" &&
      Number.isInteger(revision) &&
      revision > 0
      ? { ok: true, revision }
      : { ok: false, refused: "failed" };
  };
}
