/**
 * The `ask_about_fact` effect: the Wait of an unverified fact came due
 * (`observations/wait-before-asking.ts`). A verified copy settled it: nothing.
 * Else the one request is filed, when something still waits on the fact.
 */
import { UNVERIFIED_FACT_WAIT_ORIGIN } from "@synap-core/types/waits";
import type { WaitEffectOutside } from "@synap/jobs/workers/waits.js";
import { retireAcceptFactProposals } from "../observations/accept-unverified-fact.js";
import { hasVerifiedCopy } from "../observations/wait-before-asking.js";
import {
  askAboutUnverifiedFact,
  type FollowedFact,
} from "./run-observation.js";

const LEASE_SECONDS = 5 * 60;

/** Registered at boot (`registerWaitEffect`, apps/api). */
export const askAboutFactWaitEffect: WaitEffectOutside = {
  origins: [UNVERIFIED_FACT_WAIT_ORIGIN],
  // It asks; it moves nothing.
  moves: false,
  leaseSeconds: LEASE_SECONDS,
  async run({ effect }) {
    const fact = effect.params?.fact as FollowedFact | undefined;
    if (!fact) return { status: "lost", outcomeCode: "no_fact" };
    if (await hasVerifiedCopy(fact)) {
      return { status: "lost", outcomeCode: "verified_copy" };
    }
    const { proposal } = await askAboutUnverifiedFact(fact);
    if (!proposal) return { status: "lost", outcomeCode: "nothing_waits" };
    // A copy recorded while this filed looked for the request before it stood.
    if (await hasVerifiedCopy(fact)) {
      await retireAcceptFactProposals({
        userId: fact.userId,
        factKey: fact.factKey!,
      });
    }
    return { status: "applied" };
  },
};
