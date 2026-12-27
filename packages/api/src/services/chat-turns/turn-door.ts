/**
 * The ONE durable chat turn door, shared by its two auth doors:
 *   - `POST /api/chat/turns` (+ `/turns/:id/events`, `/turns/:id/cancel`): a
 *     person's own session (`routers/chat-stream.ts`);
 *   - `POST /api/hub/chat/turns` (+ the same two): an app, under its grant
 *     (`routers/hub-protocol/rest/chat.ts`).
 *
 * Both run `channels.sendMessage` through a tRPC caller built from the door's
 * context, sequence its broadcast into AI-SDK UI message stream v1 frames,
 * journal every frame (`chat_turn_events`) so a reconnect replays the turn, and
 * cancel through the durable turn row. The doors differ only in who the caller
 * is and which turns they may reach; nothing below knows which door called.
 */
import type { Context as HonoContext, Env } from "hono";
import type { z } from "zod";
import { createLogger } from "@synap-core/core";
import type { Context as TrpcContext } from "../../types/context.js";
import {
  channelSendMessageInputSchema,
  channelsRouter,
} from "../../routers/channels.js";
import { runWithChatTurnObserver } from "../../utils/chat-turn-observer.js";
import {
  createChatTurnFrameSequencer,
  encodeAiSdkUiMessageStreamFrame,
  type ChatTurnFrame,
} from "../../utils/chat-turn-sse.js";
import {
  appendChatTurnEvent,
  getChatTurnEvents,
  getChatTurnForUser,
  requestChatTurnCancellation,
  type DurableChatTurn,
} from "./chat-turn-store.js";
import { abortActiveChatTurn } from "./chat-turn-runtime.js";
import { createTurnTimer, runWithTurnTimer } from "./chat-turn-timing.js";

const logger = createLogger({ module: "chat-turn-door" });

export type ChatTurnInput = z.infer<typeof channelSendMessageInputSchema>;

/** The response headers of an AI-SDK UI message stream (v1). */
const TURN_STREAM_HEADERS = {
  "Content-Type": "text/event-stream",
  "Cache-Control": "no-cache, no-transform",
  "x-vercel-ai-ui-message-stream": "v1",
} as const;

/**
 * Run one turn and stream it. A browser closing its SSE reader must not stop
 * the authoritative turn or its journal: it only detaches this response, and a
 * reconnect (the same `clientRequestId`) replays the same durable events.
 */
export function streamChatTurn<E extends Env>(
  c: HonoContext<E>,
  opts: {
    context: TrpcContext;
    input: ChatTurnInput;
    userId: string;
    /** `Date.now()` when the door's handler began: the timing line counts from it. */
    receivedAt?: number;
  }
): Response {
  const { context, input, userId } = opts;
  // One timing line per turn (`chat-turn-timing.ts`); the door's checks are behind us.
  const timer = createTurnTimer(
    { appTurn: !!context.appTurn },
    opts.receivedAt
  );
  timer.mark("checks_done");
  let outcome: "completed" | "failed" | "replayed" = "completed";
  const encoder = new TextEncoder();
  let clientDetached = false;
  let controllerRef: ReadableStreamDefaultController<Uint8Array> | undefined;
  const frames = createChatTurnFrameSequencer();

  let durableWrites = Promise.resolve();
  const writeStored = (frame: ChatTurnFrame | undefined) => {
    if (!frame || clientDetached || !controllerRef) return;
    try {
      controllerRef.enqueue(
        encoder.encode(encodeAiSdkUiMessageStreamFrame(frame))
      );
    } catch {
      clientDetached = true;
    }
  };
  const write = (frame: ChatTurnFrame | undefined) => {
    if (!frame) return;
    if (frame.type === "start") {
      timer.mark("start_frame");
      timer.identify({ channelId: frame.channelId, turnId: frame.turnId });
    } else if (frame.type === "step") {
      timer.mark("first_step");
    } else if (frame.type === "delta") {
      timer.mark("first_word");
      timer.markLast("last_word");
    }
    // Journal authority is independent from this response writer. Queue it
    // before attempting enqueue so a close race cannot drop the frame that a
    // reconnect needs to recover the turn.
    durableWrites = durableWrites
      .then(async () => {
        if (!frame.turnId) return;
        await appendChatTurnEvent({
          turnId: frame.turnId,
          type: frame.type,
          eventId: frame.eventId,
          payload: frame,
        });
      })
      .catch((error) => {
        logger.error(
          { err: error, turnId: frame.turnId },
          "Failed to persist chat turn event"
        );
      });
    try {
      if (!clientDetached && controllerRef) {
        controllerRef.enqueue(
          encoder.encode(encodeAiSdkUiMessageStreamFrame(frame))
        );
      }
    } catch {
      clientDetached = true;
    }
  };

  /**
   * A duplicate POST is a reconnect, not another model invocation. Replay the
   * immutable journal and keep following it until the original worker reaches
   * a terminal state. This also covers a reconnect after the original SSE
   * connection died mid-turn.
   */
  const replayExistingTurn = async (turnId: string) => {
    let afterSeq = 0;
    while (!clientDetached) {
      const events = await getChatTurnEvents({ turnId, afterSeq });
      for (const event of events) {
        writeStored(event.payload as ChatTurnFrame);
        afterSeq = event.seq;
        const frame = event.payload as ChatTurnFrame;
        if (frame.type === "complete" || frame.type === "error") return;
      }
      const turn = await getChatTurnForUser({ turnId, userId });
      if (!turn) return;
      if (turn.status !== "running") {
        // `channels.sendMessage` finishes domain persistence before this door
        // appends its canonical terminal frame. Do not close the reconnect in
        // that small window: wait for the journal's complete/error authority.
        await new Promise<void>((resolve) => setTimeout(resolve, 100));
        continue;
      }
      await new Promise<void>((resolve) => setTimeout(resolve, 250));
    }
  };

  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controllerRef = controller;
      const caller = channelsRouter.createCaller(context);

      void runWithTurnTimer(timer, () =>
        runWithChatTurnObserver(
          (event) => write(frames.fromBroadcast(event)),
          () => caller.sendMessage(input)
        )
      )
        .then(async (result) => {
          if (result.reused && typeof result.turnId === "string") {
            outcome = "replayed";
            await replayExistingTurn(result.turnId);
            return;
          }
          await durableWrites;
          write(frames.complete(result));
          await durableWrites;
        })
        .catch(async (error) => {
          outcome = "failed";
          write(frames.error(error));
          await durableWrites;
        })
        .finally(() => {
          timer.finish(outcome);
          if (!clientDetached) controller.close();
        });
    },
    cancel() {
      // Client detachment only ends this HTTP reader. A visible Stop uses the
      // explicit cancel door, which reaches the active IS fetch.
      clientDetached = true;
    },
  });

  return c.newResponse(stream, 200, {
    ...TURN_STREAM_HEADERS,
    Connection: "keep-alive",
    "X-Accel-Buffering": "no",
  });
}

/**
 * Parse `?after=` (exclusive event seq). `undefined` = from the start; `null`
 * = invalid (the door answers 400).
 */
export function parseAfterSeq(
  raw: string | undefined
): number | undefined | null {
  if (raw === undefined) return undefined;
  const after = Number(raw);
  return Number.isInteger(after) && after >= 0 ? after : null;
}

/**
 * Replay a turn's immutable events after `afterSeq` as one deterministic
 * catch-up snapshot, never a second active stream owner: the client asks again
 * with the next `after` while the turn is still running. The caller has
 * already found `turn` through its own door's floor.
 */
export async function chatTurnEventsResponse<E extends Env>(
  c: HonoContext<E>,
  turn: DurableChatTurn,
  afterSeq: number | undefined
): Promise<Response> {
  const events = await getChatTurnEvents({ turnId: turn.id, afterSeq });
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const event of events) {
        controller.enqueue(
          encoder.encode(
            encodeAiSdkUiMessageStreamFrame(event.payload as ChatTurnFrame)
          )
        );
      }
      controller.close();
    },
  });
  return c.newResponse(stream, 200, TURN_STREAM_HEADERS);
}

/** Request real cancellation: marks the durable turn, then aborts its active IS fetch. */
export async function cancelChatTurnResponse<E extends Env>(
  c: HonoContext<E>,
  opts: { turnId: string; userId: string }
): Promise<Response> {
  const turn = await requestChatTurnCancellation(opts);
  if (!turn)
    return c.json({ error: "Chat turn not found or no longer active" }, 404);
  return c.json({
    turnId: turn.id,
    cancelled: true,
    abortDelivered: abortActiveChatTurn(turn.id),
    // A different replica observes cancelRequested through the turn worker's
    // short poll, so 200 always means cancellation is durably scheduled.
    cancellationScheduled: true,
  });
}
