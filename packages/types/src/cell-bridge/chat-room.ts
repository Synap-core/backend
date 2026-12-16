/**
 * The ROOM's reads and its read mark, carried to a frame (frame contract 37;
 * founder, 16 Dec 2026, the channel wave, plan b70cb81c, phase A): what the
 * app's one `RoomView` needs beyond the channel, its messages, its members
 * and the send (contract 34, `chat-turn.ts`) to draw the full room in a
 * renderer frame: its place, the composer's `@` and `#`, search in the room,
 * and the person's read mark. One door per need, shared by the app and the
 * frame (never a frame-only fork):
 *
 *   `chat.channel` + `includePlace`  `chat.getChannel` answers a lean `place`
 *                                    (`ChatChannelPlace`): the room's header
 *                                    trail with no `projects.get` /
 *                                    `workspaces.get`;
 *   `chat.mentionables`              `chat.listMentionables`
 *                                    (`ChatMentionablesAnswer`): people and
 *                                    agents for `@`, records, views,
 *                                    documents, channels and projects for
 *                                    `#`, ranked by the query, capped;
 *   `chat.search`                    `chat.searchMessages` in that channel;
 *   live op `chat.markRead`          the person's own read mark, relayed by
 *                                    the host (`chat.markChannelRead`).
 *
 * Every read here is Synap-only (`CELL_BRIDGE_SYNAP_ONLY_READ_OPS`) and on
 * the viewer's floor (the channel visibility rule first, then each kind's
 * own visibility rule). The read mark, like `chat.send`, is declared only by
 * a renderer bundle from Synap (`FRAME_ROOM_SOURCE`).
 *
 * THE READ MARK. The frame sends `synap:chat:read` (no channel id: the
 * channel is THE channel the host page shows, by the host's own route); the
 * host, when the frame's installed cell may mark read (`cellMayMarkRead`),
 * calls `chat.markChannelRead` for that channel AS THE PERSON and answers
 * `synap:chat:read:done` (`ok`). Rules the relay keeps:
 *   - a frame whose cell does not declare `chat.markRead` gets no answer;
 *   - one mark in flight per frame: a mark sent while one runs is folded
 *     into it (answered once), never a violation (a room marks read often);
 *   - a malformed message (`parseFrameChatMessage` answers `violation`) is
 *     answered `ok: false`, never dropped in silence.
 * The messages use their own prefix (`synap:chat:`), never the turn's
 * (`synap:turn:`): an older host ends its turn relay on an unknown turn
 * message.
 *
 * Pure: imports only the live table's op name.
 */

import { FRAME_CHAT_MARK_READ_OP } from "./live-room.js";

export { FRAME_CHAT_MARK_READ_OP };

// ── The place (`chat.channel` with `includePlace`) ──────────────────────────

/** One part of where a channel lives, named on the viewer's floor. */
export interface ChatChannelPlacePart {
  id: string;
  name: string;
}

/**
 * Where a channel lives, for the room's header trail: its space and its
 * project, each named only when the viewer may read it (the space by
 * membership or pod visibility, the project by its own visibility rule).
 * `null` = the channel has none, or the viewer may not read it: the trail
 * leaves that part out. What the channel BELONGS to (a session, a record) is
 * `chat.getChannel`'s `linkedObject`, unchanged.
 */
export interface ChatChannelPlace {
  workspace: ChatChannelPlacePart | null;
  project: ChatChannelPlacePart | null;
}

// ── The composer's `@` and `#` (`chat.mentionables`) ───────────────────────

/**
 * What `chat.listMentionables` can answer, named as the app's composer names
 * them (`ChatParticipantKind`): people and agents for `@`, the things a
 * message may reference for `#`.
 */
export const CHAT_MENTIONABLE_KINDS = [
  "human",
  "ai_agent",
  "entity",
  "view",
  "document",
  "channel",
  "project",
] as const;
export type ChatMentionableKind = (typeof CHAT_MENTIONABLE_KINDS)[number];

/** The kinds the `@` menu names (the `mentionables` list). */
export const CHAT_MENTION_KINDS: readonly ChatMentionableKind[] = [
  "human",
  "ai_agent",
];
/** The kinds the `#` menu names (the `hashables` list). */
export const CHAT_REFERENCE_KINDS: readonly ChatMentionableKind[] = [
  "entity",
  "view",
  "document",
  "channel",
  "project",
];

/** The most items one list of the answer carries (each list on its own). */
export const CHAT_MENTIONABLES_MAX_LIMIT = 50;
/** The items one list carries when the reader names no limit. */
export const CHAT_MENTIONABLES_DEFAULT_LIMIT = 20;
/** The longest query matched (longer is cut, never refused). */
export const CHAT_MENTIONABLES_MAX_QUERY_CHARS = 200;

/**
 * One item of the composer's menus, in the app's own shape
 * (`ChatParticipant` minus the colour slot, which the app derives from the
 * id): a person or an agent (`id` = the user id, picked as `@Name`), or a
 * thing (`id` = `<marker kind>:<id>`, `insertText` = its
 * `[[kind:id|label]] ` marker, so the sent message draws it as a chip).
 */
export interface ChatMentionable {
  id: string;
  name: string;
  kind: ChatMentionableKind;
  avatarUrl?: string;
  /** A record's kind slug, a view's type: the menu's icon. */
  entityType?: string;
  insertText?: string;
}

/**
 * `chat.listMentionables`' answer: `mentionables` (people and agents, for
 * `@`: the room's members first, then its space's members and agents) and
 * `hashables` (records, views, documents, channels and projects, for `#`:
 * of the channel's space, pod-wide when it has none). Each list is ranked by
 * the query and holds at most the asked limit.
 */
export interface ChatMentionablesAnswer {
  mentionables: ChatMentionable[];
  hashables: ChatMentionable[];
}

// ── Search in the room (`chat.search`) ──────────────────────────────────────

/** The most hits one `chat.search` read carries (`chat.searchMessages`' own cap). */
export const CHAT_SEARCH_FRAME_MAX_LIMIT = 50;

// ── The read mark (live op `chat.markRead`) ─────────────────────────────────

/** The read-mark messages' own version (every message carries `v`). */
export const FRAME_CHAT_PROTOCOL_VERSION = 1 as const;

/** Frame → host: mark the page's channel read for the person. */
export const FRAME_CHAT_READ_TYPE = "synap:chat:read" as const;
/** Host → frame (reply port): the mark ran (`ok`) or did not. */
export const FRAME_CHAT_READ_DONE_TYPE = "synap:chat:read:done" as const;

/** Every read-mark message type (both directions), for the contract's shape. */
export const FRAME_CHAT_MESSAGE_TYPES = [
  FRAME_CHAT_READ_TYPE,
  FRAME_CHAT_READ_DONE_TYPE,
] as const;

export type FrameChatFrameMessage = {
  type: typeof FRAME_CHAT_READ_TYPE;
  v: 1;
};
export type FrameChatHostMessage = {
  type: typeof FRAME_CHAT_READ_DONE_TYPE;
  v: 1;
  ok: boolean;
};

/**
 * A parse: `null` when the data is not a chat message at all (another
 * message: the bridge's, a turn's), `ok` with the message, or a `violation`
 * naming the broken rule.
 */
export type FrameChatParse<M> =
  null | { ok: true; message: M } | { ok: false; violation: string };

const CHAT_PREFIX = "synap:chat:";

function isPlainObject(v: unknown): v is Record<string, unknown> {
  if (v === null || typeof v !== "object" || Array.isArray(v)) return false;
  const proto = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
}

function chatType(data: unknown): string | null {
  if (!isPlainObject(data)) return null;
  const type = data.type;
  return typeof type === "string" && type.startsWith(CHAT_PREFIX) ? type : null;
}

/** A frame's chat message, checked against the contract (the host's side). */
export function parseFrameChatMessage(
  data: unknown
): FrameChatParse<FrameChatFrameMessage> {
  const type = chatType(data);
  if (type === null) return null;
  const msg = data as Record<string, unknown>;
  if (msg.v !== FRAME_CHAT_PROTOCOL_VERSION) {
    return {
      ok: false,
      violation: `${type} must say v: ${FRAME_CHAT_PROTOCOL_VERSION}.`,
    };
  }
  if (type !== FRAME_CHAT_READ_TYPE) {
    return {
      ok: false,
      violation: `"${type}" is not a message a frame sends about a channel.`,
    };
  }
  // No channel id is ever read: the channel is the host page's.
  return { ok: true, message: { type, v: 1 } };
}

/** A host's chat message, checked against the contract (the frame's side). */
export function parseHostChatMessage(
  data: unknown
): FrameChatParse<FrameChatHostMessage> {
  const type = chatType(data);
  if (type === null) return null;
  const msg = data as Record<string, unknown>;
  if (msg.v !== FRAME_CHAT_PROTOCOL_VERSION) {
    return {
      ok: false,
      violation: `${type} must say v: ${FRAME_CHAT_PROTOCOL_VERSION}.`,
    };
  }
  if (type !== FRAME_CHAT_READ_DONE_TYPE) {
    return {
      ok: false,
      violation: `"${type}" is not a message a host sends about a channel.`,
    };
  }
  if (typeof msg.ok !== "boolean") {
    return { ok: false, violation: `${type} must say ok: true or false.` };
  }
  return { ok: true, message: { type, v: 1, ok: msg.ok } };
}

/** Whether a cell's declared writes ask for `chat.markRead`. */
export function declaresChatMarkRead(writes: unknown): boolean {
  return (
    Array.isArray(writes) &&
    writes.some(
      (w) =>
        isPlainObject(w) &&
        (w as { op?: unknown }).op === FRAME_CHAT_MARK_READ_OP
    )
  );
}

/**
 * May a host mark the page's channel read for this cell's frame? Only when
 * its stored row (as `widgetDefinitions.get` answers it) declares
 * `chat.markRead` AND is still as a person installed it (`trustLevel:
 * "installed"`): only a renderer bundle from Synap may store a live op, and
 * any other write over that row demotes it. The same rule as
 * `cellMaySendChat`.
 */
export function cellMayMarkRead(row: unknown): boolean {
  if (!isPlainObject(row)) return false;
  return row.trustLevel === "installed" && declaresChatMarkRead(row.writes);
}
