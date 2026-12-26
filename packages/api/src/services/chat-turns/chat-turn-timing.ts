/**
 * Where one chat turn spends its time on the pod: ONE structured log line per turn on the durable turn door
 * (`POST /api/hub/chat/turns` and `POST /api/chat/turns`), message `"chat turn timing"`. Read it from the live logs the
 * way the AI service's own `"turn first token"` line is (24 Dec 2026: an answer took 4.9 to 11.5 s and nothing said how
 * much of it was the pod's own preparation).
 *
 * Fields: `door` ("app" | "person"), `outcome` ("completed" | "failed" | "replayed"), `turnId` and `channelId` (the AI
 * service logs the second as `threadId`: the two lines join on it), and `ms`, the marks in milliseconds since the door's
 * handler began (after its authentication middleware):
 *
 *   request_received   0
 *   checks_done        the door's own checks passed, the turn is handed to `channels.sendMessage`
 *   start_frame        the `start` frame (the user message is stored, the turn reserved)
 *   is_sent            the request to the AI service is sent
 *   is_headers         its response headers are back
 *   first_step         the first step frame (the service's "Assembling context...")
 *   first_word         the first answer text
 *   last_word          the last answer text
 *   stored             the terminal frame is journaled and the stream is closing
 *
 * A mark the turn never reached (a refusal, a reconnect, a turn with no text) is absent. Codes, ids and milliseconds
 * only: never the question, a name, an email, a token or an answer.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import { createLogger } from "@synap-core/core";

const logger = createLogger({ module: "chat-turn-timing" });

export type TurnTimer = {
  /** Records `phase` once, in milliseconds since the handler began. */
  mark: (phase: string) => void;
  /** Records `phase` every time it is called: the last call wins (the last word). */
  markLast: (phase: string) => void;
  /** The ids the line joins on. */
  identify: (ids: { channelId?: string; turnId?: string }) => void;
  /** Writes the line, once, with the `stored` mark. */
  finish: (outcome: "completed" | "failed" | "replayed") => void;
};

export function createTurnTimer(
  door: { appTurn: boolean },
  startedAt: number = Date.now(),
  now: () => number = Date.now
): TurnTimer {
  const marks: Record<string, number> = { request_received: 0 };
  const ids: { channelId?: string; turnId?: string } = {};
  let written = false;
  const since = () => Math.max(0, now() - startedAt);

  return {
    mark(phase) {
      if (!(phase in marks)) marks[phase] = since();
    },
    markLast(phase) {
      marks[phase] = since();
    },
    identify(next) {
      Object.assign(ids, next);
    },
    finish(outcome) {
      if (written) return;
      written = true;
      marks.stored = since();
      logger.info(
        {
          ...ids,
          door: door.appTurn ? "app" : "person",
          outcome,
          ms: marks,
        },
        "chat turn timing"
      );
    },
  };
}

const timerStorage = new AsyncLocalStorage<TurnTimer>();

/** Runs `operation` with `timer` as the turn's timer, for code far below the door (`channels.sendMessage`). */
export function runWithTurnTimer<T>(timer: TurnTimer, operation: () => T): T {
  return timerStorage.run(timer, operation);
}

/** The timer of the turn this code runs in, if a door started one. Never throws. */
export function currentTurnTimer(): TurnTimer | undefined {
  return timerStorage.getStore();
}
