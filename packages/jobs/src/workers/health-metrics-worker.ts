/**
 * The pod health metrics tick — every 15 minutes, the due registered health
 * metrics are read and their readings stored in `health_snapshots` (plan
 * 8e355eba, wave W1; `api/src/services/health/tick.ts`).
 *
 * A handler SLOT filled by the api layer at boot (the one-way `api → jobs`
 * dependency): the metrics read the pod through api services — the same IoC
 * as `pod-health-worker.ts`. jobs owns only the queue and its cron (one run
 * per tick across processes).
 */

import { createLogger } from "@synap-core/core";

const logger = createLogger({ module: "health-metrics-worker" });

export const HEALTH_METRICS_QUEUE = "health-metrics-tick";
/** Every 15 min: live metrics each tick, daily ones once a day. */
export const HEALTH_METRICS_CRON = "*/15 * * * *";

export interface HealthMetricsJobResult {
  evaluated: number;
  written: number;
  failed: number;
  pruned: number;
}

type HealthMetricsHandler = () => Promise<HealthMetricsJobResult>;

let healthMetricsHandler: HealthMetricsHandler | null = null;

export function registerHealthMetricsHandler(fn: HealthMetricsHandler): void {
  healthMetricsHandler = fn;
}

export async function handleHealthMetrics(): Promise<HealthMetricsJobResult | null> {
  if (!healthMetricsHandler) {
    // Boot order: the cron can fire before the api filled the slot. Nothing
    // is lost: the next tick reads every metric that is still due.
    logger.warn("health-metrics handler not registered yet — skipped");
    return null;
  }
  return healthMetricsHandler();
}
