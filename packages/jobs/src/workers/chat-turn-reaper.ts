/**
 * Chat Turn Reaper
 *
 * Failsafe for durable chat turns that stay `status:'running'` forever when
 * the process crashes mid-stream (API OOM / redeploy SIGTERM / unhandled
 * throw between turn start and the terminal complete/fail write). Without
 * this, diagnose GLOBAL can list them as stuck, but nothing ever finalizes
 * the ledger row — the turn journal never gains a terminal event and the
 * row blocks reconnection semantics forever.
 *
 * Mirrors the automation-run-reaper / focus-session-reaper substrate:
 *   - pure `reapStuckChatTurns({ olderThanMinutes })` for CLI/manual reuse
 *   - pg-boss cron worker that calls it
 *   - cutoff computed in SQL (`int * interval`) so no Date param is bound
 *     (postgres.js 3.4.8 crashes on Date/object bind params on the pod image)
 *
 * Only touches `running` rows older than the threshold. System job — no
 * USER floor. No new tables.
 */

import { db, and, eq, drizzleSql, chatTurns } from "@synap/database";
import { createLogger } from "@synap-core/core";
import { workClockIn } from "@synap-core/types/work-clock";

const logger = createLogger({ module: "chat-turn-reaper" });

export const CHAT_TURN_REAPER_QUEUE = "chat-turn-reaper";
/** Every 15 min: with the 30-min window, a dead turn is failed within 45 min. */
export const CHAT_TURN_REAPER_CRON = "*/15 * * * *";

/**
 * Default stuck window (minutes). A running turn this old has no responder:
 * the pod's own IS stream aborts at 8 minutes (`send-message.ts`), an A2AI
 * job expires at 5. Until 16 Dec 2026 it was 2 hours (finding 6a5973e9), and
 * a running turn reads as "an agent is working" on every surface (session
 * liveness) for that long. A turn reaped while something still streams it is
 * not lost: its own finish rewrites the row. The existing deploy override
 * `CHAT_TURN_STUCK_HOURS` still wins when set (no new env knob: behaviour is a
 * pod setting, `scripts/env-config.tripwire.test.ts`). It is the work clock's
 * `quiet` rung (30 min): a turn with no responder that long has gone quiet.
 */
export const DEFAULT_CHAT_TURN_STUCK_MINUTES = workClockIn("quiet", "minutes");

/** Stable error token written on reaped turns (grep-friendly, diagnose-friendly). */
export const STUCK_TIMEOUT_ERROR = "stuck_timeout";

/**
 * Resolve the stuck threshold in minutes: `CHAT_TURN_STUCK_HOURS` (in hours,
 * a deploy that set it keeps its value) when it parses to a finite positive
 * number, else the default. Exported so tests can lock the parsing contract
 * without re-reading process.env by hand.
 */
export function getChatTurnStuckMinutes(
  env: NodeJS.ProcessEnv = process.env
): number {
  const raw = env.CHAT_TURN_STUCK_HOURS;
  if (raw === undefined || raw === "") return DEFAULT_CHAT_TURN_STUCK_MINUTES;
  const hours = Number(raw);
  if (!Number.isFinite(hours) || hours <= 0) {
    return DEFAULT_CHAT_TURN_STUCK_MINUTES;
  }
  return hours * 60;
}

/**
 * Pure-ish reaper: finalize chat_turns that have been `running` longer than
 * `olderThanMinutes`. Returns the ids that flipped so callers can log/assert.
 *
 * Only touches `status='running'` rows; completed/failed/cancelled are never
 * rewritten. Uses SQL `now() - (N::int * interval '1 minute')` for the cutoff
 * (no Date bind).
 */
export async function reapStuckChatTurns(opts?: {
  olderThanMinutes?: number;
}): Promise<{ reaped: string[]; olderThanMinutes: number }> {
  const olderThanMinutes = opts?.olderThanMinutes ?? getChatTurnStuckMinutes();
  // Clamp to int for the SQL cast; a fraction of a minute is not worth the
  // interval arithmetic for a failsafe.
  const minutesInt = Math.max(1, Math.floor(olderThanMinutes));

  const reaped = await db
    .update(chatTurns)
    .set({
      status: "failed",
      error: STUCK_TIMEOUT_ERROR,
      completedAt: new Date(),
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(chatTurns.status, "running"),
        drizzleSql`${chatTurns.startedAt} < now() - (${minutesInt}::int * interval '1 minute')`
      )
    )
    .returning({ id: chatTurns.id });

  return { reaped: reaped.map((r) => r.id), olderThanMinutes: minutesInt };
}

/** Called by the cron scheduler every ~15 minutes. */
export async function handleChatTurnReaper(): Promise<void> {
  try {
    const { reaped, olderThanMinutes } = await reapStuckChatTurns();

    if (reaped.length === 0) {
      logger.debug({ olderThanMinutes }, "No stuck chat turns to reap");
      return;
    }

    logger.info(
      { reaped: reaped.length, olderThanMinutes, ids: reaped },
      "Chat turn reaper failed stuck running turns"
    );
  } catch (err) {
    logger.error({ err }, "Chat turn reaper failed");
    throw err; // Let pg-boss handle retry.
  }
}
