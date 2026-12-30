/**
 * The needs-you projection job: one session, or one person and family, whose
 * rows an event may have changed. Queued by the reactor in @synap/api. The projector is api-side (it calls the
 * needs-you reads), so @synap/api fills the runner slot at boot.
 *
 * The same queue carries the 5-minute shadow tick (the comparison with
 * today's read, then the repair), so one worker takes them one at a time.
 */
import type PgBoss from "pg-boss";
import { createLogger } from "@synap-core/core";

const logger = createLogger({ module: "needs-you-projection" });

export const NEEDS_YOU_PROJECTION_QUEUE = "needs-you-projection";

/** What to recompute: one session's rows, or one person's rows of one family. */
export type NeedsYouTarget =
  { sessionId: string } | { userId: string; family: string };

/** `factId`: the first event that asked for it. */
export type NeedsYouProjectionJob = NeedsYouTarget & { factId: string | null };

/**
 * A burst of events about one target is two recomputes, not one each: the
 * first event's, at once, and one after the slot ends, which sees them all
 * (each re-reads what waits now). As the image copy (`media-copy-reactor.ts`).
 */
const SLOT_SECONDS = 10;

export async function sendNeedsYouProjection(
  boss: Pick<PgBoss, "send">,
  job: NeedsYouProjectionJob
): Promise<void> {
  const target =
    "sessionId" in job
      ? `session:${job.sessionId}`
      : `${job.family}:${job.userId}`;
  await boss.send(NEEDS_YOU_PROJECTION_QUEUE, job, {
    singletonKey: `needs-you-projection:${target}`,
    singletonSeconds: SLOT_SECONDS,
    singletonNextSlot: true,
  });
}

export const NEEDS_YOU_SHADOW_CRON = "*/5 * * * *";
/** The data the cron sends; a fact job never carries it. */
export const NEEDS_YOU_SHADOW_TICK = { shadowTick: true } as const;

type NeedsYouProjector = (job: NeedsYouProjectionJob) => Promise<void>;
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
