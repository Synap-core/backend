/**
 * The host half of a frame's LIVE ROOM (frame contract v6, design 03ceae14
 * §2; the contract is `@synap-core/types/cell-bridge` `live-room.ts`).
 *
 *   frame (Y.Doc_f, its clientID)  <-- synap:room:* -->  this relay (Y.Doc_h, room Awareness)  <-->  the room connection (the pod's /yjs)
 *
 * The frame has no network, no token and no ticket. Pod admin holds the one
 * connection to the room of THE document its page shows, and this relay
 * carries the FRAME's document updates and presence into it, and the room's
 * back to the frame. Pure of React and of the network: the connection is
 * handed in (`OpenRoomConnection`: the page's y-socket.io provider, a fake in
 * tests), the way to the frame (`post`, its reply port) and the write-back
 * door (`writeBack`, `documents.update` as the person).
 *
 * THE FRAME IS THE PARTICIPANT, not the host (lead's decision A, 1 Dec
 * 2026): the frame seeds and writes back like a desktop client, so the room
 * must see the frame's own Yjs client and nobody else for this page. The
 * relay's room awareness holds NO local state (the host's clientID never
 * appears), and the frame's presence is published under the frame's own
 * clientID (`open.clientId`) from a shadow awareness the host fills: the
 * desktop's leader election (lowest clientID in the awareness) sees exactly
 * one client for this page, the frame. The frame computes the leader from
 * its own awareness, which the host fills with every room client but itself.
 *
 * The rules it keeps (the contract's header states them for every relay):
 *   - the room is the one the connection was made for. No frame message
 *     carries a room or a document, and `parseFrameRoomMessage` keeps only
 *     the contract's fields, so a frame cannot point the relay elsewhere;
 *   - a frame update or write-back is applied only while the server's
 *     verdict is `edit` (the last one heard: offline after `edit`, edits keep
 *     going and merge on return). One before `open`, or while the verdict is
 *     `read` or not yet given, breaks the contract: the relay CLOSES, never
 *     drops it in silence. The server drops a read socket's updates anyway;
 *   - presence sets ONLY the `cursor` of the frame's published state; its
 *     `user` is the host's (`setUser`): the frame cannot be anyone. A
 *     clientID another room client already holds is refused;
 *   - one write-back in flight; it saves the PAGE's document (the
 *     `writeBack` door knows it), never one a frame names;
 *   - a violation (a malformed, oversize or out-of-turn message, a presence
 *     flood, an update Yjs cannot apply) closes the relay: the frame is told
 *     `refused failed`, the page is told why (`onEnd`) and shows a failure.
 *
 * READ-ONLY (`readOnly`): a frame that draws a proposed state (a board with
 * a pending change on it, frame contract v9) joins the room to SEE it and
 * never writes it: the relay says `read` whatever the server's verdict, so
 * its update or write-back is the violation it is under a `read` verdict.
 * Deciding the change is the host's bar, never a write from the frame.
 *
 * A second `open` (a frame that remounted its editor) is answered with the
 * whole state again: the document, the others' carets and the last word
 * about the room.
 */

import * as Y from "yjs";
import {
  Awareness,
  applyAwarenessUpdate,
  encodeAwarenessUpdate,
  removeAwarenessStates,
} from "y-protocols/awareness";
import {
  FRAME_ROOM_AWARENESS_TYPE,
  FRAME_ROOM_CLOSE_TYPE,
  FRAME_ROOM_MAX_HOST_UPDATE_BYTES,
  FRAME_ROOM_OPEN_TYPE,
  FRAME_ROOM_PRESENCE_TYPE,
  FRAME_ROOM_READ_REASONS,
  FRAME_ROOM_STATE_TYPE,
  FRAME_ROOM_UPDATE_TYPE,
  FRAME_ROOM_WRITEBACK_TYPE,
  FRAME_ROOM_WRITTEN_TYPE,
  createFrameRoomPresenceGate,
  parseFrameRoomMessage,
  type FrameRoomCursor,
  type FrameRoomHostMessage,
  type FrameRoomReadReason,
  type FrameRoomRefusal,
  type FrameRoomState,
  type FrameRoomWriteRefusal,
} from "@synap-core/types/cell-bridge";

/** What the room connection tells the relay. */
export interface RoomConnectionEvents {
  /** The server's verdict on this socket (`yjs-access`), on every connect. */
  access(verdict: { access: "edit" | "read"; reason?: string }): void;
  /** The document is in step with the room. */
  synced(): void;
  /** The connection dropped; it is trying again. */
  offline(): void;
  /** The room will not be opened (a refused ticket or handshake): final. */
  refused(reason: FrameRoomRefusal): void;
}

/** The host's one live connection to the room of its page's document. */
export interface RoomConnection {
  destroy(): void;
}

/**
 * Opens the page's room on `doc` and `awareness` (the relay owns both), and
 * reports to `events`. It knows its document; the relay never names one.
 */
export type OpenRoomConnection = (args: {
  doc: Y.Doc;
  awareness: Awareness;
  events: RoomConnectionEvents;
}) => RoomConnection;

/** The person the host stamps on the frame's presence (`user`): never the frame's word. */
export interface RoomUser {
  id: string;
  name: string;
  /** Their identity tint (a `--synap-identity-*` token), as the desktop sets it. */
  tint?: string;
}

/** What the write-back door answered. */
export type RoomWriteBackAnswer =
  | { ok: true; revision: number }
  | { ok: false; refused: FrameRoomWriteRefusal };

/** Saves the room's markdown to the PAGE's document, as the person. */
export type RoomWriteBack = (input: {
  markdown: string;
  baseRevision: number;
}) => Promise<RoomWriteBackAnswer>;

/** Why a relay ended for good (the page shows a failure for both). */
export type FrameRoomRelayEnd =
  | { reason: "refused"; refusal: FrameRoomRefusal }
  | { reason: "violation"; violation: string };

export interface FrameRoomRelay {
  /**
   * One message the frame sent (the CALLER checked it came from this frame's
   * window at the opaque origin "null"). True when it was a room message
   * (handled or refused), false when it belongs to another protocol.
   */
  receive(data: unknown): boolean;
  /** The person, stamped as the `user` of the frame's presence. */
  setUser(user: RoomUser | null): void;
  /** Leave the room (the page unmounted, the frame restarted). */
  destroy(): void;
}

/** The origin of every change the frame made (never sent back to it). */
const FRAME_ORIGIN = Symbol("frame-room");

const READ_REASONS = FRAME_ROOM_READ_REASONS as readonly string[];

function accessState(verdict: {
  access: "edit" | "read";
  reason?: string;
}): FrameRoomState {
  if (verdict.access === "edit") return { status: "access", access: "edit" };
  return verdict.reason && READ_REASONS.includes(verdict.reason)
    ? {
        status: "access",
        access: "read",
        reason: verdict.reason as FrameRoomReadReason,
      }
    : { status: "access", access: "read" };
}

function userState(user: RoomUser | null) {
  return user
    ? {
        id: user.id,
        name: user.name,
        ...(user.tint ? { tint: user.tint } : {}),
      }
    : null;
}

/** The frame's presence, published under ITS clientID. */
interface FramePresence {
  clientId: number;
  doc: Y.Doc;
  awareness: Awareness;
  publish: () => void;
}

export function createFrameRoomRelay(options: {
  /** To the frame, on its reply port (`postToFrame`). */
  post(message: FrameRoomHostMessage): void;
  open: OpenRoomConnection;
  writeBack: RoomWriteBack;
  user?: RoomUser | null;
  /** The relay ended: the page shows a failure with Retry. */
  onEnd(end: FrameRoomRelayEnd): void;
  /** Every word the host says about the room (the page may show some). */
  onState?(state: FrameRoomState): void;
  /** The frame only reads the room: the verdict is `read`, whatever the server's. */
  readOnly?: boolean;
  now?: () => number;
}): FrameRoomRelay {
  const now = options.now ?? (() => Date.now());
  let user: RoomUser | null = options.user ?? null;
  let phase: "idle" | "open" | "ended" = "idle";
  /** Bumped on every join: an answer of an earlier join is not delivered. */
  let generation = 0;
  let doc: Y.Doc | null = null;
  let awareness: Awareness | null = null;
  let presence: FramePresence | null = null;
  let connection: RoomConnection | null = null;
  let verdict: FrameRoomState | null = null;
  let link: "connecting" | "synced" | "offline" = "connecting";
  let gate = createFrameRoomPresenceGate();
  let writing = false;

  const say = (state: FrameRoomState) => {
    options.post({ type: FRAME_ROOM_STATE_TYPE, v: 1, state });
    options.onState?.(state);
  };

  /** Hand the frame one host update; a bigger one than the cap fails. */
  const sendUpdate = (
    type: typeof FRAME_ROOM_UPDATE_TYPE | typeof FRAME_ROOM_AWARENESS_TYPE,
    update: Uint8Array
  ): boolean => {
    if (update.byteLength > FRAME_ROOM_MAX_HOST_UPDATE_BYTES) {
      refuse("failed");
      return false;
    }
    options.post({ type, v: 1, update });
    return true;
  };

  /** The room's clients the frame is shown: all but the frame itself. */
  const othersOf = (ids: Iterable<number>): number[] => {
    const mine = presence?.clientId;
    return [...ids].filter((id) => id !== mine);
  };

  /** The whole state, to a frame that (re)opened. */
  const sendSnapshot = () => {
    if (!doc || !awareness) return;
    if (!sendUpdate(FRAME_ROOM_UPDATE_TYPE, Y.encodeStateAsUpdate(doc))) return;
    const ids = othersOf(awareness.getStates().keys());
    if (
      ids.length > 0 &&
      !sendUpdate(
        FRAME_ROOM_AWARENESS_TYPE,
        encodeAwarenessUpdate(awareness, ids)
      )
    )
      return;
    say({ status: link });
    if (verdict) say(verdict);
  };

  const onDocUpdate = (update: Uint8Array, origin: unknown) => {
    if (phase !== "open" || origin === FRAME_ORIGIN) return;
    sendUpdate(FRAME_ROOM_UPDATE_TYPE, update);
  };

  const onAwarenessUpdate = (
    change: { added: number[]; updated: number[]; removed: number[] },
    origin: unknown
  ) => {
    if (phase !== "open" || !awareness || origin === FRAME_ORIGIN) return;
    const ids = othersOf([
      ...change.added,
      ...change.updated,
      ...change.removed,
    ]);
    if (ids.length === 0) return;
    sendUpdate(
      FRAME_ROOM_AWARENESS_TYPE,
      encodeAwarenessUpdate(awareness, ids)
    );
  };

  /** Take the frame's presence out of the room (its clientID leaves). */
  const dropPresence = () => {
    const p = presence;
    presence = null;
    if (!p) return;
    p.awareness.off("update", p.publish);
    if (awareness && awareness.getStates().has(p.clientId)) {
      removeAwarenessStates(awareness, [p.clientId], FRAME_ORIGIN);
    }
    p.awareness.destroy();
    p.doc.destroy();
  };

  /** The frame joins under its own clientID: its presence, stamped by the host. */
  const takePresence = (clientId: number): string | null => {
    if (!awareness) return "synap:room:open came with no room.";
    if (presence?.clientId === clientId) return null;
    if (awareness.getStates().has(clientId))
      return "synap:room:open named a client id another room client holds.";
    dropPresence();
    const shadow = new Y.Doc();
    shadow.clientID = clientId;
    const own = new Awareness(shadow);
    own.setLocalState({ user: userState(user), cursor: null });
    const room = awareness;
    const publish = () =>
      applyAwarenessUpdate(
        room,
        encodeAwarenessUpdate(own, [clientId]),
        FRAME_ORIGIN
      );
    own.on("update", publish);
    presence = { clientId, doc: shadow, awareness: own, publish };
    publish();
    return null;
  };

  const teardown = () => {
    dropPresence();
    const c = connection;
    connection = null;
    c?.destroy();
    if (doc) doc.off("update", onDocUpdate);
    awareness?.off("update", onAwarenessUpdate);
    awareness?.destroy();
    doc?.destroy();
    doc = null;
    awareness = null;
    verdict = null;
    link = "connecting";
    writing = false;
    gate = createFrameRoomPresenceGate();
  };

  function end(result: FrameRoomRelayEnd) {
    if (phase === "ended") return;
    phase = "ended";
    teardown();
    options.onEnd(result);
  }

  function refuse(reason: FrameRoomRefusal) {
    if (phase === "ended") return;
    say({ status: "refused", reason });
    end({ reason: "refused", refusal: reason });
  }

  const violate = (violation: string) => {
    if (phase === "ended") return;
    say({ status: "refused", reason: "failed" });
    end({ reason: "violation", violation });
  };

  const join = (clientId: number) => {
    generation += 1;
    doc = new Y.Doc();
    awareness = new Awareness(doc);
    // The host is NOT a participant: the room sees the frame's client only.
    awareness.setLocalState(null);
    doc.on("update", onDocUpdate);
    awareness.on("update", onAwarenessUpdate);
    phase = "open";
    const refused = takePresence(clientId);
    if (refused) {
      violate(refused);
      return;
    }
    // Its document's whole state first (empty until the room syncs), then
    // `connecting`.
    sendSnapshot();
    const events: RoomConnectionEvents = {
      access: (v) => {
        if (phase !== "open") return;
        verdict = accessState(options.readOnly ? { access: "read" } : v);
        say(verdict);
        // Every connect is a new socket the room knows nothing of: the
        // frame's presence is announced again, with a newer clock (the
        // provider announces only a local state, and the host has none).
        if (presence) {
          const own = presence.awareness;
          own.setLocalState(own.getLocalState());
        }
      },
      synced: () => {
        if (phase !== "open") return;
        link = "synced";
        say({ status: "synced" });
      },
      offline: () => {
        if (phase !== "open") return;
        link = "offline";
        say({ status: "offline" });
      },
      refused: (reason) => refuse(reason),
    };
    try {
      connection = options.open({ doc, awareness, events });
    } catch {
      refuse("failed");
    }
  };

  const mayEdit = () =>
    verdict !== null &&
    verdict.status === "access" &&
    verdict.access === "edit";

  const writeBack = (markdown: string, baseRevision: number) => {
    writing = true;
    const mine = generation;
    const deliver = (answer: RoomWriteBackAnswer) => {
      if (phase !== "open" || generation !== mine) return;
      writing = false;
      options.post(
        answer.ok
          ? { type: FRAME_ROOM_WRITTEN_TYPE, v: 1, revision: answer.revision }
          : { type: FRAME_ROOM_WRITTEN_TYPE, v: 1, refused: answer.refused }
      );
    };
    options
      .writeBack({ markdown, baseRevision })
      .then(deliver, () => deliver({ ok: false, refused: "failed" }));
  };

  return {
    receive(data: unknown): boolean {
      const parsed = parseFrameRoomMessage(data);
      if (parsed === null) return false;
      if (phase === "ended") return true;
      if (!parsed.ok) {
        violate(parsed.violation);
        return true;
      }
      const message = parsed.message;
      switch (message.type) {
        case FRAME_ROOM_OPEN_TYPE: {
          if (phase !== "open") {
            join(message.clientId);
            return true;
          }
          // Open again (the frame remounted its editor): the whole state.
          const refused = takePresence(message.clientId);
          if (refused) violate(refused);
          else sendSnapshot();
          return true;
        }
        case FRAME_ROOM_CLOSE_TYPE:
          // Released: a later `open` joins afresh.
          if (phase === "open") {
            teardown();
            phase = "idle";
          }
          return true;
        case FRAME_ROOM_UPDATE_TYPE: {
          if (phase !== "open" || !doc) {
            violate("synap:room:update came before synap:room:open.");
            return true;
          }
          if (!mayEdit()) {
            violate(
              "synap:room:update came while the room takes no edit from this frame."
            );
            return true;
          }
          try {
            Y.applyUpdate(doc, message.update, FRAME_ORIGIN);
          } catch {
            violate("synap:room:update is not an update of this document.");
          }
          return true;
        }
        case FRAME_ROOM_PRESENCE_TYPE: {
          if (phase !== "open" || !presence) {
            violate("synap:room:presence came before synap:room:open.");
            return true;
          }
          if (!gate.allow(now())) {
            violate("synap:room:presence came too often.");
            return true;
          }
          const cursor: FrameRoomCursor = message.cursor;
          presence.awareness.setLocalStateField("cursor", cursor);
          return true;
        }
        case FRAME_ROOM_WRITEBACK_TYPE: {
          if (phase !== "open") {
            violate("synap:room:writeback came before synap:room:open.");
            return true;
          }
          if (!mayEdit()) {
            violate(
              "synap:room:writeback came while the room takes no edit from this frame."
            );
            return true;
          }
          if (writing) {
            violate(
              "synap:room:writeback came while the last one was still saving."
            );
            return true;
          }
          writeBack(message.markdown, message.baseRevision);
          return true;
        }
      }
    },
    setUser(next: RoomUser | null) {
      user = next;
      presence?.awareness.setLocalStateField("user", userState(user));
    },
    destroy() {
      if (phase === "ended") return;
      phase = "ended";
      teardown();
    },
  };
}
