/**
 * The `ask_about_fact` effect: the Wait of an unverified fact came due
 * (`observations/wait-before-asking.ts`). In this order:
 *
 *   1. a verified copy settled it: nothing;
 *   2. a claim that a change merged or closed is checked on GITHUB, when
 *      something still waits on it (`connectors/github-change.ts`):
 *        true      GitHub's own answer is recorded, with GitHub's time, as a
 *                  fact of the POD's (`system`, the trust `dev.deployed` has:
 *                  the pod read it itself and no producer said it). The claim
 *                  keeps the trust it came with;
 *        false     the claim is dropped and logged: nothing recorded or asked;
 *        no answer the same Wait tries once more, then 3;
 *   3. the person is asked, when something still waits on the fact.
 */
import { createLogger } from "@synap-core/core";
import { UNVERIFIED_FACT_WAIT_ORIGIN } from "@synap-core/types/waits";
import type { WaitEffectOutside } from "@synap/jobs/workers/waits.js";
import { askGithubAboutChange } from "../../connectors/github-change.js";
import { retireAcceptFactProposals } from "../observations/accept-unverified-fact.js";
import { recordObservation } from "../observations/record-observation.js";
import { hasVerifiedCopy } from "../observations/wait-before-asking.js";
import { judgeAssertedFact } from "./propose-asserted-pr.js";
import {
  askAboutUnverifiedFact,
  assertedInputOf,
  type FollowedFact,
} from "./run-observation.js";

const logger = createLogger({ module: "ask-after-wait" });

const LEASE_SECONDS = 5 * 60;
/** How long after an answer GitHub could not give it is asked once more. */
export const CHECK_AGAIN_SECONDS = 5 * 60;

/**
 * Did this Wait already run? A Wait keeps its first due time in what it waits
 * for; its `until_at` moves with each run (a claim, a later re-check).
 */
const hasRun = (wait: { untilRef: string; untilAt: Date | null }): boolean =>
  wait.untilAt !== null &&
  wait.untilRef !== `date:${wait.untilAt.toISOString()}`;

/** Registered at boot (`registerWaitEffect`, apps/api). */
export const askAboutFactWaitEffect: WaitEffectOutside = {
  origins: [UNVERIFIED_FACT_WAIT_ORIGIN],
  // It asks, or records what GitHub said: what moves then is that fact's own.
  moves: false,
  leaseSeconds: LEASE_SECONDS,
  async run({ wait, effect }) {
    const fact = effect.params?.fact as FollowedFact | undefined;
    if (!fact) return { status: "lost", outcomeCode: "no_fact" };
    if (await hasVerifiedCopy(fact)) {
      return { status: "lost", outcomeCode: "verified_copy" };
    }
    const claim = assertedInputOf(fact);
    if (claim?.kind && (await judgeAssertedFact(claim)).wouldAct) {
      const check = await askGithubAboutChange({
        userId: fact.userId,
        says: claim.kind,
        data: fact.data,
      });
      if (check.status === "confirmed") {
        await recordObservation({
          ...check.fact,
          subjectType: fact.subjectType ?? "observation",
          userId: fact.userId,
          ...(fact.workspaceId ? { workspaceId: fact.workspaceId } : {}),
          trust: "system",
          grant: null,
        });
        return { status: "applied", outcomeCode: "confirmed" };
      }
      if (check.status === "denied") {
        logger.warn(
          { eventId: fact.eventId, factKey: fact.factKey, says: claim.kind },
          "an unverified source said something GitHub says is not so: dropped"
        );
        return { status: "lost", outcomeCode: "denied" };
      }
      if (check.transient && !hasRun(wait)) {
        return { status: "again", afterSeconds: CHECK_AGAIN_SECONDS };
      }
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
