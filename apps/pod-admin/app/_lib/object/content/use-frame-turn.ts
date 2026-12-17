"use client";

/**
 * A running module frame's turns in the page's channel, for React
 * (`module-frame.tsx`): one relay per frame run (`frame-turn-relay.ts`), made
 * when the frame starts and let go when it stops.
 *
 * Which channel: `turnTargetFor` reads it from the CELL (its installed row
 * declares `chat.send`) and the PAGE (the channel its route shows). A cell
 * that does not declare it, or a page that shows no channel, gets none: its
 * frame's turn messages are not answered.
 *
 * The person's own door: `POST /api/chat/turns` on the pod, with the
 * person's session cookie (`podFetch`), the sender every client of a person
 * uses. The frame never holds a token.
 */

import { useEffect, useRef, useState } from "react";
import {
  cellMaySendChat,
  declaresChatSend,
  postToFrame,
  type CellBridgeTarget,
} from "@synap-core/types/cell-bridge";
import { podFetch } from "../../../../lib/pod-fetch";
import { podUrl } from "../../../../lib/pod-address";
import {
  createFrameTurnRelay,
  type FrameTurnDoors,
  type FrameTurnRelay,
  type FrameTurnRelayEnd,
  type FrameTurnTarget,
} from "./frame-turn-relay";

export type { FrameTurnTarget, FrameTurnRelayEnd };

/**
 * The channel a cell's frame may send in on this page: only when the page
 * shows a channel and the cell may send. An installed cell may when its row
 * declares `chat.send` and is still as a person installed it
 * (`cellMaySendChat`); a local pack's cell when it declares it, which it does
 * only while the person turned its writes on for the tab (the local pack's
 * reads drop its writes otherwise).
 */
export function turnTargetFor(
  def: unknown,
  cellKey: string,
  pageChannelId: string | null | undefined,
  local: boolean
): FrameTurnTarget | null {
  if (!pageChannelId || !def || typeof def !== "object") return null;
  const may = local
    ? declaresChatSend((def as { writes?: unknown }).writes)
    : cellMaySendChat(def);
  return may ? { channelId: pageChannelId, forCell: cellKey } : null;
}

/** What the frame's message handler hands a turn message. */
export interface FrameTurnGate {
  /** True when `data` was a turn message (taken), false when it is not one. */
  receive(data: unknown): boolean;
}

/** The pod's turn doors, as the person (the session cookie). */
export function podTurnDoors(base: string = podUrl()): FrameTurnDoors {
  const json = { "content-type": "application/json" };
  return {
    send: (input, signal) =>
      podFetch(`${base}/api/chat/turns`, {
        method: "POST",
        headers: json,
        body: JSON.stringify(input),
        signal,
      }),
    replay: (turnId, after, signal) =>
      podFetch(
        `${base}/api/chat/turns/${encodeURIComponent(turnId)}/events?after=${after}`,
        { signal }
      ),
    cancel: (turnId) =>
      podFetch(`${base}/api/chat/turns/${encodeURIComponent(turnId)}/cancel`, {
        method: "POST",
        headers: json,
        body: "{}",
      }),
  };
}

/**
 * The turns of one frame run. `gate` routes the frame's turn messages to the
 * current run's relay (null: this frame sends nowhere, its turn messages go
 * unanswered); `end` says why the relay ended for good.
 */
export function useFrameTurn(input: {
  target: FrameTurnTarget | null;
  frame: () => CellBridgeTarget | null;
  /** The frame is running (near, not left, not refused). */
  active: boolean;
  run: number;
  /** The doors (tests); the pod's own by default. */
  doors?: FrameTurnDoors;
}): { gate: FrameTurnGate | null; end: FrameTurnRelayEnd | null } {
  const { target, active, run } = input;
  const frameRef = useRef(input.frame);
  frameRef.current = input.frame;
  const doorsRef = useRef(input.doors);
  doorsRef.current = input.doors;
  const relayRef = useRef<FrameTurnRelay | null>(null);
  const [gate] = useState<FrameTurnGate>(() => ({
    receive: (data) => relayRef.current?.receive(data) ?? false,
  }));
  const [ended, setEnded] = useState<{
    run: number;
    end: FrameTurnRelayEnd;
  } | null>(null);

  const channelId = target?.channelId ?? null;
  useEffect(() => {
    if (!active || channelId === null) return;
    const relay = createFrameTurnRelay({
      channelId,
      ...(doorsRef.current ?? podTurnDoors()),
      post: (message) => {
        const frame = frameRef.current();
        if (frame) postToFrame(frame, message);
      },
      onEnd: (end) => setEnded({ run, end }),
    });
    relayRef.current = relay;
    return () => {
      relay.destroy();
      if (relayRef.current === relay) relayRef.current = null;
    };
  }, [active, channelId, run]);

  return {
    gate: target ? gate : null,
    end: ended?.run === run ? ended.end : null,
  };
}
