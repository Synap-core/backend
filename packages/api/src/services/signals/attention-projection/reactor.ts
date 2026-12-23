/**
 * Every fact that changes a needs-you row queues one projection job, keyed on
 * the fact, so a redelivery (or the older emit beside the owed delivery) is
 * one job. Off unless `NEEDS_YOU_PROJECTION=on`: nothing reads the table yet
 * (C3 backfills and compares, C4 cuts over).
 */
import { registerReactor, type Reactor } from "@synap/events";
import {
  NEEDS_YOU_PROJECTION_QUEUE,
  type NeedsYouProjectionJob,
} from "@synap/jobs/workers/needs-you-projection.js";
import { isProjectedFactType } from "./fact-types.js";

/** One job per fact per window (as the other fact-keyed sends). */
const FACT_DEDUP_SECONDS = 3600;

const factTypeOf = (p: { subjectType: string; action: string }) =>
  `${p.subjectType}.${p.action}.completed`;

export const needsYouProjectionReactor: Reactor = {
  id: "needs-you-projection",
  match: (payload) =>
    process.env.NEEDS_YOU_PROJECTION === "on" &&
    isProjectedFactType(factTypeOf(payload)),
  async handler(payload, { boss }) {
    const factId = payload.eventId ?? null;
    await boss.send(
      NEEDS_YOU_PROJECTION_QUEUE,
      {
        factType: factTypeOf(payload),
        subjectId: payload.subjectId,
        factId,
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
