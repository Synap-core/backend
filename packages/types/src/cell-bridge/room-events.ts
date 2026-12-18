/**
 * The LIVE ROOM in a frame (frame contract 46; founder, 18 Dec 2026, the room
 * wave, plan 6491f645, gap 2): what other people and agents do in the channel
 * a host page shows reaches the room cell's frame while it is open, with no
 * socket in the frame.
 *
 *   pod  -- socket.io /presence (channel:<id> room + the person's own room) -->  host
 *   host -- synap:room-event (reply port) -->  frame
 *
 * The frame has no network, no token and no ticket, so the HOST listens: pod
 * admin opens its own `/presence` socket on a presence ticket, joins the
 * page's channel room (`channel:<id>`, the pod's room gate: only a person who
 * may read the channel gets in, re-checked while the socket stays open) and
 * hands each event of that channel to the frame as ONE message type,
 * `synap:room-event` (`FrameRoomEventMessage`), built by ONE function
 * (`frameRoomEventOf`) so every host relays the same events the same way.
 *
 * Which pod events become which kind (`FRAME_ROOM_SOCKET_EVENTS`):
 *   `chat:message`          → `message`          a message was posted (by
 *                                                anyone: a person, an agent,
 *                                                the system), its persisted
 *                                                row as the pod sent it;
 *   `chat:message:changed`  → `message-changed`  a message was edited,
 *                                                deleted, reacted to or
 *                                                (un)pinned: the frame reads
 *                                                that message again;
 *   `teammate:answering`    → `answering`        an agent started answering
 *                                                (the "answering…" line);
 *   `branch_decision`       → `branch`           the orchestrator handed work
 *                                                to a specialist;
 *   `route_to_channel`      → `route`            the orchestrator moved the
 *                                                conversation to a room.
 * Plus one the host makes itself: `resync`, sent when its socket came back
 * after being away (events may have been missed: the frame reads the room
 * again). Nothing else is relayed: a stream chunk or a step of another
 * person's turn is not (the frame sees that turn's reply as its `message`).
 *
 * Rules every relay keeps (stated here so every relay keeps the same ones):
 *   - ONE channel: the channel is THE channel the host page shows, by the
 *     host's own route, never a frame's word (the frame sends nothing on
 *     this protocol). The person's own room carries every channel they read,
 *     so an event is relayed ONLY when the channel it names (`channelId`,
 *     or the older `threadId`, or its message's) IS the page's;
 *     `frameRoomEventOf` answers null for any other, and for one that names
 *     no channel at all (it cannot be proven this room's).
 *   - only what the viewer may see: the host hears only what the pod sends
 *     the person (their own room, and the channel room the pod's gate let
 *     them join); it adds nothing.
 *   - only to a frame whose installed cell may talk in that channel (the
 *     same rule as `chat.send`, `cellMaySendChat`): the room's own cell.
 *   - the same event once: the pod may deliver one event through both rooms
 *     (the channel's and the person's own); the host drops an exact repeat
 *     it relayed a moment ago.
 *   - the payload is plain JSON, capped (`FRAME_ROOM_EVENT_MAX_PAYLOAD_CHARS`):
 *     a `message` over the cap goes without its row (`message` absent: the
 *     frame reads it), a `branch` or `route` over it is not relayed.
 *
 * Its own type, never a `synap:room:` one (`live-room.ts` ends a document's
 * room on an unknown `synap:room:` message) nor a `synap:chat:` or
 * `synap:turn:` one (their parsers answer `violation` on an unknown type). A
 * frame built before 46 ignores it: an unknown type is not its.
 *
 * Pure and dependency-free (imports nothing).
 */

/** The room-event messages' own version (every message carries `v`). */
export const FRAME_ROOM_EVENT_PROTOCOL_VERSION = 1 as const;

/** Host → frame (reply port): one event of the page's channel. */
export const FRAME_ROOM_EVENT_TYPE = "synap:room-event" as const;

/** The kinds of event a frame may receive, in contract order. */
export const FRAME_ROOM_EVENT_KINDS = [
  "message",
  "message-changed",
  "answering",
  "branch",
  "route",
  "resync",
] as const;
export type FrameRoomEventKind = (typeof FRAME_ROOM_EVENT_KINDS)[number];

/**
 * The pod's socket events a host relays, and the kind each becomes. The
 * names are the pod's own (`SERVER_CONVERSATION_EVENTS`, packages/api
 * `realtime/socket-events.ts`); the host subscribes to exactly these.
 */
export const FRAME_ROOM_SOCKET_EVENTS = {
  "chat:message": "message",
  "chat:message:changed": "message-changed",
  "teammate:answering": "answering",
  branch_decision: "branch",
  route_to_channel: "route",
} as const satisfies Record<string, Exclude<FrameRoomEventKind, "resync">>;
export type FrameRoomSocketEvent = keyof typeof FRAME_ROOM_SOCKET_EVENTS;

/** Every socket event a host listens to for the room, in table order. */
export const FRAME_ROOM_SOCKET_EVENT_NAMES = Object.freeze(
  Object.keys(FRAME_ROOM_SOCKET_EVENTS)
) as readonly FrameRoomSocketEvent[];

/** What changed on a message (`chat:message:changed`'s `change`). */
export const FRAME_ROOM_MESSAGE_CHANGES = [
  "edited",
  "deleted",
  "reaction",
  "pin",
] as const;
export type FrameRoomMessageChange =
  (typeof FRAME_ROOM_MESSAGE_CHANGES)[number];

/**
 * The largest payload one event carries, as JSON (a message's row, a branch
 * decision, a routing): 256 KiB, the turn event's cap.
 */
export const FRAME_ROOM_EVENT_MAX_PAYLOAD_CHARS = 256 * 1024;
/** The longest id (a channel, a message, an agent) an event names. */
export const FRAME_ROOM_EVENT_MAX_ID_CHARS = 128;
/** How deep a payload's JSON may nest. */
export const FRAME_ROOM_EVENT_MAX_DEPTH = 32;

/** A plain JSON object (a message's row, a decision, a routing). */
export type FrameRoomEventJson = { [key: string]: FrameRoomEventJsonValue };
export type FrameRoomEventJsonValue =
  | string
  | number
  | boolean
  | null
  | FrameRoomEventJsonValue[]
  | FrameRoomEventJson;

/** One event of the page's channel. */
export type FrameRoomEvent =
  /**
   * A message was posted. `message` is its persisted row as the pod sent it
   * (`id`, `role`, `content`, `userId`, `timestamp`, `metadata`…); absent
   * when it was over the cap: the frame reads the room's messages again.
   */
  | { kind: "message"; messageId: string; message?: FrameRoomEventJson }
  /** A message was edited, deleted, reacted to or (un)pinned: read it again. */
  | {
      kind: "message-changed";
      messageId: string;
      change: FrameRoomMessageChange;
    }
  /** An agent started answering (`triggerMessageId`: the message it answers). */
  | {
      kind: "answering";
      teammateId: string;
      triggerMessageId: string | null;
    }
  /** The orchestrator handed work to a specialist (the pod's `decision`). */
  | { kind: "branch"; messageId: string | null; decision: FrameRoomEventJson }
  /** The orchestrator moved the conversation to a room (the pod's `routing`). */
  | { kind: "route"; messageId: string | null; routing: FrameRoomEventJson }
  /** The host's socket came back after being away: read the room again. */
  | { kind: "resync" };

/** Host → frame: `synap:room-event`. */
export interface FrameRoomEventMessage {
  type: typeof FRAME_ROOM_EVENT_TYPE;
  v: 1;
  /** The page's channel (the frame may check it is the one it draws). */
  channelId: string;
  event: FrameRoomEvent;
}

/**
 * A parse of what reached the frame:
 *   null              not a room event (another protocol's): not ours;
 *   { ok: true }      the message, checked;
 *   { ok: false }     a room event that breaks the contract: the frame shows
 *                     it as a failure of its live room and reads the room
 *                     again; it never applies a part of it.
 */
export type FrameRoomEventParse =
  | null
  | { ok: true; message: FrameRoomEventMessage }
  | { ok: false; violation: string };

function isPlainObject(v: unknown): v is Record<string, unknown> {
  if (v === null || typeof v !== "object" || Array.isArray(v)) return false;
  const proto = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
}

function isId(v: unknown): v is string {
  return (
    typeof v === "string" &&
    v.length > 0 &&
    v.length <= FRAME_ROOM_EVENT_MAX_ID_CHARS
  );
}

/** Why `value` is not plain JSON within the depth cap, or null. */
function jsonProblem(value: unknown, depth: number): string | null {
  if (depth > FRAME_ROOM_EVENT_MAX_DEPTH) return "is nested too deeply";
  if (value === null || typeof value === "string" || typeof value === "boolean")
    return null;
  if (typeof value === "number")
    return Number.isFinite(value) ? null : "holds a number that is not finite";
  if (Array.isArray(value)) {
    for (const item of value) {
      const p = jsonProblem(item, depth + 1);
      if (p) return p;
    }
    return null;
  }
  if (isPlainObject(value)) {
    for (const key of Object.keys(value)) {
      if (key === "__proto__" || key === "constructor" || key === "prototype")
        return `has a "${key}" key`;
      const p = jsonProblem(value[key], depth + 1);
      if (p) return p;
    }
    return null;
  }
  return "is not JSON";
}

/**
 * A pod payload as plain JSON within the cap (the host's side): the socket
 * hands parsed JSON already, a Date or an undefined inside is turned into
 * what JSON makes of it. null when it is not an object, cannot be made JSON,
 * or is over the cap.
 */
function plainPayload(value: unknown): FrameRoomEventJson | null {
  if (!isPlainObject(value)) return null;
  let json: string;
  try {
    json = JSON.stringify(value);
  } catch {
    return null;
  }
  if (json.length > FRAME_ROOM_EVENT_MAX_PAYLOAD_CHARS) return null;
  const copy: unknown = JSON.parse(json);
  return isPlainObject(copy) && jsonProblem(copy, 0) === null
    ? (copy as FrameRoomEventJson)
    : null;
}

/**
 * The channel a pod event names: `channelId`, else the older `threadId`,
 * else its message's (`message.channelId` / `message.threadId`). null when
 * it names none, or names two that differ (it cannot be proven one room's).
 */
export function frameRoomEventChannelOf(payload: unknown): string | null {
  if (!isPlainObject(payload)) return null;
  const named: string[] = [];
  for (const v of [payload.channelId, payload.threadId]) {
    if (v !== undefined && v !== null) {
      if (!isId(v)) return null;
      named.push(v);
    }
  }
  const message = payload.message;
  if (isPlainObject(message)) {
    for (const v of [message.channelId, message.threadId]) {
      if (v !== undefined && v !== null) {
        if (!isId(v)) return null;
        named.push(v);
      }
    }
  }
  if (named.length === 0) return null;
  return named.every((id) => id === named[0]) ? named[0]! : null;
}

function nullableId(v: unknown): string | null | undefined {
  if (v === undefined || v === null) return null;
  return isId(v) ? v : undefined;
}

/**
 * The ONE builder of a relayed event (the host's side): the message the host
 * posts to the frame for pod socket event `socketEvent` with `payload`, or
 * null when it is not relayed: an event outside `FRAME_ROOM_SOCKET_EVENTS`,
 * one about ANOTHER channel than `channelId` (the page's), one that names no
 * channel, or a payload that breaks its kind's shape.
 */
export function frameRoomEventOf(
  socketEvent: string,
  payload: unknown,
  channelId: string
): FrameRoomEventMessage | null {
  if (!isId(channelId)) return null;
  if (
    !Object.prototype.hasOwnProperty.call(FRAME_ROOM_SOCKET_EVENTS, socketEvent)
  )
    return null;
  if (frameRoomEventChannelOf(payload) !== channelId) return null;
  const data = payload as Record<string, unknown>;
  const kind = FRAME_ROOM_SOCKET_EVENTS[socketEvent as FrameRoomSocketEvent];
  let event: FrameRoomEvent;
  switch (kind) {
    case "message": {
      const row = data.message;
      if (!isPlainObject(row) || !isId(row.id)) return null;
      const message = plainPayload(row);
      event = message
        ? { kind, messageId: row.id, message }
        : { kind, messageId: row.id };
      break;
    }
    case "message-changed": {
      if (!isId(data.messageId)) return null;
      if (
        !(FRAME_ROOM_MESSAGE_CHANGES as readonly unknown[]).includes(
          data.change
        )
      )
        return null;
      event = {
        kind,
        messageId: data.messageId,
        change: data.change as FrameRoomMessageChange,
      };
      break;
    }
    case "answering": {
      if (!isId(data.teammateId)) return null;
      const trigger = nullableId(data.triggerMessageId);
      if (trigger === undefined) return null;
      event = { kind, teammateId: data.teammateId, triggerMessageId: trigger };
      break;
    }
    case "branch":
    case "route": {
      const messageId = nullableId(data.messageId);
      if (messageId === undefined) return null;
      const body = plainPayload(
        kind === "branch" ? data.decision : data.routing
      );
      if (!body) return null;
      event =
        kind === "branch"
          ? { kind, messageId, decision: body }
          : { kind, messageId, routing: body };
      break;
    }
    default:
      return null;
  }
  return {
    type: FRAME_ROOM_EVENT_TYPE,
    v: FRAME_ROOM_EVENT_PROTOCOL_VERSION,
    channelId,
    event,
  };
}

/** The `resync` the host posts when its socket came back. */
export function frameRoomResync(channelId: string): FrameRoomEventMessage {
  return {
    type: FRAME_ROOM_EVENT_TYPE,
    v: FRAME_ROOM_EVENT_PROTOCOL_VERSION,
    channelId,
    event: { kind: "resync" },
  };
}

function payloadField(
  raw: unknown,
  what: string
): { ok: true; value: FrameRoomEventJson } | { ok: false; violation: string } {
  if (!isPlainObject(raw))
    return { ok: false, violation: `${what} must be a JSON object.` };
  const problem = jsonProblem(raw, 0);
  if (problem) return { ok: false, violation: `${what} ${problem}.` };
  const size = JSON.stringify(raw).length;
  if (size > FRAME_ROOM_EVENT_MAX_PAYLOAD_CHARS)
    return {
      ok: false,
      violation: `${what} is too large (${size} characters; at most ${FRAME_ROOM_EVENT_MAX_PAYLOAD_CHARS}).`,
    };
  return { ok: true, value: raw as FrameRoomEventJson };
}

/** An id, or null; undefined when it is neither (absent included: the frame's side is strict). */
function idOrNull(v: unknown): string | null | undefined {
  if (v === null) return null;
  return isId(v) ? v : undefined;
}

function parseEvent(
  raw: unknown
): { ok: true; event: FrameRoomEvent } | { ok: false; violation: string } {
  const bad = (violation: string) => ({ ok: false as const, violation });
  if (!isPlainObject(raw)) return bad("its event must be an object.");
  const where = `a "${String(raw.kind)}" event`;
  switch (raw.kind) {
    case "message": {
      if (!isId(raw.messageId)) return bad(`${where} must name its messageId.`);
      if (raw.message === undefined)
        return {
          ok: true,
          event: { kind: "message", messageId: raw.messageId },
        };
      const row = payloadField(raw.message, `${where}'s message`);
      if (!row.ok) return row;
      if (row.value.id !== raw.messageId)
        return bad(`${where}'s message is not the message it names.`);
      return {
        ok: true,
        event: {
          kind: "message",
          messageId: raw.messageId,
          message: row.value,
        },
      };
    }
    case "message-changed": {
      if (!isId(raw.messageId)) return bad(`${where} must name its messageId.`);
      if (
        !(FRAME_ROOM_MESSAGE_CHANGES as readonly unknown[]).includes(raw.change)
      )
        return bad(
          `${where} must say its change (${FRAME_ROOM_MESSAGE_CHANGES.join(", ")}).`
        );
      return {
        ok: true,
        event: {
          kind: "message-changed",
          messageId: raw.messageId,
          change: raw.change as FrameRoomMessageChange,
        },
      };
    }
    case "answering": {
      if (!isId(raw.teammateId))
        return bad(`${where} must name its teammateId.`);
      const trigger = idOrNull(raw.triggerMessageId);
      if (trigger === undefined)
        return bad(`${where}'s triggerMessageId must be an id or null.`);
      return {
        ok: true,
        event: {
          kind: "answering",
          teammateId: raw.teammateId,
          triggerMessageId: trigger,
        },
      };
    }
    case "branch":
    case "route": {
      const messageId = idOrNull(raw.messageId);
      if (messageId === undefined)
        return bad(`${where}'s messageId must be an id or null.`);
      const key = raw.kind === "branch" ? "decision" : "routing";
      const body = payloadField(raw[key], `${where}'s ${key}`);
      if (!body.ok) return body;
      return {
        ok: true,
        event:
          raw.kind === "branch"
            ? { kind: "branch", messageId, decision: body.value }
            : { kind: "route", messageId, routing: body.value },
      };
    }
    case "resync":
      return { ok: true, event: { kind: "resync" } };
    default:
      return bad(
        `its event's kind must be one of ${FRAME_ROOM_EVENT_KINDS.join(", ")}.`
      );
  }
}

/**
 * A message the HOST sent, checked (the frame's side: the room cell's live
 * room). Only the fields of the contract are kept.
 */
export function parseFrameRoomEventMessage(data: unknown): FrameRoomEventParse {
  if (!isPlainObject(data) || data.type !== FRAME_ROOM_EVENT_TYPE) return null;
  const type = FRAME_ROOM_EVENT_TYPE;
  if (data.v !== FRAME_ROOM_EVENT_PROTOCOL_VERSION)
    return {
      ok: false,
      violation: `${type} must say v: ${FRAME_ROOM_EVENT_PROTOCOL_VERSION}.`,
    };
  if (!isId(data.channelId))
    return { ok: false, violation: `${type} must name its channelId.` };
  const event = parseEvent(data.event);
  if (!event.ok) return { ok: false, violation: `${type}: ${event.violation}` };
  return {
    ok: true,
    message: {
      type,
      v: FRAME_ROOM_EVENT_PROTOCOL_VERSION,
      channelId: data.channelId,
      event: event.event,
    },
  };
}
