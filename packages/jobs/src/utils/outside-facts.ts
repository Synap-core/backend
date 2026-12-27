/**
 * WHICH OUTSIDE FACTS THE POD ITSELF ACTS ON (beyond firing automations): the
 * judgement of the observation writer (api `record-observation.ts`), stamped on
 * the owed row as `podActs`. The built-in rule that follows an outside fact
 * queues a job for these alone.
 */
import { isPodRecordedFact, observationTrustClass } from "@synap/database";
import { DEV_LOOP_EVENT_TYPES, holdDevFactOf } from "@synap-core/types";

/** These move the work they name: api `dev-loop/merge-sweeper.ts`. */
const DEV_LOOP_ACTED_ON: ReadonlySet<string> = new Set([
  DEV_LOOP_EVENT_TYPES.prMerged,
  DEV_LOOP_EVENT_TYPES.prClosed,
]);

/**
 * The facts that may meet a session's fact check (`session.facts`) without
 * moving anything else: a finished run, a deploy. Only when the pod recorded
 * them (`isPodRecordedFact`): no other copy can grade one.
 */
const DEV_LOOP_GRADED: ReadonlySet<string> = new Set([
  DEV_LOOP_EVENT_TYPES.ciFinished,
  DEV_LOOP_EVENT_TYPES.deployed,
]);

/**
 * The facts it acts on, the ones that may meet a fact check, and the ones
 * something WOULD act on were they not unverified: a person is asked about
 * those.
 */
export function podActsOn(
  type: string,
  data: Record<string, unknown> | undefined,
  trust: string | null | undefined
): boolean {
  return (
    DEV_LOOP_ACTED_ON.has(type) ||
    (DEV_LOOP_GRADED.has(type) && isPodRecordedFact(data)) ||
    (observationTrustClass(trust) === "asserted" &&
      holdDevFactOf(type, data) !== null)
  );
}
