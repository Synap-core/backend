/**
 * Every fact that changes a needs-you row queues one projection job, keyed on
 * the fact, so a redelivery (or the older emit beside the owed delivery) is
 * one job. Off unless the pod setting `needsYouProjection` is `true`
 * (`pod_settings.settings`, read at each fact, so it flips without a restart):
 * nothing reads the table yet (C3 backfills and compares, C4 cuts over).
 */
import { createLogger } from "@synap-core/core";
import { registerReactor, type Reactor } from "@synap/events";
import {
  NEEDS_YOU_PROJECTION_QUEUE,
  type NeedsYouProjectionJob,
} from "@synap/jobs/workers/needs-you-projection.js";
import { readPodSettingsKey } from "../../media-copy/backfill-media-copy.js";
import { isProjectedFactType } from "./fact-types.js";

const logger = createLogger({ module: "needs-you-projection" });

/** The pod setting that turns the projector on. Absent = off. */
export const NEEDS_YOU_PROJECTION_SETTING = "needsYouProjection";

/**
 * A failed read is off, and said: a throw here would stop the reactors after
 * this one, for a projection nothing reads yet.
 */
async function projectionOn(): Promise<boolean> {
  try {
    return (await readPodSettingsKey(NEEDS_YOU_PROJECTION_SETTING)) === true;
  } catch (err) {
    logger.warn({ err }, "needs-you projection setting unreadable: skipped");
    return false;
  }
}

/** One job per fact per window (as the other fact-keyed sends). */
const FACT_DEDUP_SECONDS = 3600;

const factTypeOf = (p: { subjectType: string; action: string }) =>
  `${p.subjectType}.${p.action}.completed`;

export const needsYouProjectionReactor: Reactor = {
  id: "needs-you-projection",
  match: (payload) => isProjectedFactType(factTypeOf(payload)),
  async handler(payload, { boss }) {
    if (!(await projectionOn())) return;
    const factId = payload.eventId ?? null;
    await boss.send(
      NEEDS_YOU_PROJECTION_QUEUE,
      {
        factType: factTypeOf(payload),
        subjectId: payload.subjectId,
        factId,
        userId: payload.userId,
      } satisfies NeedsYouProjectionJob,
      factId
        ? {
            singletonKey: `needs-you-projection:${factId}`,
            singletonSeconds: FACT_DEDUP_SECONDS,
          }
        : {}
    );
  },
};

let registered = false;

/** Register the reactor, in every process role. Idempotent. */
export function registerNeedsYouProjectionReactor(): void {
  if (registered) return;
  registered = true;
  registerReactor(needsYouProjectionReactor);
}
