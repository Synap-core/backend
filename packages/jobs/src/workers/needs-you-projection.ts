/**
 * The needs-you projection job: one per fact that changes a needs-you row,
 * queued by the reactor in @synap/api. The projector is api-side (it calls the
 * needs-you reads), so @synap/api fills the runner slot at boot.
 *
 * The same queue carries the 5-minute shadow tick (backfill or sweep, then the
 * comparison with today's read), so one worker takes them one at a time.
 */
import type PgBoss from "pg-boss";
import { createLogger } from "@synap-core/core";

const logger = createLogger({ module: "needs-you-projection" });

export const NEEDS_YOU_PROJECTION_QUEUE = "needs-you-projection";

export interface NeedsYouProjectionJob {
  /** `<subjectType>.<action>.completed`. */
  factType: string;
  subjectId: string;
  factId: string | null;
  /** Who the fact names; absent on a job queued before this field. */
  userId?: string | null;
}

export const NEEDS_YOU_SHADOW_CRON = "*/5 * * * *";
/** The data the cron sends; a fact job never carries it. */
export const NEEDS_YOU_SHADOW_TICK = { shadowTick: true } as const;

type NeedsYouProjector = (fact: NeedsYouProjectionJob) => Promise<void>;
type NeedsYouShadowTick = () => Promise<unknown>;

let shadowTick: NeedsYouShadowTick | null = null;

export function registerNeedsYouShadowTick(fn: NeedsYouShadowTick): void {
  shadowTick = fn;
}

let projector: NeedsYouProjector | null = null;

export function registerNeedsYouProjector(fn: NeedsYouProjector): void {
  projector = fn;
}

export async function handleNeedsYouProjection(
  job: PgBoss.Job<NeedsYouProjectionJob | typeof NEEDS_YOU_SHADOW_TICK>
): Promise<void> {
  if ("shadowTick" in job.data) {
    // Not registered yet at boot: the next tick runs it.
    if (!shadowTick) logger.warn("needs-you shadow tick not registered");
    else await shadowTick();
    return;
  }
  if (!projector) {
    logger.warn("needs-you projector not registered: job skipped");
    return;
  }
  await projector(job.data);
}
