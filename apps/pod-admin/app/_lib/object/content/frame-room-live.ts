/**
 * A frame's live room, assembled: the relay (`frame-room-relay.ts`) on the
 * page's connection (`frame-room-socket.ts`) through y-socket.io. Loaded
 * only when a frame whose cell declares `document.room` starts
 * (`use-frame-room.ts` imports it on demand), so a page that draws no live
 * document never downloads Yjs or the socket client.
 */

import {
  postToFrame,
  type CellBridgeTarget,
} from "@synap-core/types/cell-bridge";
import {
  createFrameRoomRelay,
  type FrameRoomRelay,
  type FrameRoomRelayEnd,
  type RoomUser,
} from "./frame-room-relay";
import {
  roomWriteBackThrough,
  socketRoomConnection,
  type RoomProviderLike,
} from "./frame-room-socket";

/** The room a frame may be handed: the page's document, for one cell. */
export interface FrameRoomTarget {
  /** The document the PAGE shows (its route), never a frame's word. */
  documentId: string;
  /** The cell type key the room is relayed to (the ticket door checks it). */
  forCell: string;
  /** The installed cell's editor schema (its config), for the handshake. */
  editorSchema?: number;
  /**
   * The frame only SEES the room (it draws a proposed state): the relay
   * answers `read` and takes no update or write-back from it.
   */
  readOnly?: boolean;
}

export function startFrameRoom(options: {
  target: FrameRoomTarget;
  /** The frame's window now (a restarted frame is another one). */
  frame(): CellBridgeTarget | null;
  /** The pod's public origin. */
  url: string;
  askTicket(input: { documentId: string; forCell: string }): Promise<unknown>;
  /** `documents.update`, as the person (the room's write-back). */
  updateDocument(input: {
    documentId: string;
    delta: { content: string }[];
    baseRevision: number;
    collab: true;
  }): Promise<unknown>;
  user: RoomUser | null;
  onEnd(end: FrameRoomRelayEnd): void;
}): FrameRoomRelay {
  const { target } = options;
  return createFrameRoomRelay({
    post: (message) => {
      const frame = options.frame();
      if (frame) postToFrame(frame, message);
    },
    user: options.user,
    onEnd: options.onEnd,
    ...(target.readOnly ? { readOnly: true } : {}),
    writeBack: roomWriteBackThrough(target.documentId, options.updateDocument),
    open: socketRoomConnection({
      url: options.url,
      documentId: target.documentId,
      forCell: target.forCell,
      ...(target.editorSchema !== undefined
        ? { editorSchema: target.editorSchema }
        : {}),
      askTicket: options.askTicket,
      createProvider: async ({ url, room, doc, awareness, auth }) => {
        const { SocketIOProvider } = await import("y-socket.io");
        const provider = new SocketIOProvider(
          url,
          room,
          doc,
          // No BroadcastChannel: the page's document changes only from the
          // pod and from the frame while it may edit, never from another tab.
          { autoConnect: false, awareness, disableBc: true },
          // A function: socket.io calls it on every attempt, so every
          // reconnect carries a fresh ticket.
          { auth }
        );
        const adapter: RoomProviderLike = {
          socket: {
            on: (event, listener) => provider.socket.on(event, listener),
            get active() {
              return provider.socket.active;
            },
          },
          on: (event, listener) => provider.on(event, listener),
          connect: () => provider.connect(),
          destroy: () => provider.destroy(),
        };
        return adapter;
      },
    }),
  });
}
