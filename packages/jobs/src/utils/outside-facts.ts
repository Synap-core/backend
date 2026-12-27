/**
 * WHICH OUTSIDE FACTS THE POD ITSELF ACTS ON (beyond firing automations): the
 * judgement of the observation writer (api `record-observation.ts`), stamped on
 * the owed row as `podActs`. The built-in rule that follows an outside fact
 * queues a job for these alone. Which types they are is their own module's to
 * say (`POD_ACTS_ON_FACTS`); no domain is named here.
 */
import { isPodRecordedFact, observationTrustClass } from "@synap/database";
import { POD_ACTS_ON_FACTS } from "@synap-core/types";

/**
 * The facts it acts on, the ones that may meet a fact check, and the ones
 * something WOULD act on were they not unverified: a person is asked about
 * those. `waitRef` is what a hold or a Wait on this fact is keyed by, as its
 * writer stamped it: null when nothing can wait on it.
 */
export function podActsOn(
  type: string,
  fact: {
    data?: Record<string, unknown>;
    trust?: string | null;
    waitRef?: string | null;
  }
): boolean {
  return (
    POD_ACTS_ON_FACTS.always.has(type) ||
    (POD_ACTS_ON_FACTS.whenPodRecorded.has(type) &&
      isPodRecordedFact(fact.data)) ||
    (observationTrustClass(fact.trust) === "asserted" && fact.waitRef != null)
  );
}
