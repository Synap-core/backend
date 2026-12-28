/**
 * Script-once sweeper (cron: every minute).
 *
 * Thin scheduler: on a tick it invokes the api-side sweeper
 * (`sweepScriptOnce`, services/host-jobs/script-once-core), which ends every
 * `script_once` job that is out of time (not approved in time, approved but
 * never leased or collected, running with no heartbeat or past every limit)
 * and ERASES the key of every ended job. The key of a script run once must not
 * outlive its window just because no computer is leasing and nobody is reading
 * a card: this is the timer that makes that true.
 *
 * Runs IN the backend (apps/api) process; @synap/jobs cannot import @synap/api
 * (circular dep), so apps/api fills this slot at boot via
 * `registerScriptOnceSweeper()` (the same IoC pattern as the compute lease
 * sweeper). Unregistered, a tick is logged LOUD and skipped.
 */

import type PgBoss from "pg-boss";
import { createLogger } from "@synap-core/core";

const logger = createLogger({ module: "script-once-sweeper" });

export const SCRIPT_ONCE_SWEEPER_QUEUE = "script-once-sweeper";
export const SCRIPT_ONCE_SWEEPER_CRON = "* * * * *";

type ScriptOnceSweeper = () => Promise<unknown>;

let sweeper: ScriptOnceSweeper | null = null;

export function registerScriptOnceSweeper(fn: ScriptOnceSweeper): void {
  sweeper = fn;
}

export async function handleScriptOnceSweep(
  _job?: PgBoss.Job
): Promise<void> {
  if (!sweeper) {
    logger.error(
      "script-once sweeper not registered — script keys past their window are not erased this tick"
    );
    return;
  }
  try {
    const result = await sweeper();
    logger.info({ result }, "script-once sweep complete");
  } catch (err) {
    logger.error({ err }, "script-once sweep failed");
  }
}
