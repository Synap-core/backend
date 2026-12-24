/**
 * Where one chat turn spends its time on the pod, before and after the AI service: ONE structured log line per turn
 * (`"chat turn timing"`), read from the live logs the way the service's own `"turn first token"` line is (24 Dec 2026:
 * an answer took 4.9 to 11.5 s and nothing said how much of it was the pod's own preparation).
 *
 * Milliseconds are counted from the request's arrival. The marks that mean the same as the service's are named the same
 * (`first_token`), and the line carries `channelId`, which the service logs as `threadId`, and `turnId`, which it
 * receives as the run id: the two lines join on them.
 *
 *   marks  request_received (0), prepared (every refusal passed, the turn reserved), is_called (the request to the AI
 *          service sent), is_responded (its headers back), first_event (its first bytes), first_token (the first
 *          answer text received), first_token_sent (that chunk handed to the client's stream), ended (the stream finished)
 *   steps  each preparation step's own duration: target, gate, model_check, overrides, personality, thread_create,
 *          durable_turn, resolve_is, agent_user, delegation
 *
 * Codes, counts and milliseconds only: never the question, a name, an email, a token or an answer.
 */
import { createLogger } from "@synap-core/core";

const logger = createLogger({ module: "chat-turn-timing" });

export type TurnTimer = {
  /** Records `phase` once, in milliseconds since the request arrived. */
  mark: (phase: string) => void;
  /** Times `run` under `name` (first run only) and hands its answer, or its error, back unchanged. */
  step: <T>(name: string, run: () => Promise<T>) => Promise<T>;
  /** The ids the line joins on. */
  identify: (ids: { channelId?: string; turnId?: string }) => void;
  /** The stream owns the line: it is written when the stream ends, not when the response is returned. */
  streaming: () => void;
  isStreaming: () => boolean;
  /** Writes the line, once. */
  finish: (outcome: string, status: number | null) => void;
};

export function createTurnTimer(
  door: { appTurn: boolean },
  now: () => number = Date.now
): TurnTimer {
  const startedAt = now();
  const marks: Record<string, number> = { request_received: 0 };
  const steps: Record<string, number> = {};
  const ids: { channelId?: string; turnId?: string } = {};
  let streaming = false;
  let written = false;

  return {
    mark(phase) {
      if (!(phase in marks)) marks[phase] = now() - startedAt;
    },
    async step(name, run) {
      const began = now();
      try {
        return await run();
      } finally {
        if (!(name in steps)) steps[name] = now() - began;
      }
    },
    identify(next) {
      Object.assign(ids, next);
    },
    streaming() {
      streaming = true;
    },
    isStreaming: () => streaming,
    finish(outcome, status) {
      if (written) return;
      written = true;
      marks.ended = now() - startedAt;
      logger.info(
        {
          ...ids,
          appTurn: door.appTurn,
          outcome,
          status,
          msSinceRequest: marks,
          stepMs: steps,
        },
        "chat turn timing"
      );
    },
  };
}
