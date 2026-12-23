/**
 * The needs-you projection job: one per fact that changes a needs-you row,
 * queued by the reactor in @synap/api. The projector is api-side (it calls the
 * needs-you reads), so @synap/api fills the runner slot at boot.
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
}

type NeedsYouProjector = (fact: NeedsYouProjectionJob) => Promise<void>;

let projector: NeedsYouProjector | null = null;

export function registerNeedsYouProjector(fn: NeedsYouProjector): void {
  projector = fn;
}

export async function handleNeedsYouProjection(
  job: PgBoss.Job<NeedsYouProjectionJob>
): Promise<void> {
  if (!projector) {
    logger.warn("needs-you projector not registered: job skipped");
    return;
  }
  await projector(job.data);
}
