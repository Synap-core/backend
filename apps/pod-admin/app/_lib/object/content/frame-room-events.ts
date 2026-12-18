/**
 * The host's side of the live room in a frame (frame contract 46,
 * `@synap-core/types/cell-bridge` `room-events.ts`): what happens in the
 * channel the page shows (a message, a change to one, an agent answering, a
 * branch, a route) reaches the room cell's frame while it runs, as
 * `synap:room-event` messages, with no socket in the frame.
 *
 * ONE `/presence` socket per relay, on a presence ticket (pod admin holds the
 * Kratos cookie, never a token: `realtime.presenceTicket`, a fresh one per
 * connect, as `attention-live.ts`). On each connect it asks the pod to join
 * the page's channel room (`join-room channel:<id>`): the pod's room gate
 * admits only a person who may read the channel, and its sweep takes the
 * socket out of the room when that stops. The socket also hears the person's
 * own room, which carries every channel they read: `frameRoomEventOf` keeps
 * only the page's channel's events.
 *
 * Rules (the contract's, kept here):
 *   - the channel is the page's (`channelId`), never a frame's word;
 *   - an event is relayed once: the pod may send it through both rooms (the
 *     channel's and the person's own), an exact repeat within
 *     `ROOM_EVENT_REPEAT_MS` is dropped (never a `message-changed`: the same
 *     change twice can be two facts, a reaction added then taken back);
 *   - after the socket was away (a reconnect), the frame is told `resync`
 *     (it reads the room again: what happened meanwhile was not heard);
 *   - a socket that cannot connect is not an error on the page: the room
 *     still works on its own turns and reads; a refused handshake is tried
 *     again on the console's back-off (`attentionRetryDelay`).
 *
 * Pure of React and of socket.io: the page passes `open` (socket.io) and
 * `askTicket` (the tRPC mutation), so the rules are tested without a pod
 * (`frame-room-events.test.ts`).
 */

import {
  FRAME_ROOM_SOCKET_EVENT_NAMES,
  frameRoomEventOf,
  frameRoomResync,
  type FrameRoomEventMessage,
} from "@synap-core/types/cell-bridge";
import {
  ATTENTION_STABLE_MS,
  attentionRetryDelay,
} from "../../../(admin)/components/attention-live";

/** How long an exact repeat of a relayed event is taken for the same one. */
export const ROOM_EVENT_REPEAT_MS = 10_000;
/** The most recent events remembered for that check. */
export const ROOM_EVENT_REPEAT_MAX = 200;

/** What socket.io hands `auth` on each connect attempt. */
type AuthCallback = (data: Record<string, unknown>) => void;

/** The slice of a socket.io client socket the relay uses. */
export interface RoomEventsSocket {
  on(event: string, listener: (...args: unknown[]) => void): unknown;
  emit(event: string, ...args: unknown[]): unknown;
  /** False once the pod refused the handshake: socket.io does not retry. */
  readonly active: boolean;
  connect(): unknown;
  disconnect(): unknown;
}

/** Opens the socket: `io(`${url}/presence`, { path: "/socket.io/", auth })`. */
export type OpenRoomEventsSocket = (
  auth: (cb: AuthCallback) => void
) => RoomEventsSocket | Promise<RoomEventsSocket>;

type SetTimer = (fn: () => void, ms: number) => unknown;
type ClearTimer = (handle: unknown) => void;

/** `realtime.presenceTicket`'s answer, as the handshake takes it. */
function ticketAuth(answer: unknown): Record<string, unknown> {
  if (!answer || typeof answer !== "object") return {};
  const a = answer as Record<string, unknown>;
  if (
    typeof a.ticket !== "string" ||
    !a.ticket.startsWith("synap_pt_") ||
    typeof a.userId !== "string" ||
    a.userId.length === 0
  )
    return {};
  return { userId: a.userId, token: a.ticket };
}

/** The room a socket joins for the page's channel. */
export function channelRoomOf(channelId: string): string {
  return `channel:${channelId}`;
}

/**
 * Start relaying the page's channel to the frame (`post`); returns its stop.
 */
export function startFrameRoomEvents(options: {
  /** The channel the PAGE shows (its route). */
  channelId: string;
  open: OpenRoomEventsSocket;
  /** `realtime.presenceTicket.mutate`. */
  askTicket(): Promise<unknown>;
  /** Hand one message to the frame (its reply port). */
  post(message: FrameRoomEventMessage): void;
  now?: () => number;
  setTimer?: SetTimer;
  clearTimer?: ClearTimer;
  /** The jitter draw (tests); `Math.random` otherwise. */
  random?: () => number;
}): () => void {
  const { channelId, post } = options;
  const now = options.now ?? Date.now;
  const setTimer: SetTimer =
    options.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
  const clearTimer: ClearTimer =
    options.clearTimer ??
    ((h) => clearTimeout(h as ReturnType<typeof setTimeout>));
  const random = options.random ?? Math.random;

  let gone = false;
  let socket: RoomEventsSocket | null = null;
  let retry: unknown = null;
  let attempt = 0;
  let connectedBefore = false;
  let connectedAt = 0;
  /** Recently relayed events (their JSON), oldest first, with when. */
  const recent = new Map<string, number>();

  const relayOnce = (message: FrameRoomEventMessage) => {
    // A change to a message is a new fact each time (a reaction added, then
    // taken back, is the same event twice): always relayed, and re-reading a
    // message twice is harmless.
    if (message.event.kind === "message-changed") {
      post(message);
      return;
    }
    const at = now();
    // Oldest first: forget what is past the window, and past the cap.
    for (const [key, seen] of recent) {
      if (
        at - seen < ROOM_EVENT_REPEAT_MS &&
        recent.size < ROOM_EVENT_REPEAT_MAX
      )
        break;
      recent.delete(key);
    }
    const key = JSON.stringify(message.event);
    const seen = recent.get(key);
    if (seen !== undefined && at - seen < ROOM_EVENT_REPEAT_MS) return;
    recent.delete(key);
    recent.set(key, at);
    post(message);
  };

  const reconnectLater = (s: RoomEventsSocket, wait: number) => {
    if (gone || retry !== null) return;
    retry = setTimer(() => {
      retry = null;
      if (!gone) s.connect();
    }, wait);
  };

  const auth = (cb: AuthCallback) => {
    options.askTicket().then(
      (answer) => cb(ticketAuth(answer)),
      () => cb({})
    );
  };

  const wire = (s: RoomEventsSocket) => {
    for (const name of FRAME_ROOM_SOCKET_EVENT_NAMES) {
      s.on(name, (payload: unknown) => {
        if (gone) return;
        const message = frameRoomEventOf(name, payload, channelId);
        if (message) relayOnce(message);
      });
    }
    s.on("connect", () => {
      if (gone) return;
      connectedAt = now();
      // Every connect is a new server socket: join the channel's room again.
      s.emit("join-room", channelRoomOf(channelId));
      // A reconnect: what happened while the socket was away is unknown.
      if (connectedBefore) post(frameRoomResync(channelId));
      connectedBefore = true;
    });
    s.on("disconnect", (reason: unknown) => {
      if (gone) return;
      const held = now() - connectedAt >= ATTENTION_STABLE_MS;
      if (held) attempt = 0;
      // Only a close by the pod (its max age, the session ended): socket.io
      // retries every other cause by itself, and our own stop is `gone`.
      if (reason !== "io server disconnect") return;
      if (held) {
        reconnectLater(s, 0);
        return;
      }
      reconnectLater(s, attentionRetryDelay(attempt, random));
      attempt += 1;
    });
    s.on("connect_error", () => {
      // Still active: a transport failure socket.io retries by itself.
      if (gone || s.active || retry !== null) return;
      reconnectLater(s, attentionRetryDelay(attempt, random));
      attempt += 1;
    });
  };

  void Promise.resolve()
    .then(() => options.open(auth))
    .then(
      (s) => {
        if (gone) {
          s.disconnect();
          return;
        }
        socket = s;
        wire(s);
        s.connect();
      },
      () => {
        // The socket client could not load: the room stays as it was (its
        // own turns and reads), never an error on the page.
      }
    );

  return () => {
    gone = true;
    if (retry !== null) clearTimer(retry);
    retry = null;
    recent.clear();
    socket?.disconnect();
    socket = null;
  };
}
