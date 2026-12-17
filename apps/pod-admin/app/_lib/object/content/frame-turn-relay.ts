/**
 * The host's side of `chat.send` (frame contract 34,
 * `@synap-core/types/cell-bridge` `chat-turn.ts`): a frame's message, sent
 * as the signed-in person in the channel THE PAGE shows, and the turn it
 * starts relayed back to the frame, event by event.
 *
 * Pure (no React, no fetch of its own): the doors are handed in, so the
 * relay's rules are tested without a pod (`frame-turn-relay.test.ts`).
 *
 * Rules (the contract's, kept here):
 *   - the channel is the page's (`channelId`), never a frame's word;
 *   - one turn in flight: a second `send` is answered `failed: busy`;
 *   - each relayed `event` is the pod's own, tagged with its send's
 *     `clientRequestId`, in order, never twice (`seq` only grows);
 *   - a turn ends with ONE `done` or ONE `failed`: a stream that stops before
 *     the turn's `complete` or `error` is read again once from the pod's
 *     journal (`replay`), then said `interrupted` (the pod kept the message
 *     and its answer: the frame reads the room again);
 *   - a malformed frame message ends the relay (`onEnd`): the frame shows a
 *     failure, a message is never dropped in silence.
 */

import {
  FRAME_TURN_DONE_TYPE,
  FRAME_TURN_EVENT_TYPE,
  FRAME_TURN_FAILED_TYPE,
  FRAME_TURN_SEND_TYPE,
  createFrameTurnStreamReader,
  frameTurnFailureOfStatus,
  parseFrameTurnMessage,
  type FrameTurnEvent,
  type FrameTurnFailure,
  type FrameTurnHostMessage,
} from "@synap-core/types/cell-bridge";

/** The channel a cell's frame may send in on this page (`turnTargetFor`). */
export interface FrameTurnTarget {
  /** The channel the PAGE shows (its route), never a frame's word. */
  channelId: string;
  /** The cell type key the turns are relayed for. */
  forCell: string;
}

/** Why the relay ended for good (the frame broke the contract). */
export type FrameTurnRelayEnd = { reason: "violation"; violation: string };

export interface FrameTurnRelay {
  /**
   * One message the frame sent (the CALLER checked it came from this frame's
   * window at the opaque origin "null"). True when it was a turn message
   * (handled or refused), false when it belongs to another protocol.
   */
  receive(data: unknown): boolean;
  /** The frame stopped: the turn in flight is let go (the pod keeps it). */
  destroy(): void;
}

/** What `POST /api/chat/turns` takes from the relay. */
export interface FrameTurnSend {
  channelId: string;
  content: string;
  clientRequestId: string;
}

export interface FrameTurnDoors {
  /** `POST /api/chat/turns` as the person: the turn's stream. */
  send(input: FrameTurnSend, signal: AbortSignal): Promise<Response>;
  /** `GET /api/chat/turns/:turnId/events?after=<seq>`: the journal after `after`. */
  replay(turnId: string, after: number, signal: AbortSignal): Promise<Response>;
  /** `POST /api/chat/turns/:turnId/cancel`. */
  cancel(turnId: string): Promise<unknown>;
}

/** The pod's words for a refusal, when its body says them (`{ error }`). */
async function wordsOf(res: Response): Promise<string | undefined> {
  try {
    const body = (await res.json()) as { error?: unknown; message?: unknown };
    const words =
      typeof body?.error === "string"
        ? body.error
        : typeof body?.message === "string"
          ? body.message
          : undefined;
    return words?.slice(0, 500);
  } catch {
    return undefined;
  }
}

export function createFrameTurnRelay(
  options: {
    channelId: string;
    post(message: FrameTurnHostMessage): void;
    onEnd(end: FrameTurnRelayEnd): void;
  } & FrameTurnDoors
): FrameTurnRelay {
  let ended = false;
  let current: {
    clientRequestId: string;
    controller: AbortController;
    turnId: string | null;
    lastSeq: number;
    cancelled: boolean;
  } | null = null;

  const failed = (
    clientRequestId: string,
    reason: FrameTurnFailure,
    message?: string
  ) =>
    options.post({
      type: FRAME_TURN_FAILED_TYPE,
      v: 1,
      clientRequestId,
      reason,
      ...(message ? { message } : {}),
    });

  /** Relays a stream's events; true when the turn ended in it. */
  async function relayStream(
    turn: NonNullable<typeof current>,
    res: Response
  ): Promise<boolean> {
    if (!res.body) return false;
    const reader = createFrameTurnStreamReader();
    const decoder = new TextDecoder();
    const body = res.body.getReader();
    let finished = false;
    const forward = (events: FrameTurnEvent[]) => {
      for (const event of events) {
        // Never twice, never back: the journal may repeat what the stream
        // already said.
        if (turn.turnId !== null && event.seq <= turn.lastSeq) continue;
        if (event.turnId) turn.turnId = event.turnId;
        turn.lastSeq = event.seq;
        options.post({
          type: FRAME_TURN_EVENT_TYPE,
          v: 1,
          clientRequestId: turn.clientRequestId,
          event,
        });
        if (event.type === "complete" || event.type === "error") {
          finished = true;
        }
      }
    };
    for (;;) {
      const { done, value } = await body.read();
      if (done) break;
      forward(reader.push(decoder.decode(value, { stream: true })));
    }
    forward(reader.push(decoder.decode()));
    forward(reader.finish());
    return finished;
  }

  async function run(clientRequestId: string, text: string): Promise<void> {
    const turn = {
      clientRequestId,
      controller: new AbortController(),
      turnId: null as string | null,
      lastSeq: -1,
      cancelled: false,
    };
    current = turn;
    const signal = turn.controller.signal;
    try {
      let res: Response;
      try {
        res = await options.send(
          { channelId: options.channelId, content: text, clientRequestId },
          signal
        );
      } catch {
        if (turn.cancelled) {
          options.post({ type: FRAME_TURN_DONE_TYPE, v: 1, clientRequestId });
        } else if (!ended) {
          failed(clientRequestId, "network");
        }
        return;
      }
      if (!res.ok) {
        failed(
          clientRequestId,
          frameTurnFailureOfStatus(res.status),
          await wordsOf(res)
        );
        return;
      }
      let finished = false;
      try {
        finished = await relayStream(turn, res);
      } catch {
        finished = false;
      }
      if (!finished && turn.turnId && !turn.cancelled && !ended) {
        // The stream stopped early: the pod's journal, once.
        try {
          const again = await options.replay(turn.turnId, turn.lastSeq, signal);
          if (again.ok) finished = await relayStream(turn, again);
        } catch {
          finished = false;
        }
      }
      if (ended) return;
      if (finished || turn.cancelled) {
        options.post({ type: FRAME_TURN_DONE_TYPE, v: 1, clientRequestId });
      } else {
        failed(clientRequestId, "interrupted");
      }
    } finally {
      if (current === turn) current = null;
    }
  }

  return {
    receive(data) {
      const parsed = parseFrameTurnMessage(data);
      if (parsed === null) return false;
      if (ended) return true;
      if (!parsed.ok) {
        ended = true;
        current?.controller.abort();
        options.onEnd({ reason: "violation", violation: parsed.violation });
        return true;
      }
      const message = parsed.message;
      if (message.type === FRAME_TURN_SEND_TYPE) {
        if (current) {
          failed(message.clientRequestId, "busy");
          return true;
        }
        void run(message.clientRequestId, message.text);
        return true;
      }
      // cancel: only the turn in flight, by its key.
      if (current && current.clientRequestId === message.clientRequestId) {
        current.cancelled = true;
        if (current.turnId) {
          // The pod ends the turn; its stream says so (complete / error).
          void options.cancel(current.turnId).catch(() => undefined);
        } else {
          current.controller.abort();
        }
      }
      return true;
    },
    destroy() {
      ended = true;
      current?.controller.abort();
      current = null;
    },
  };
}
