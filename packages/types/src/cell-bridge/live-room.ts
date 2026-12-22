/**
 * The LIVE ROOM a module frame may join (frame contract v6, design
 * 03ceae14 §2): the one shared document its host page shows, relayed by the
 * host, so a frame with no network (`connect-src blob:`, no socket, no token,
 * no ticket) can edit it live with the people already in it.
 *
 *   frame (Y.Doc_f)  <-- synap:room:* on the reply port -->  host (Y.Doc_h + the pod's /yjs socket)
 *
 * This file is the contract only: the op a cell declares, the messages, their
 * caps and their parsers. The host's relay (pod admin) and the frame's
 * provider (the editor kit layer) each import it, so neither spells a message
 * on its own.
 *
 * Rules the relay keeps (stated here so every relay keeps the same ones):
 *   - the room is THE document the host page shows, by the host's own route:
 *     no frame message carries a document id, and none is read;
 *   - a frame whose cell does not declare `document.room` (its `writes`) gets
 *     no room message answered;
 *   - while the server's verdict is `read`, the host applies no frame update
 *     (the server drops them anyway: `yjs-server.ts` read sockets);
 *   - the FRAME is the room participant, not the host (decision A): the
 *     host keeps no awareness state of its own (`setLocalState(null)`) and
 *     publishes the frame's presence under the frame document's clientID,
 *     which `open` carries (`clientId`); a clientId another client already
 *     holds in the room's awareness is a violation;
 *   - presence sets ONLY the `cursor` field of that state: the frame never
 *     sets `user` (the host stamps the person);
 *   - the host relays every room client's awareness to the frame except the
 *     frame's own, so the frame's view of the room equals the room's;
 *   - a violation (`parseFrameRoomMessage` answers `violation`, or the rate
 *     gate says no) CLOSES the relay and shows a failure: an edit is never
 *     dropped in silence;
 *   - SEED and WRITE-BACK (decision A, the desktop's D-collab): the stored
 *     markdown stays canonical and ONE client of the room seeds it and
 *     writes it back, the leader: the lowest Yjs client id among the room's
 *     awareness states (`pickLeader`). The frame decides it alone, over the
 *     awareness the host relays plus its own clientId (no message: the host
 *     holds no state of its own, so the frame's view is the room's). The
 *     leading frame seeds the room from the stored markdown it reads through
 *     the `documents.get` bridge read (no room message: the seed is an edit
 *     like any other), and sends its markdown as `writeback`. The host runs
 *     a writeback only while the verdict is `edit` (else it answers
 *     `refused: "failed"`), on the documentId of its own route, as the person, through
 *     the door the desktop's write-back uses: `documents.update { delta:
 *     [{content}], baseRevision, collab: true }` (CONFLICT → `conflict`,
 *     anything else → `failed`). One in flight per relay: a second
 *     `writeback` before its `written` is a violation.
 *
 * In v1 only a renderer bundle from source `synap` may declare
 * `document.room` (`FRAME_ROOM_SOURCE`): a room write is direct, the person's
 * own edit power, not a proposal like a frame's entity write.
 *
 * Pure and dependency-free (imports nothing), so the renderables leaf may read
 * it (`renderables.test.ts`, `LEAF_OUTSIDE_FILES`).
 */

/** The op a cell declares (in its `writes`) to join its anchor's live room. */
export const FRAME_ROOM_OP = "document.room" as const;

/**
 * The op a cell declares (in its `writes`) to send a message in the channel
 * its host page shows and see the turn it starts (frame contract 34,
 * `chat-turn.ts`: the messages, the parsers and the relay's rules). Named
 * here so the live table stays this file's, and this file imports nothing.
 */
export const FRAME_CHAT_SEND_OP = "chat.send" as const;

/**
 * The op a cell declares (in its `writes`) to mark the channel its host page
 * shows as read, for the person (frame contract 37, `chat-room.ts`: the
 * message and the relay's rules): the person's own state, written direct
 * (`chat.markChannelRead`), never a proposal.
 */
export const FRAME_CHAT_MARK_READ_OP = "chat.markRead" as const;

/**
 * The op a cell declares (in its `writes`) to have the HOST record the
 * microphone and hand it the transcript (frame contract 57,
 * `frame-dictation.ts`: the messages and the rules). Audio never crosses.
 */
export const FRAME_DICTATE_OP = "dictate" as const;

/**
 * The LIVE ops: declared like writes (`CellBridgeDeclaredWrite`), relayed by
 * the host, never sent through `synap:mutate`. The ceiling, like the read and
 * write tables: no op outside it is declared or answered.
 */
export const CELL_BRIDGE_LIVE_OPS = {
  [FRAME_ROOM_OP]: {},
  [FRAME_CHAT_SEND_OP]: {},
  [FRAME_CHAT_MARK_READ_OP]: {},
  [FRAME_DICTATE_OP]: {},
} as const;

export type CellBridgeLiveOp = keyof typeof CELL_BRIDGE_LIVE_OPS;

/** Every live op, in table order. */
export const CELL_BRIDGE_LIVE_OP_NAMES = Object.freeze(
  Object.keys(CELL_BRIDGE_LIVE_OPS)
) as readonly CellBridgeLiveOp[];

/** True only for an op in the live table (own keys only). */
export function isCellBridgeLiveOp(op: unknown): op is CellBridgeLiveOp {
  return (
    typeof op === "string" &&
    Object.prototype.hasOwnProperty.call(CELL_BRIDGE_LIVE_OPS, op)
  );
}

/**
 * The only bundle source whose cells may declare a live op (`document.room`,
 * `chat.send`, `chat.markRead`, `dictate`).
 */
export const FRAME_ROOM_SOURCE = "synap" as const;

/** The room messages' own version (every message carries `v`). */
export const FRAME_ROOM_PROTOCOL_VERSION = 1 as const;

/** The largest Yjs update a frame may send: 1 MiB. */
export const FRAME_ROOM_MAX_UPDATE_BYTES = 1024 * 1024;
/** The largest presence (its cursor, as JSON): 4 KiB. */
export const FRAME_ROOM_MAX_PRESENCE_CHARS = 4 * 1024;
/** The most presence messages a frame may send in one second. */
export const FRAME_ROOM_MAX_PRESENCE_PER_SECOND = 20;
/** The largest Yjs clientID (an unsigned 32-bit integer). */
export const FRAME_ROOM_MAX_CLIENT_ID = 0xffffffff;
/** The largest markdown a write-back carries: 2 Mi characters. */
export const FRAME_ROOM_MAX_WRITEBACK_CHARS = 2 * 1024 * 1024;
/**
 * The largest update the HOST hands the frame (the document's whole state
 * on open, an awareness update): 16 MiB. A bigger one is a failure the frame
 * shows, never a half document.
 */
export const FRAME_ROOM_MAX_HOST_UPDATE_BYTES = 16 * 1024 * 1024;

/** The room message types, by direction. */
export const FRAME_ROOM_OPEN_TYPE = "synap:room:open" as const;
export const FRAME_ROOM_UPDATE_TYPE = "synap:room:update" as const;
export const FRAME_ROOM_PRESENCE_TYPE = "synap:room:presence" as const;
export const FRAME_ROOM_CLOSE_TYPE = "synap:room:close" as const;
export const FRAME_ROOM_STATE_TYPE = "synap:room:state" as const;
export const FRAME_ROOM_AWARENESS_TYPE = "synap:room:awareness" as const;
export const FRAME_ROOM_WRITEBACK_TYPE = "synap:room:writeback" as const;
export const FRAME_ROOM_WRITTEN_TYPE = "synap:room:written" as const;

/** Every room message type (both directions), for the contract's shape. */
export const FRAME_ROOM_MESSAGE_TYPES = [
  FRAME_ROOM_OPEN_TYPE,
  FRAME_ROOM_UPDATE_TYPE,
  FRAME_ROOM_PRESENCE_TYPE,
  FRAME_ROOM_CLOSE_TYPE,
  FRAME_ROOM_STATE_TYPE,
  FRAME_ROOM_AWARENESS_TYPE,
  FRAME_ROOM_WRITEBACK_TYPE,
  FRAME_ROOM_WRITTEN_TYPE,
] as const;

/** A JSON value (a Yjs relative position, as `Y.relativePositionToJSON` gives it). */
export type FrameRoomJson =
  | string
  | number
  | boolean
  | null
  | FrameRoomJson[]
  | { [key: string]: FrameRoomJson };

/** The frame's caret: two Yjs relative positions as JSON, or none. */
export type FrameRoomCursor = {
  anchor: FrameRoomJson;
  head: FrameRoomJson;
} | null;

/** Frame → host. */
export type FrameRoomFrameMessage =
  /** "Join the room of my anchor" (no id: the host's page decides). */
  | {
      type: typeof FRAME_ROOM_OPEN_TYPE;
      v: 1;
      /** The frame's Y.Doc clientID: the host publishes its presence under it. */
      clientId: number;
    }
  /** A Yjs update of the frame's document. */
  | { type: typeof FRAME_ROOM_UPDATE_TYPE; v: 1; update: Uint8Array }
  /** The frame's caret; the host sets only its awareness `cursor`. */
  | { type: typeof FRAME_ROOM_PRESENCE_TYPE; v: 1; cursor: FrameRoomCursor }
  /** Release the room. */
  | { type: typeof FRAME_ROOM_CLOSE_TYPE; v: 1 }
  /**
   * The leader's markdown of the room, to save over `baseRevision` (the
   * revision the room holds). Never carries a document id.
   */
  | {
      type: typeof FRAME_ROOM_WRITEBACK_TYPE;
      v: 1;
      markdown: string;
      baseRevision: number;
    };

/**
 * Why a member reads only: `editor-outdated` (the room's schema stamp is
 * newer than this editor), `load-failed` (the room could not load and takes
 * no write). Absent: the person may only read this document. The server's
 * `yjs-access` reasons, carried as they are.
 */
export const FRAME_ROOM_READ_REASONS = [
  "editor-outdated",
  "load-failed",
] as const;
export type FrameRoomReadReason = (typeof FRAME_ROOM_READ_REASONS)[number];

/** Why the host could not open the room at all. */
export const FRAME_ROOM_REFUSALS = [
  "unauthorized",
  "not-found",
  "failed",
] as const;
export type FrameRoomRefusal = (typeof FRAME_ROOM_REFUSALS)[number];

/** What the host says about the room. */
export type FrameRoomState =
  | { status: "connecting" }
  | { status: "synced" }
  | { status: "offline" }
  | { status: "access"; access: "edit" }
  | { status: "access"; access: "read"; reason?: FrameRoomReadReason }
  | { status: "refused"; reason: FrameRoomRefusal };

/**
 * Why the host did not save a write-back: `conflict` (something else wrote
 * the document since `baseRevision`), `failed` (anything else, a verdict
 * that is not `edit` included).
 */
export const FRAME_ROOM_WRITE_REFUSALS = ["conflict", "failed"] as const;
export type FrameRoomWriteRefusal = (typeof FRAME_ROOM_WRITE_REFUSALS)[number];

/** Host → frame. */
export type FrameRoomHostMessage =
  | { type: typeof FRAME_ROOM_STATE_TYPE; v: 1; state: FrameRoomState }
  /** A Yjs update of the host's document (its whole state on open). */
  | { type: typeof FRAME_ROOM_UPDATE_TYPE; v: 1; update: Uint8Array }
  /** `encodeAwarenessUpdate` of the OTHER clients, so their carets draw. */
  | { type: typeof FRAME_ROOM_AWARENESS_TYPE; v: 1; update: Uint8Array }
  /**
   * The answer to a write-back: saved, with the new revision (the next
   * `baseRevision`), or not, with why (`FRAME_ROOM_WRITE_REFUSALS`).
   */
  | { type: typeof FRAME_ROOM_WRITTEN_TYPE; v: 1; revision: number }
  | {
      type: typeof FRAME_ROOM_WRITTEN_TYPE;
      v: 1;
      refused: FrameRoomWriteRefusal;
    };

const isRevision = (v: unknown): v is number =>
  typeof v === "number" && Number.isSafeInteger(v) && v > 0;

/**
 * What a parse of one message gives:
 *   null              not a room message (another protocol's): not ours;
 *   { ok: true }      the message, checked;
 *   { ok: false }     a room message that breaks the contract (an unknown
 *                     room type, a wrong version, a malformed or oversize
 *                     field): the relay CLOSES and shows `violation`.
 */
export type FrameRoomParse<M> =
  null | { ok: true; message: M } | { ok: false; violation: string };

const ROOM_PREFIX = "synap:room:";

function isPlainObject(v: unknown): v is Record<string, unknown> {
  if (!v || typeof v !== "object" || Array.isArray(v)) return false;
  const proto = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
}

/**
 * A Uint8Array from any realm (a message port clones it into the receiver's
 * realm, a test may build it in another): checked by its tag, never by
 * `instanceof` alone.
 */
function isBytes(v: unknown): v is Uint8Array {
  return (
    !!v &&
    typeof v === "object" &&
    ArrayBuffer.isView(v) &&
    Object.prototype.toString.call(v) === "[object Uint8Array]"
  );
}

/** Why `value` is not plain JSON, or null. */
function jsonProblem(value: unknown, depth: number): string | null {
  if (depth > 8) return "is nested too deeply";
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
      if (key === "__proto__" || key === "constructor")
        return `has a "${key}" key`;
      const p = jsonProblem(value[key], depth + 1);
      if (p) return p;
    }
    return null;
  }
  return "is not JSON";
}

/** The room type of `data`, or null when it is not a room message at all. */
function roomType(data: unknown): string | null {
  if (!isPlainObject(data)) return null;
  const type = data.type;
  return typeof type === "string" && type.startsWith(ROOM_PREFIX) ? type : null;
}

function bytesField(
  data: Record<string, unknown>,
  max: number,
  what: string
): { ok: true; update: Uint8Array } | { ok: false; violation: string } {
  const update = data.update;
  if (!isBytes(update))
    return { ok: false, violation: `${what} must carry its update as bytes.` };
  if (update.byteLength === 0)
    return { ok: false, violation: `${what} carries an empty update.` };
  if (update.byteLength > max)
    return {
      ok: false,
      violation: `${what} is too large (${update.byteLength} bytes; at most ${max}).`,
    };
  return { ok: true, update };
}

/**
 * A message a FRAME sent, checked against the contract (the host's side).
 * Only the fields of the contract are kept: anything else the frame put on
 * the message (a document id, a user) is dropped, never read.
 */
export function parseFrameRoomMessage(
  data: unknown
): FrameRoomParse<FrameRoomFrameMessage> {
  const type = roomType(data);
  if (type === null) return null;
  const msg = data as Record<string, unknown>;
  if (msg.v !== FRAME_ROOM_PROTOCOL_VERSION)
    return {
      ok: false,
      violation: `${type} must say v: ${FRAME_ROOM_PROTOCOL_VERSION}.`,
    };
  switch (type) {
    case FRAME_ROOM_OPEN_TYPE: {
      const clientId = msg.clientId;
      if (
        typeof clientId !== "number" ||
        !Number.isInteger(clientId) ||
        clientId < 0 ||
        clientId > FRAME_ROOM_MAX_CLIENT_ID
      )
        return {
          ok: false,
          violation: `${type} must carry its document's clientId (a whole number from 0 to ${FRAME_ROOM_MAX_CLIENT_ID}).`,
        };
      return { ok: true, message: { type, v: 1, clientId } };
    }
    case FRAME_ROOM_CLOSE_TYPE:
      return { ok: true, message: { type, v: 1 } };
    case FRAME_ROOM_UPDATE_TYPE: {
      const b = bytesField(msg, FRAME_ROOM_MAX_UPDATE_BYTES, type);
      if (!b.ok) return b;
      return { ok: true, message: { type, v: 1, update: b.update } };
    }
    case FRAME_ROOM_PRESENCE_TYPE: {
      const cursor = msg.cursor;
      if (cursor === null)
        return { ok: true, message: { type, v: 1, cursor: null } };
      if (
        !isPlainObject(cursor) ||
        !("anchor" in cursor) ||
        !("head" in cursor)
      )
        return {
          ok: false,
          violation: `${type} must carry cursor { anchor, head } or null.`,
        };
      const anchor = cursor.anchor;
      const head = cursor.head;
      const problem = jsonProblem(anchor, 0) ?? jsonProblem(head, 0);
      if (problem)
        return { ok: false, violation: `${type}: the cursor ${problem}.` };
      const json = JSON.stringify({ anchor, head });
      if (json.length > FRAME_ROOM_MAX_PRESENCE_CHARS)
        return {
          ok: false,
          violation: `${type} is too large (${json.length} characters; at most ${FRAME_ROOM_MAX_PRESENCE_CHARS}).`,
        };
      return {
        ok: true,
        message: {
          type,
          v: 1,
          cursor: JSON.parse(json) as {
            anchor: FrameRoomJson;
            head: FrameRoomJson;
          },
        },
      };
    }
    case FRAME_ROOM_WRITEBACK_TYPE: {
      if (typeof msg.markdown !== "string")
        return { ok: false, violation: `${type} must carry its markdown.` };
      if (msg.markdown.length > FRAME_ROOM_MAX_WRITEBACK_CHARS)
        return {
          ok: false,
          violation: `${type} is too large (${msg.markdown.length} characters; at most ${FRAME_ROOM_MAX_WRITEBACK_CHARS}).`,
        };
      if (!isRevision(msg.baseRevision))
        return {
          ok: false,
          violation: `${type} must name its baseRevision (a whole number above 0).`,
        };
      return {
        ok: true,
        message: {
          type,
          v: 1,
          markdown: msg.markdown,
          baseRevision: msg.baseRevision,
        },
      };
    }
    default:
      return {
        ok: false,
        violation: `"${type}" is not a message a frame sends its room.`,
      };
  }
}

function parseRoomState(raw: unknown): FrameRoomState | null {
  if (!isPlainObject(raw)) return null;
  switch (raw.status) {
    case "connecting":
    case "synced":
    case "offline":
      return { status: raw.status };
    case "access":
      if (raw.access === "edit") return { status: "access", access: "edit" };
      if (raw.access !== "read") return null;
      if (raw.reason === undefined) return { status: "access", access: "read" };
      return (FRAME_ROOM_READ_REASONS as readonly unknown[]).includes(
        raw.reason
      )
        ? {
            status: "access",
            access: "read",
            reason: raw.reason as FrameRoomReadReason,
          }
        : null;
    case "refused":
      return (FRAME_ROOM_REFUSALS as readonly unknown[]).includes(raw.reason)
        ? { status: "refused", reason: raw.reason as FrameRoomRefusal }
        : null;
    default:
      return null;
  }
}

/**
 * A message the HOST sent, checked (the frame's side: its room provider).
 * Same three answers as `parseFrameRoomMessage`: a malformed host message
 * stops the frame's room (shown as a failure, never applied in part).
 */
export function parseHostRoomMessage(
  data: unknown
): FrameRoomParse<FrameRoomHostMessage> {
  const type = roomType(data);
  if (type === null) return null;
  const msg = data as Record<string, unknown>;
  if (msg.v !== FRAME_ROOM_PROTOCOL_VERSION)
    return {
      ok: false,
      violation: `${type} must say v: ${FRAME_ROOM_PROTOCOL_VERSION}.`,
    };
  switch (type) {
    case FRAME_ROOM_STATE_TYPE: {
      const state = parseRoomState(msg.state);
      return state
        ? { ok: true, message: { type, v: 1, state } }
        : {
            ok: false,
            violation: `${type} carries a state this frame does not know.`,
          };
    }
    case FRAME_ROOM_UPDATE_TYPE:
    case FRAME_ROOM_AWARENESS_TYPE: {
      const b = bytesField(msg, FRAME_ROOM_MAX_HOST_UPDATE_BYTES, type);
      if (!b.ok) return b;
      return { ok: true, message: { type, v: 1, update: b.update } };
    }
    case FRAME_ROOM_WRITTEN_TYPE: {
      const hasRevision = msg.revision !== undefined;
      const hasRefusal = msg.refused !== undefined;
      if (hasRevision && !hasRefusal && isRevision(msg.revision))
        return { ok: true, message: { type, v: 1, revision: msg.revision } };
      if (
        hasRefusal &&
        !hasRevision &&
        (FRAME_ROOM_WRITE_REFUSALS as readonly unknown[]).includes(msg.refused)
      )
        return {
          ok: true,
          message: {
            type,
            v: 1,
            refused: msg.refused as FrameRoomWriteRefusal,
          },
        };
      return {
        ok: false,
        violation: `${type} must carry a revision (a whole number above 0) or refused (conflict or failed), not both.`,
      };
    }
    default:
      return {
        ok: false,
        violation: `"${type}" is not a message a host sends a room.`,
      };
  }
}

/**
 * The presence rate gate of one relay: `allow(now)` is true while the frame
 * sent fewer than `FRAME_ROOM_MAX_PRESENCE_PER_SECOND` presences in the last
 * second (a sliding window). False is a violation: the relay closes.
 */
export function createFrameRoomPresenceGate(
  perSecond: number = FRAME_ROOM_MAX_PRESENCE_PER_SECOND
): { allow(now: number): boolean } {
  const sent: number[] = [];
  return {
    allow(now: number): boolean {
      while (sent.length > 0 && now - sent[0]! >= 1000) sent.shift();
      if (sent.length >= perSecond) return false;
      sent.push(now);
      return true;
    },
  };
}

/** Whether a cell's declared writes ask for the live room. */
export function declaresFrameRoom(writes: unknown): boolean {
  return (
    Array.isArray(writes) &&
    writes.some(
      (w) => isPlainObject(w) && (w as { op?: unknown }).op === FRAME_ROOM_OP
    )
  );
}
