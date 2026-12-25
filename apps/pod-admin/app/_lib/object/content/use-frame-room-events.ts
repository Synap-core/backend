"use client";

/**
 * The live room in a running module frame (frame contract 46,
 * `frame-room-events.ts`), for React (`module-frame.tsx`): one relay per
 * frame run, made when the frame starts and let go when it stops.
 *
 * Which channel: the one the frame may talk in on this page
 * (`turnTargetFor`: the page shows a channel and the cell's installed row
 * declares `chat.send`). A frame that may not talk there hears nothing.
 *
 * The socket client is loaded on demand; a pod with no public URL configured
 * opens nothing (the room still works on its own turns and reads). The ticket
 * is asked through the vanilla tRPC client (`utils.client`), as
 * `useAttentionLive` does: one stable object, so the effect runs once per run.
 */

import { useEffect, useRef } from "react";
import {
  postToFrame,
  type CellBridgeTarget,
} from "@synap-core/types/cell-bridge";
import { trpc } from "../../../../lib/trpc";
import { podUrlOrNull } from "../../../../lib/pod-address";
import {
  startFrameRoomEvents,
  type RoomEventsSocket,
} from "./frame-room-events";

export function useFrameRoomEvents(input: {
  /** The page's channel the frame may talk in (`turnTargetFor`), or none. */
  channelId: string | null;
  frame: () => CellBridgeTarget | null;
  /** The frame is running (near, not left, not refused). */
  active: boolean;
  run: number;
}): void {
  const { channelId, active, run } = input;
  const frameRef = useRef(input.frame);
  frameRef.current = input.frame;
  const utils = trpc.useUtils();

  useEffect(() => {
    if (!active || channelId === null) return;
    const pod = podUrlOrNull();
    if (!pod) return;
    return startFrameRoomEvents({
      channelId,
      askTicket: () => utils.client.realtime.presenceTicket.mutate(),
      post: (message) => {
        const frame = frameRef.current();
        if (frame) postToFrame(frame, message);
      },
      open: async (auth) => {
        const { io } = await import("socket.io-client");
        const socket = io(`${pod.replace(/(?<!\/)\/+$/, "")}/presence`, {
          path: "/socket.io/",
          // Wired first, then connected (`startFrameRoomEvents`).
          autoConnect: false,
          // A function: socket.io calls it on every attempt, so every
          // reconnect carries a fresh, single-use ticket.
          auth,
          // Its own connection, never the console's needs-you socket: this
          // one joins a channel room and ends with the frame.
          forceNew: true,
        });
        const adapter: RoomEventsSocket = {
          on: (event, listener) => socket.on(event, listener),
          emit: (event, ...args) => socket.emit(event, ...args),
          get active() {
            return socket.active;
          },
          connect: () => socket.connect(),
          disconnect: () => socket.disconnect(),
        };
        return adapter;
      },
    });
  }, [active, channelId, run, utils]);
}
