/**
 * A frame SENDS in a channel and sees the turn it starts (frame contract 34,
 * decision 75771780 "Chat inside a renderer frame"): the live op
 * `chat.send`, relayed by the host, so a frame with no network and no token
 * can talk in the room its host page shows.
 *
 *   frame  -- synap:turn:send / cancel (window) -->  host  -- POST /api/chat/turns (as the person) -->  pod
 *   frame  <-- synap:turn:event / failed / done (reply port) --  host  <-- the turn's SSE stream --
 *
 * This file is the contract only: the messages, their caps, their parsers,
 * and the reader of the pod's turn stream. The host's relay (pod admin) and
 * the frame's transport (the room cell) each import it, so neither spells a
 * message on its own.
 *
 * Rules the relay keeps (stated here so every relay keeps the same ones):
 *   - the channel is one the HOST gave the frame, never the frame's own
 *     pick: THE channel the host page shows (by the host's own route), or,
 *     where the host lets the frame start one (contract 52, the command bar:
 *     `newConversation`), a NEW conversation the pod makes, in the space and
 *     project of the host's page (pod-wide on a page with no space); its id
 *     comes back in the turn's first event (`start`, `channelId`), and only
 *     then may the frame name it (`channelId`) to keep talking there. A send
 *     that names a channel the host did not give is answered
 *     `failed: no-access`, never sent;
 *   - the author is the signed-in person: the host sends through the
 *     governed door every person's client uses (`POST /api/chat/turns`, the
 *     `channels.sendMessage` procedure), with the person's session; the pod
 *     checks the person may write in that channel. A frame never holds a
 *     token and never names a workspace, a project or an agent;
 *   - a frame whose installed cell does not declare `chat.send` (its
 *     `writes`, `cellMaySendChat`) gets no turn message answered;
 *   - one turn in flight per frame: a `send` while one runs is answered
 *     `failed: busy`, never queued;
 *   - every relayed `event` is the pod's own turn event (the `data` of the
 *     stream's `data-synap-turn` part), unchanged, tagged with the
 *     `clientRequestId` of the send it answers; the turn ends with exactly
 *     one `done` or one `failed`;
 *   - a malformed frame message (`parseFrameTurnMessage` answers
 *     `violation`) ends the frame's turn relay: a message is never dropped in
 *     silence.
 *
 * Like the live room, only a renderer bundle from source `synap` may declare
 * `chat.send` (`FRAME_ROOM_SOURCE`, `parseDeclaredWrites` with `liveOps`): a
 * message is the person's own words, sent with the person's power, never a
 * proposal.
 */

import { FRAME_CHAT_SEND_OP } from "./live-room.js";

export { FRAME_CHAT_SEND_OP };

/** The turn messages' own version (every message carries `v`). */
export const FRAME_TURN_PROTOCOL_VERSION = 1 as const;

/** The longest message a frame may send (the contract's `text` rule). */
export const FRAME_TURN_MAX_TEXT_CHARS = 4000;
/** The longest `clientRequestId` (the send's retry key). */
export const FRAME_TURN_MAX_REQUEST_ID_CHARS = 128;
/** The longest channel id a send may name (a UUID is 36). */
const FRAME_TURN_MAX_CHANNEL_ID_CHARS = 64;
/** The largest turn event the host relays, as JSON (a step can be long). */
export const FRAME_TURN_MAX_EVENT_CHARS = 256 * 1024;

/** The turn message types, by direction. */
export const FRAME_TURN_SEND_TYPE = "synap:turn:send" as const;
export const FRAME_TURN_CANCEL_TYPE = "synap:turn:cancel" as const;
export const FRAME_TURN_EVENT_TYPE = "synap:turn:event" as const;
export const FRAME_TURN_FAILED_TYPE = "synap:turn:failed" as const;
export const FRAME_TURN_DONE_TYPE = "synap:turn:done" as const;

/** Every turn message type (both directions), for the contract's shape. */
export const FRAME_TURN_MESSAGE_TYPES = [
  FRAME_TURN_SEND_TYPE,
  FRAME_TURN_CANCEL_TYPE,
  FRAME_TURN_EVENT_TYPE,
  FRAME_TURN_FAILED_TYPE,
  FRAME_TURN_DONE_TYPE,
] as const;

/**
 * The fields a `send` may carry (contract 52 added `channelId` and
 * `newConversation`): its retry key, its text, and where it goes, either a
 * channel the host gave the frame or a new conversation, never both. Neither:
 * the channel the host page shows.
 */
export const FRAME_TURN_SEND_FIELDS = [
  "clientRequestId",
  "text",
  "channelId",
  "newConversation",
] as const;

/**
 * Why a send did not run to its end:
 *   - `refused`: the pod refused the message (its shape, its size);
 *   - `no-access`: the person may not write here (or is signed out), or
 *     the frame named a channel its host did not give it, or asked for a new
 *     conversation where its host starts none;
 *   - `busy`: a turn of this frame is still running;
 *   - `network`: the pod could not be reached, or answered an error;
 *   - `interrupted`: the stream stopped before the turn ended (the message
 *     and the answer are kept by the pod: the frame reads the room again).
 */
export const FRAME_TURN_FAILURES = [
  "refused",
  "no-access",
  "busy",
  "network",
  "interrupted",
] as const;
export type FrameTurnFailure = (typeof FRAME_TURN_FAILURES)[number];

/** The pod's turn event kinds (`TurnStreamEvent` in the headless protocol). */
export const FRAME_TURN_EVENT_KINDS = [
  "start",
  "step",
  "delta",
  "proposal",
  "complete",
  "error",
] as const;
export type FrameTurnEventKind = (typeof FRAME_TURN_EVENT_KINDS)[number];

/**
 * One turn event, as the pod streams it: its kind, its place in the turn
 * (`seq`), the turn and the channel, and the kind's own fields, unchanged.
 */
export type FrameTurnEvent = {
  type: FrameTurnEventKind;
  seq: number;
  turnId: string;
  channelId: string;
} & Record<string, unknown>;

/** What a frame sends its host. */
export type FrameTurnFrameMessage =
  | {
      type: typeof FRAME_TURN_SEND_TYPE;
      v: 1;
      /** The send's retry key: the same key never runs twice. */
      clientRequestId: string;
      text: string;
      /**
       * Keep talking in a channel the host GAVE this frame: the page's, or a
       * new conversation's (its `start` event's `channelId`). Absent: the
       * page's channel.
       */
      channelId?: string;
      /** Start a NEW conversation (never with `channelId`). */
      newConversation?: true;
    }
  | { type: typeof FRAME_TURN_CANCEL_TYPE; v: 1; clientRequestId: string };

/** What a host sends the frame (on its reply port). */
export type FrameTurnHostMessage =
  | {
      type: typeof FRAME_TURN_EVENT_TYPE;
      v: 1;
      clientRequestId: string;
      event: FrameTurnEvent;
    }
  | {
      type: typeof FRAME_TURN_FAILED_TYPE;
      v: 1;
      clientRequestId: string;
      reason: FrameTurnFailure;
      /** The pod's words, when it said why (shown, never parsed). */
      message?: string;
    }
  | { type: typeof FRAME_TURN_DONE_TYPE; v: 1; clientRequestId: string };

/**
 * A parse: `null` when the data is not a turn message at all (another
 * message: the bridge's), `ok` with the message, or a `violation` naming the
 * broken rule (the relay ends).
 */
export type FrameTurnParse<M> =
  null | { ok: true; message: M } | { ok: false; violation: string };

const TURN_PREFIX = "synap:turn:";

function isPlainObject(v: unknown): v is Record<string, unknown> {
  if (v === null || typeof v !== "object" || Array.isArray(v)) return false;
  const proto = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
}

function turnType(data: unknown): string | null {
  if (!isPlainObject(data)) return null;
  const type = data.type;
  return typeof type === "string" && type.startsWith(TURN_PREFIX) ? type : null;
}

function requestIdProblem(type: string, id: unknown): string | null {
  if (typeof id !== "string" || id.trim().length === 0) {
    return `${type} must carry its clientRequestId.`;
  }
  if (id.length > FRAME_TURN_MAX_REQUEST_ID_CHARS) {
    return `${type}: the clientRequestId is too long (at most ${FRAME_TURN_MAX_REQUEST_ID_CHARS} characters).`;
  }
  return null;
}

/** A frame's turn message, checked against the contract (the host's side). */
export function parseFrameTurnMessage(
  data: unknown
): FrameTurnParse<FrameTurnFrameMessage> {
  const type = turnType(data);
  if (type === null) return null;
  const msg = data as Record<string, unknown>;
  if (msg.v !== FRAME_TURN_PROTOCOL_VERSION) {
    return {
      ok: false,
      violation: `${type} must say v: ${FRAME_TURN_PROTOCOL_VERSION}.`,
    };
  }
  const idProblem = requestIdProblem(type, msg.clientRequestId);
  switch (type) {
    case FRAME_TURN_SEND_TYPE: {
      if (idProblem) return { ok: false, violation: idProblem };
      if (typeof msg.text !== "string" || msg.text.trim().length === 0) {
        return { ok: false, violation: `${type} must carry the text to send.` };
      }
      if (msg.text.length > FRAME_TURN_MAX_TEXT_CHARS) {
        return {
          ok: false,
          violation: `${type} is too long (${msg.text.length} characters; at most ${FRAME_TURN_MAX_TEXT_CHARS}).`,
        };
      }
      const names = msg.channelId !== undefined;
      const starts = msg.newConversation !== undefined;
      if (
        names &&
        (typeof msg.channelId !== "string" ||
          msg.channelId.trim().length === 0 ||
          msg.channelId.length > FRAME_TURN_MAX_CHANNEL_ID_CHARS)
      ) {
        return {
          ok: false,
          violation: `${type}: channelId must be the id of a channel the host gave this frame.`,
        };
      }
      if (starts && msg.newConversation !== true) {
        return {
          ok: false,
          violation: `${type}: newConversation is true, or absent.`,
        };
      }
      if (names && starts) {
        return {
          ok: false,
          violation: `${type} names a channel or starts a new conversation, never both.`,
        };
      }
      return {
        ok: true,
        message: {
          type,
          v: 1,
          clientRequestId: msg.clientRequestId as string,
          text: msg.text,
          ...(names ? { channelId: msg.channelId as string } : {}),
          ...(starts ? { newConversation: true as const } : {}),
        },
      };
    }
    case FRAME_TURN_CANCEL_TYPE:
      if (idProblem) return { ok: false, violation: idProblem };
      return {
        ok: true,
        message: {
          type,
          v: 1,
          clientRequestId: msg.clientRequestId as string,
        },
      };
    default:
      return {
        ok: false,
        violation: `"${type}" is not a message a frame sends about a turn.`,
      };
  }
}

/**
 * The pod's turn event, or null when `value` is not one: a known kind, a
 * whole `seq` of 0 or more, a turn id (empty for a channel that answers
 * nothing in the turn: its one `complete`) and a channel id.
 */
export function frameTurnEventOf(value: unknown): FrameTurnEvent | null {
  if (!isPlainObject(value)) return null;
  const { type, seq, turnId, channelId } = value;
  if (
    typeof type !== "string" ||
    !(FRAME_TURN_EVENT_KINDS as readonly string[]).includes(type) ||
    typeof seq !== "number" ||
    !Number.isInteger(seq) ||
    seq < 0 ||
    typeof turnId !== "string" ||
    typeof channelId !== "string" ||
    channelId.length === 0
  ) {
    return null;
  }
  return value as FrameTurnEvent;
}

/** A host's turn message, checked against the contract (the frame's side). */
export function parseHostTurnMessage(
  data: unknown
): FrameTurnParse<FrameTurnHostMessage> {
  const type = turnType(data);
  if (type === null) return null;
  const msg = data as Record<string, unknown>;
  if (msg.v !== FRAME_TURN_PROTOCOL_VERSION) {
    return {
      ok: false,
      violation: `${type} must say v: ${FRAME_TURN_PROTOCOL_VERSION}.`,
    };
  }
  const idProblem = requestIdProblem(type, msg.clientRequestId);
  if (idProblem) return { ok: false, violation: idProblem };
  const clientRequestId = msg.clientRequestId as string;
  switch (type) {
    case FRAME_TURN_EVENT_TYPE: {
      const event = frameTurnEventOf(msg.event);
      if (!event) {
        return {
          ok: false,
          violation: `${type} carries no turn event this frame knows.`,
        };
      }
      return { ok: true, message: { type, v: 1, clientRequestId, event } };
    }
    case FRAME_TURN_FAILED_TYPE: {
      const reason = msg.reason;
      if (
        typeof reason !== "string" ||
        !(FRAME_TURN_FAILURES as readonly string[]).includes(reason)
      ) {
        return {
          ok: false,
          violation: `${type} carries a reason this frame does not know.`,
        };
      }
      return {
        ok: true,
        message: {
          type,
          v: 1,
          clientRequestId,
          reason: reason as FrameTurnFailure,
          ...(typeof msg.message === "string" && msg.message
            ? { message: msg.message.slice(0, 500) }
            : {}),
        },
      };
    }
    case FRAME_TURN_DONE_TYPE:
      return { ok: true, message: { type, v: 1, clientRequestId } };
    default:
      return {
        ok: false,
        violation: `"${type}" is not a message a host sends about a turn.`,
      };
  }
}

/**
 * The failure an HTTP answer of the turn door stands for (its body read as
 * the person's words elsewhere): 401 / 403 / 404 the person may not write
 * there, 400 / 413 / 422 the pod refused the message, 409 / 429 a turn is
 * already running, anything else the pod could not answer.
 */
export function frameTurnFailureOfStatus(status: number): FrameTurnFailure {
  if (status === 401 || status === 403 || status === 404) return "no-access";
  if (status === 400 || status === 413 || status === 422) return "refused";
  if (status === 409 || status === 429) return "busy";
  return "network";
}

/**
 * A reader of the pod's turn stream (`POST /api/chat/turns`, its replay
 * `GET /turns/:id/events`: the AI SDK UI message stream v1, one
 * `data: <json>` line per part, parts separated by a blank line). It keeps
 * only the `data-synap-turn` parts, whose `data` is the turn event; the
 * generic text parts repeat what the events say. Chunks may cut a line
 * anywhere: the reader keeps the unfinished tail for the next push.
 */
export function createFrameTurnStreamReader(): {
  push(chunk: string): FrameTurnEvent[];
  finish(): FrameTurnEvent[];
} {
  let tail = "";
  const eventsOf = (line: string): FrameTurnEvent[] => {
    const trimmed = line.trim();
    if (!trimmed.startsWith("data:")) return [];
    const payload = trimmed.slice(5).trim();
    if (!payload || payload === "[DONE]") return [];
    if (payload.length > FRAME_TURN_MAX_EVENT_CHARS) return [];
    let part: unknown;
    try {
      part = JSON.parse(payload);
    } catch {
      return [];
    }
    if (!isPlainObject(part) || part.type !== "data-synap-turn") return [];
    const event = frameTurnEventOf(part.data);
    return event ? [event] : [];
  };
  return {
    push(chunk) {
      const text = tail + chunk;
      const lines = text.split(/\r?\n/);
      tail = lines.pop() ?? "";
      return lines.flatMap(eventsOf);
    },
    finish() {
      const rest = tail;
      tail = "";
      return eventsOf(rest);
    },
  };
}

/** Whether a cell's declared writes ask for `chat.send`. */
export function declaresChatSend(writes: unknown): boolean {
  return (
    Array.isArray(writes) &&
    writes.some(
      (w) =>
        isPlainObject(w) && (w as { op?: unknown }).op === FRAME_CHAT_SEND_OP
    )
  );
}

/**
 * May a host relay this cell's turns? Only when its stored row (as
 * `widgetDefinitions.get` answers it) declares `chat.send` AND is still as a
 * person installed it (`trustLevel: "installed"`): only a renderer bundle
 * from Synap may store a live op (the bundle install's source check), and
 * any other write over that row demotes it, so code changed by another door
 * never sends as the person. The same rule as `cellMayAct`.
 */
export function cellMaySendChat(row: unknown): boolean {
  if (!isPlainObject(row)) return false;
  return row.trustLevel === "installed" && declaresChatSend(row.writes);
}
