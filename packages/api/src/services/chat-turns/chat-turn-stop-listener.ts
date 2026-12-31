/**
 * A STOP REACHES THE PROCESS THAT RUNS THE TURN. The stop door writes the
 * durable `cancel_requested` and announces the turn in the same transaction
 * (`requestChatTurnCancellation`); this LISTEN aborts the turn if it runs
 * here, whichever process took the request.
 *
 * {@link abortStoppedTurns} is the net: a NOTIFY sent while the LISTEN was down
 * is lost, so every (re)LISTEN re-reads the turns running here, and so does a
 * slow check while there are any.
 */
import { and, chatTurns, db, eq, inArray } from "@synap/database";
import {
  listenWithHeartbeat,
  postgresNotifySource,
  type NotifySource,
} from "@synap/events";
import { createLogger } from "@synap-core/core";
import { windowMs } from "@synap-core/types/time";
import { abortActiveChatTurn, activeChatTurnIds } from "./chat-turn-runtime.js";
import { CHAT_TURN_STOP_CHANNEL } from "./chat-turn-store.js";

const logger = createLogger({ module: "chat-turn-stop" });

function abortTurn(turnId: string): void {
  if (abortActiveChatTurn(turnId))
    logger.info({ turnId }, "Observed durable chat cancellation");
}

/** Abort every turn running here whose stop was asked. Never throws. */
export async function abortStoppedTurns(): Promise<void> {
  const ids = activeChatTurnIds();
  if (ids.length === 0) return;
  try {
    const stopped = await db
      .select({ id: chatTurns.id })
      .from(chatTurns)
      .where(
        and(inArray(chatTurns.id, ids), eq(chatTurns.cancelRequested, true))
      );
    for (const { id } of stopped) abortTurn(id);
  } catch (err) {
    logger.warn({ err }, "Could not read chat cancellations; checked again");
  }
}

export async function startChatTurnStopListener(
  opts: { source?: NotifySource; heartbeatMs?: number; checkMs?: number } = {}
): Promise<{ stop: () => Promise<void> }> {
  const listener = await listenWithHeartbeat({
    channel: CHAT_TURN_STOP_CHANNEL,
    source: opts.source ?? postgresNotifySource,
    heartbeatMs: opts.heartbeatMs,
    log: logger,
    onNotify: abortTurn,
    onListen: () => void abortStoppedTurns(),
  });
  const net = setInterval(
    () => void abortStoppedTurns(),
    opts.checkMs ?? windowMs("chatTurnStopFallbackCheck")
  );
  net.unref?.();
  return {
    stop: async () => {
      clearInterval(net);
      await listener.stop();
    },
  };
}
