/**
 * Durable chat_turns for external streaming doors
 * (`/api/external/chat/stream`, `/v1/chat/completions`).
 *
 * Founder chose full ledger for external AI (not ephemeral-only): every
 * external turn reserves a row before the IS (or custom provider) call and
 * finishes completed/failed after the response drains or errors.
 *
 * Reuses the same createOrGet + finish helpers as Companion sendMessage so
 * the journal is one table, not a parallel agent_runs concept.
 */

import { randomUUID } from "node:crypto";
import { computeMessageHash } from "@synap/database";
import { MessageRole, type messages } from "@synap/database/schema";
import {
  createOrGetChatTurnWithUserMessage,
  finishChatTurn,
  type DurableChatTurn,
} from "./chat-turn-store.js";
import { createLogger } from "@synap-core/core";

const logger = createLogger({ module: "external-durable-turn" });

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/** Accept a client-supplied UUID request id; otherwise allocate one. */
export function resolveExternalRequestId(
  headerValue: string | undefined,
  bodyValue: string | undefined
): string {
  if (bodyValue && UUID_RE.test(bodyValue)) return bodyValue;
  if (headerValue && UUID_RE.test(headerValue)) return headerValue;
  return randomUUID();
}

export type ExternalTurnSource =
  "external_chat" | "openai_compat" | "openai_compat_custom";

/**
 * Reserve an idempotent turn + user message after channel/user are known and
 * before any upstream AI call.
 */
export async function beginExternalDurableTurn(input: {
  channelId: string;
  userId: string;
  requestId: string;
  content: string;
  source: ExternalTurnSource;
}): Promise<{ turn: DurableChatTurn; created: boolean }> {
  const userMessageId = randomUUID();
  const assistantMessageId = randomUUID();
  const hash = computeMessageHash(userMessageId, input.content);

  return createOrGetChatTurnWithUserMessage({
    turn: {
      channelId: input.channelId,
      userId: input.userId,
      requestId: input.requestId,
      userMessageId,
      assistantMessageId,
    },
    userMessage: {
      id: userMessageId,
      channelId: input.channelId,
      role: MessageRole.USER,
      content: input.content,
      userId: input.userId,
      previousHash: "",
      hash,
      metadata: {
        source: input.source,
        externalDurableTurn: true,
      } as (typeof messages.$inferInsert)["metadata"],
    },
  });
}

/** Best-effort terminal update — never throws into the HTTP path. */
export async function safeFinishExternalTurn(input: {
  turnId: string;
  status: "completed" | "failed" | "cancelled";
  error?: string;
}): Promise<void> {
  try {
    await finishChatTurn(input);
  } catch (err) {
    logger.error(
      {
        err: err instanceof Error ? err.message : String(err),
        turnId: input.turnId,
        status: input.status,
      },
      "Failed to finish external chat turn"
    );
  }
}

/**
 * Pipe an upstream body while finishing the durable turn when the stream ends,
 * errors, or the client disconnects (ReadableStream cancel).
 *
 * Optionally prefixes a first SSE frame (Synap-native doors only — OpenAI
 * wire format must not receive non-OAI events).
 *
 * `keepRunningWhenClientGoes` (the Synap-native chat doors): a client that
 * goes away (a closed page) only stops the delivery; the upstream is read to
 * its end, so the turn finishes and its answer is kept. Without it (the
 * OpenAI-compatible doors) the upstream is cancelled with the client.
 * `onChunk` sees every upstream chunk as it passes; `beforeFinish` runs once
 * the upstream ended, before the turn is finished (its failure is logged,
 * never thrown into the stream).
 */
export function wrapUpstreamStreamWithTurnLifecycle(input: {
  upstream: ReadableStream<Uint8Array>;
  turnId: string;
  /** When set, enqueued once before upstream bytes. */
  leadingSseFrame?: string;
  keepRunningWhenClientGoes?: boolean;
  onChunk?: (chunk: Uint8Array) => void;
  /** Called right after a chunk was handed to the client's stream (timing only). */
  onDelivered?: (chunk: Uint8Array) => void;
  beforeFinish?: (outcome: "completed" | "failed") => Promise<void>;
}): ReadableStream<Uint8Array> {
  const reader = input.upstream.getReader();
  const encoder = new TextEncoder();
  let finished = false;
  let clientGone = false;

  const finishOnce = (status: "completed" | "failed", error?: string) => {
    if (finished) return;
    finished = true;
    void safeFinishExternalTurn({
      turnId: input.turnId,
      status,
      error,
    });
  };

  const settle = async (status: "completed" | "failed", error?: string) => {
    if (finished) return;
    try {
      await input.beforeFinish?.(status);
    } catch (err) {
      logger.error(
        {
          err: err instanceof Error ? err.message : String(err),
          turnId: input.turnId,
        },
        "Failed to keep the answer of an external chat turn"
      );
    }
    finishOnce(status, error);
  };

  /** Hand a chunk to the client; false once the client is gone. */
  const deliver = (
    controller: ReadableStreamDefaultController<Uint8Array>,
    chunk: Uint8Array
  ): boolean => {
    if (clientGone) return false;
    try {
      controller.enqueue(chunk);
      return true;
    } catch {
      clientGone = true;
      return false;
    }
  };

  return new ReadableStream<Uint8Array>({
    async start(controller) {
      if (
        input.leadingSseFrame &&
        !deliver(controller, encoder.encode(input.leadingSseFrame)) &&
        !input.keepRunningWhenClientGoes
      ) {
        finishOnce("failed", "client disconnected before first frame");
        try {
          await reader.cancel();
        } catch {
          /* ignore */
        }
        return;
      }

      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          input.onChunk?.(value);
          const handed = deliver(controller, value);
          if (handed) input.onDelivered?.(value);
          if (!handed && !input.keepRunningWhenClientGoes) {
            finishOnce("failed", "client disconnected");
            await reader.cancel().catch(() => undefined);
            return;
          }
        }
        await settle("completed");
        if (!clientGone) controller.close();
      } catch (err) {
        const message =
          err instanceof Error ? err.message : "upstream stream failed";
        await settle("failed", message);
        if (!clientGone) {
          try {
            controller.error(err);
          } catch {
            /* already closed */
          }
        }
      }
    },
    cancel() {
      clientGone = true;
      // The read loop in `start` carries the turn to its end.
      if (input.keepRunningWhenClientGoes) return;
      finishOnce("failed", "client disconnected");
      void reader.cancel().catch(() => undefined);
    },
  });
}

/** Header name used by both external doors for clients that read metadata. */
export const SYNAP_TURN_ID_HEADER = "X-Synap-Turn-Id";
