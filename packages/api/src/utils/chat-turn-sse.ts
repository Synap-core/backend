import { EventNames } from "@synap-core/types/events";
import { randomUUID } from "node:crypto";
import { SERVER_CONVERSATION_EVENTS } from "../realtime/socket-events.js";
import type { ChatBroadcastOptions } from "./chat-realtime-broadcast.js";
import { readAiFailure } from "./ai-failure-error.js";

export type ChatTurnFrameType =
  "start" | "step" | "delta" | "proposal" | "complete" | "error";

export type ChatTurnFrame = {
  type: ChatTurnFrameType;
  seq: number;
  /** Stable dedupe identity, persisted in chat_turn_events. */
  eventId: string;
  turnId: string;
  channelId: string;
  [key: string]: unknown;
};

type ChatTurnFrameInput = {
  type: ChatTurnFrameType;
  [key: string]: unknown;
};

/**
 * Converts the existing in-process chat broadcast contract into the sender
 * SSE contract. Socket complete is intentionally ignored: it precedes durable
 * assistant persistence, while `complete()` below is emitted after it.
 */
export function createChatTurnFrameSequencer() {
  let seq = 0;
  let turnId: string | undefined;
  let channelId: string | undefined;
  let userMessageId: string | undefined;
  let assistantMessageId: string | undefined;

  const frame = (value: ChatTurnFrameInput): ChatTurnFrame => ({
    ...value,
    seq: ++seq,
    eventId: randomUUID(),
    // `fromBroadcast` drops events before start, so these are always set.
    turnId: turnId ?? "",
    channelId: channelId ?? "",
    ...(assistantMessageId ? { assistantMessageId } : {}),
  });

  return {
    fromBroadcast({
      event,
      data,
    }: ChatBroadcastOptions): ChatTurnFrame | undefined {
      if (event === EventNames.CHAT_STREAM) {
        if (data.type === "start") {
          const triggerMessageId = data.triggerMessageId;
          if (typeof triggerMessageId !== "string") return undefined;
          turnId =
            typeof data.turnId === "string" ? data.turnId : triggerMessageId;
          channelId =
            typeof data.threadId === "string" ? data.threadId : undefined;
          userMessageId =
            typeof data.userMessageId === "string"
              ? data.userMessageId
              : triggerMessageId;
          assistantMessageId =
            typeof data.assistantMessageId === "string"
              ? data.assistantMessageId
              : undefined;
          return frame({
            type: "start",
            triggerMessageId,
            userMessageId,
            assistantMessageId,
          });
        }
        if (
          (data.type === "chunk" || data.type === "delta") &&
          typeof data.content === "string"
        ) {
          return frame({
            type: "delta",
            content: data.content,
          });
        }
        if (data.type === "step") {
          return frame({ type: "step", step: data.step });
        }
        if (data.type === "proposal") {
          const proposal =
            data.proposal && typeof data.proposal === "object"
              ? (data.proposal as Record<string, unknown>)
              : data;
          return frame({
            type: "proposal",
            proposalId: proposal.proposalId,
            toolName: proposal.toolName,
            description: proposal.description,
            // The run the proposal belongs to, when its row has one — lets the
            // client open the session without a second read. Never invented.
            ...(typeof proposal.sessionId === "string"
              ? { sessionId: proposal.sessionId }
              : {}),
          });
        }
        return undefined;
      }

      if (event === SERVER_CONVERSATION_EVENTS.AI_STEP) {
        if (typeof data.turnId === "string") return undefined;
        return frame({
          type: "step",
          step: data.step,
        });
      }

      if (event === EventNames.AI_PROPOSAL) {
        if (typeof data.turnId === "string") return undefined;
        return frame({
          type: "proposal",
          proposalId: data.proposalId,
          toolName: data.toolName,
          description: data.description,
          ...(typeof data.sessionId === "string"
            ? { sessionId: data.sessionId }
            : {}),
        });
      }

      if (event === SERVER_CONVERSATION_EVENTS.CHAT_STREAM_ERROR) {
        // `channels.sendMessage` broadcasts fallback progress and legacy
        // errors. The canonical HTTP route owns its one terminal error after
        // the procedure resolves/rejects; forwarding these would either mark
        // a safe fallback terminal too early or duplicate the terminal frame.
        return undefined;
      }

      return undefined;
    },

    complete(result: {
      channelId: string;
      messageId: string;
      [key: string]: unknown;
    }): ChatTurnFrame {
      if (typeof result.turnId === "string") turnId = result.turnId;
      if (typeof result.channelId === "string") channelId = result.channelId;
      if (typeof result.userMessageId === "string") {
        userMessageId = result.userMessageId;
      }
      if (typeof result.assistantMessageId === "string") {
        assistantMessageId = result.assistantMessageId;
      } else if (typeof result.messageId === "string") {
        assistantMessageId = result.messageId;
      }
      return frame({
        type: "complete",
        ...result,
        triggerMessageId: userMessageId,
        userMessageId,
        assistantMessageId,
      });
    },

    /**
     * The terminal error frame — and the ONLY error channel this surface has
     * (the `CHAT_STREAM_ERROR` broadcast is deliberately dropped above, and the
     * legacy socket handler early-returns in observer mode), so every field the
     * client needs must be on it.
     *
     * `recoverable` used to be hardcoded `false`. It is not a measurement: the
     * real verdict is computed by `describeAiFailure` inside `sendMessage` and
     * now rides across the throw (see utils/ai-failure-error.ts). Hardcoding it
     * made `showRetry = error.recoverable !== false && Boolean(onRetry)`
     * (chat-ui/StreamError.tsx) unsatisfiable, so the Retry button was
     * structurally unreachable even though every other wire was connected.
     *
     * FIELD NAMES ARE THE CLIENT'S, not this module's: `turn-decode.ts` reads
     * `code` / `message` / `recoverable` off the error frame. Emitting
     * `retryable` here instead would typecheck, ship, and leave the button
     * exactly as dead as before.
     *
     * FAIL-SAFE: no carried verdict → `recoverable: false` and
     * `code: "unknown"`. Never default to true. An unearned Retry can re-bill
     * an out-of-credit provider (`provider_no_credit`) or re-hammer rejected
     * credentials (`provider_auth`) — both `retryable: false`, and both
     * correctly stay unrecoverable here.
     */
    error(error: unknown): ChatTurnFrame {
      const readout = readAiFailure(error);
      const failure = readout?.failure ?? null;
      return frame({
        type: "error",
        recoverable: failure?.retryable ?? false,
        code: readout?.cancelled ? "cancelled" : (failure?.code ?? "unknown"),
        message:
          failure?.message ??
          (error instanceof Error ? error.message : "Chat turn failed"),
        // Does a human operator have to act before this can EVER work? Distinct
        // from "not retryable": it tells the surface whether to point at the
        // user or at the operator. Omitted rather than guessed when unknown.
        ...(failure ? { needsOperator: failure.needsOperator } : {}),
        // WHO acts and WHAT they do ("payer" + "top_up" / "ask_admin", or
        // "operator" + "none"), so a client can offer the right door without
        // re-deriving it. Additive; omitted when the verdict names neither.
        ...(failure?.actor ? { actor: failure.actor } : {}),
        ...(failure?.action ? { action: failure.action } : {}),
        ...(readout?.cancelled ? { cancelled: true } : {}),
        // Seconds to wait, when a limit of ours refused the turn. Additive: a
        // client that does not read it still has `code` and `message`.
        ...(readout?.retryAfterSeconds !== undefined
          ? { retryAfterSeconds: readout.retryAfterSeconds }
          : {}),
      });
    },
  };
}

/**
 * AI SDK UI Message Stream v1-compatible encoding. `data-synap-turn` is an
 * extension data part carrying Synap's durable ids/sequence; standard text and
 * finish parts keep generic AI SDK consumers useful without teaching them our
 * governance model.
 */
export function encodeAiSdkUiMessageStreamFrame(frame: ChatTurnFrame): string {
  const dataPart = {
    type: "data-synap-turn",
    id: frame.eventId,
    data: frame,
  };
  const parts: Array<Record<string, unknown> | "[DONE]"> = [dataPart];

  if (frame.type === "start") {
    // UI Message Stream v1 requires a text block to be opened before its first
    // text-delta. Open the one stable assistant block with the turn itself so
    // a generic AI SDK consumer can immediately accept a later delta.
    const textId = frame.assistantMessageId ?? frame.turnId;
    parts.unshift(
      { type: "start", messageId: frame.assistantMessageId ?? frame.turnId },
      { type: "text-start", id: textId }
    );
  } else if (frame.type === "delta") {
    parts.unshift({
      type: "text-delta",
      id: frame.assistantMessageId ?? frame.turnId,
      delta: frame.content,
    });
  } else if (frame.type === "complete") {
    parts.unshift({
      type: "text-end",
      id: frame.assistantMessageId ?? frame.turnId,
    });
    parts.push({ type: "finish", finishReason: "stop" }, "[DONE]");
  } else if (frame.type === "error") {
    parts.push({ type: "error", errorText: frame.message }, "[DONE]");
  }

  return parts
    .map(
      (part) =>
        `data: ${typeof part === "string" ? part : JSON.stringify(part)}\n\n`
    )
    .join("");
}
