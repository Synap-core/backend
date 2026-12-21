/**
 * THE reads of an app's room (frame contract: the `room` surface of the frame
 * read door; founder, 20 Dec 2026, the room package, plan 958051ce). A room
 * drawn outside the pod's own sites (a pod app's room, through the SDK's
 * room handlers) asks its reads through the pod's one frame read door with
 * `{kind: "room", channelId}`; the door answers only these, as the person,
 * whatever the app asks.
 *
 * Version 1 of an app's room: its messages, the agents' questions (asks)
 * and the requests (proposals) in it. No reactions, pins, threads, search,
 * `/` menu or images: those are the room cell's (frame contract 50) and join
 * this list on purpose, here, with its test.
 *
 * Every read that names a channel is PINNED to the room's own channel
 * (`roomFrameReads(channelId)`): an app's room reads its one conversation,
 * never another one by id. Two reads name an object by id and cannot be
 * pinned to the channel: one question (`sessions.ask`) and one request
 * (`proposals.get`), each on the person's own floor and the key's grant,
 * the same as the room cell reads them.
 *
 * Pure and dependency-free, like the rest of this leaf.
 */
import type { CellBridgeDeclaredReads } from "./declared-reads.js";
import type { CellBridgeReadOp } from "./read-ops.js";

/** The ops of an app's room that read its ONE channel (pinned to it). */
export const ROOM_SURFACE_CHANNEL_READS = [
  "chat.channel",
  "chat.messages",
  "chat.members",
  "chat.mentionables",
  "chat.proposals",
  "sessions.room",
] as const satisfies readonly CellBridgeReadOp[];

/** The ops of an app's room that name one object by id, or none. */
export const ROOM_SURFACE_OTHER_READS = [
  "sessions.ask",
  "proposals.get",
  "users.me",
] as const satisfies readonly CellBridgeReadOp[];

/** Every op an app's room reads. */
export const ROOM_SURFACE_READ_OPS: readonly CellBridgeReadOp[] = [
  ...ROOM_SURFACE_CHANNEL_READS,
  ...ROOM_SURFACE_OTHER_READS,
];

/**
 * What each op of an app's room needs the CALLER'S KEY to hold (founder
 * decision, finding aaacfde6: a room read is bounded by the room, never by the
 * pod). Every op needs `channel.read` (the room itself); an op that reads
 * another kind of row needs that kind's read too. The pod door refuses a key
 * that lacks one with 403 naming it (`missing`), never an empty answer. An op
 * that reads the viewer alone (`users.me`) needs nothing more. An app's
 * request for access to a room, and the SDK's room handlers, list these.
 *
 * `proposals.get` and `sessions.ask` name one object by id: the pod also ties
 * it to the room (a request filed from this channel; a session of this
 * channel, or one whose ask this channel embeds) and applies the grant's
 * read clause to the row.
 */
export const ROOM_SURFACE_GRANT = {
  "chat.channel": ["channel.read"],
  "chat.messages": ["channel.read"],
  "chat.members": ["channel.read"],
  "chat.mentionables": ["channel.read"],
  "chat.proposals": ["channel.read", "proposal.read"],
  "sessions.room": ["channel.read", "session.read"],
  "proposals.get": ["channel.read", "proposal.read"],
  "sessions.ask": ["channel.read", "session.read"],
  "users.me": [],
} as const satisfies Record<
  (typeof ROOM_SURFACE_CHANNEL_READS | typeof ROOM_SURFACE_OTHER_READS)[number],
  readonly string[]
>;

/**
 * The room surface's declaration for `channelId`: each channel read pinned to
 * that channel, the others as they are.
 */
export function roomFrameReads(channelId: string): CellBridgeDeclaredReads {
  return [
    ...ROOM_SURFACE_CHANNEL_READS.map((op) => ({
      op,
      params: { channelId },
    })),
    ...ROOM_SURFACE_OTHER_READS.map((op) => ({ op })),
  ];
}
