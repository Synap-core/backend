"use client";

/**
 * A running module frame's live room, for React (`module-frame.tsx`): one
 * relay per frame run, made when the frame starts and left when it stops.
 *
 * Which room: `roomTargetFor` reads it from the CELL (its declared writes and
 * its config, `widgetDefinitions.get`) and the PAGE (the document its route
 * shows). A cell that does not declare `document.room`, or a page that shows
 * no document, gets none: its frame's room messages are not answered.
 *
 * The relay's code (Yjs, the socket client) is loaded on demand; the room
 * messages the frame sends meanwhile wait, at most `FRAME_CHANNEL_MAX_QUEUED`
 * of them (a frame that sends more before the room could even load breaks the
 * contract, and the room ends).
 */

import { useEffect, useRef, useState } from "react";
import {
  FRAME_CHANNEL_MAX_QUEUED,
  declaresFrameRoom,
  parseFrameRoomMessage,
  type CellBridgeTarget,
} from "@synap-core/types/cell-bridge";
import {
  identitySlotForKind,
  identityToken,
} from "@synap-core/types/vocabulary";
import { podUrl } from "../../../../lib/pod-address";
import type { BridgeClient } from "./html-bridge-reads";
import type {
  FrameRoomRelay,
  FrameRoomRelayEnd,
  RoomUser,
} from "./frame-room-relay";
import type { FrameRoomTarget } from "./frame-room-live";

export type { FrameRoomTarget };

/**
 * The room a cell's frame may join on this page: only when the cell declares
 * `document.room` and the page shows a document. The editor schema is the
 * installed cell's own (`defaultConfig.editorSchema`), never a frame's word.
 */
export function roomTargetFor(
  def: unknown,
  cellKey: string,
  pageDocumentId: string | null | undefined
): FrameRoomTarget | null {
  if (!pageDocumentId || !def || typeof def !== "object") return null;
  const d = def as { writes?: unknown; defaultConfig?: unknown };
  if (!declaresFrameRoom(d.writes)) return null;
  const config =
    d.defaultConfig && typeof d.defaultConfig === "object"
      ? (d.defaultConfig as { editorSchema?: unknown })
      : null;
  const schema = config?.editorSchema;
  return {
    documentId: pageDocumentId,
    forCell: cellKey,
    ...(typeof schema === "number" && Number.isInteger(schema) && schema > 0
      ? { editorSchema: schema }
      : {}),
  };
}

/** What the frame's message handler hands a room message. */
export interface FrameRoomGate {
  /** True when `data` was a room message (taken), false when it is not one. */
  receive(data: unknown): boolean;
}

/**
 * The gate of one relay that loads on demand: room messages wait for it (at
 * most `max`), then go to it in order. Pure, for tests.
 */
export function createLoadingRoomGate(options: {
  max?: number;
  onOverflow(): void;
}): FrameRoomGate & { attach(relay: FrameRoomRelay): void } {
  const max = options.max ?? FRAME_CHANNEL_MAX_QUEUED;
  let relay: FrameRoomRelay | null = null;
  let overflowed = false;
  const queue: unknown[] = [];
  return {
    receive(data) {
      if (parseFrameRoomMessage(data) === null) return false;
      if (relay) return relay.receive(data);
      if (overflowed) return true;
      if (queue.length >= max) {
        overflowed = true;
        queue.length = 0;
        options.onOverflow();
        return true;
      }
      queue.push(data);
      return true;
    },
    attach(next) {
      if (overflowed) return;
      relay = next;
      for (const data of queue.splice(0)) next.receive(data);
    },
  };
}

/** The person as the room shows them: their id, name and identity tint. */
export function roomUserOf(me: unknown): RoomUser | null {
  if (!me || typeof me !== "object") return null;
  const m = me as { id?: unknown; name?: unknown; email?: unknown };
  if (typeof m.id !== "string" || m.id.length === 0) return null;
  const name =
    typeof m.name === "string" && m.name.trim()
      ? m.name.trim()
      : typeof m.email === "string" && m.email
        ? m.email
        : "";
  return {
    id: m.id,
    name,
    tint: identityToken(identitySlotForKind(m.id)),
  };
}

/**
 * The live room of one frame run. `gate` routes the frame's room messages to
 * the current run's relay (null: no room on this frame, its room messages go
 * unanswered); `end` says why the room ended for good (the page shows a
 * failure with Retry, which starts a new run).
 */
export function useFrameRoom(input: {
  target: FrameRoomTarget | null;
  frame: () => CellBridgeTarget | null;
  /** The frame is running (near, not left, not refused). */
  active: boolean;
  run: number;
  client: BridgeClient;
}): { gate: FrameRoomGate | null; end: FrameRoomRelayEnd | null } {
  const { target, active, run, client } = input;
  const frameRef = useRef(input.frame);
  frameRef.current = input.frame;
  const relayRef = useRef<FrameRoomRelay | null>(null);
  // The current run's gate, read when a message arrives (never a render).
  const gateRef = useRef<FrameRoomGate | null>(null);
  const [gate] = useState<FrameRoomGate>(() => ({
    receive: (data) => gateRef.current?.receive(data) ?? false,
  }));
  const [ended, setEnded] = useState<{
    run: number;
    end: FrameRoomRelayEnd;
  } | null>(null);

  const documentId = target?.documentId ?? null;
  const forCell = target?.forCell ?? null;
  const editorSchema = target?.editorSchema;
  const readOnly = target?.readOnly === true;
  useEffect(() => {
    if (!active || documentId === null || forCell === null) return;
    let stopped = false;
    const finish = (end: FrameRoomRelayEnd) => {
      if (!stopped) setEnded({ run, end });
    };
    const loading = createLoadingRoomGate({
      onOverflow: () =>
        finish({
          reason: "violation",
          violation:
            "The frame sent too many room messages before the room could open.",
        }),
    });
    gateRef.current = loading;
    // The relay's code and the person it stamps, together: the frame's
    // presence never shows without a name. A failed read of the person
    // leaves the name out; it never stops the room.
    void Promise.all([
      import("./frame-room-live"),
      client.users.me.query().then(roomUserOf, () => null),
    ]).then(
      ([{ startFrameRoom }, user]) => {
        if (stopped) return;
        const relay = startFrameRoom({
          target: {
            documentId,
            forCell,
            ...(editorSchema !== undefined ? { editorSchema } : {}),
            ...(readOnly ? { readOnly } : {}),
          },
          frame: () => frameRef.current(),
          url: podUrl(),
          askTicket: (args) => client.realtime.roomTicket.mutate(args),
          updateDocument: (args) => client.documents.update.mutate(args),
          user,
          onEnd: finish,
        });
        relayRef.current = relay;
        loading.attach(relay);
      },
      () => finish({ reason: "refused", refusal: "failed" })
    );
    return () => {
      stopped = true;
      gateRef.current = null;
      relayRef.current?.destroy();
      relayRef.current = null;
    };
  }, [active, documentId, forCell, editorSchema, readOnly, run, client]);

  return {
    gate: target ? gate : null,
    end: ended?.run === run ? ended.end : null,
  };
}
