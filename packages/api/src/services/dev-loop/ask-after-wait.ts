/**
 * The `ask_about_fact` effect: the Wait of an unverified fact came due
 * (`observations/wait-before-asking.ts`). In this order:
 *
 *   1. a verified copy settled it, or nothing waits on it any more: nothing;
 *   2. a claim that a change merged or closed is checked on GITHUB
 *      (`connectors/github-change.ts`):
 *        true   GitHub's own answer is recorded, with GitHub's time, as a fact
 *               of the POD's (`system`, the trust `dev.deployed` has: the pod
 *               read it itself and no producer said it). The claim keeps the
 *               trust it came with;
 *        false  the claim is dropped and logged: nothing recorded or asked;
 *        no answer that may come later: the same Wait tries once more first;
 *      what GitHub can't be asked joins its repository's ONE request, and THIS
 *      Wait goes on: it checks again until GitHub answers or the person does,
 *      so the request ends by itself once a connection reaches the repository;
 *   3. any other fact: the person is asked about it, once.
 */
import { createLogger } from "@synap-core/core";
import { UNVERIFIED_FACT_WAIT_ORIGIN } from "@synap-core/types/waits";
import type {
  WaitEffectOutside,
  WaitRunResult,
} from "@synap/jobs/workers/waits.js";
import { askGithubAboutChange } from "../../connectors/github-change.js";
import {
  acceptFactStanding,
  dropListedFact,
} from "../observations/accept-fact-list.js";
import { retireAcceptFactProposals } from "../observations/accept-unverified-fact.js";
import { recordObservation } from "../observations/record-observation.js";
import { hasVerifiedCopy } from "../observations/wait-before-asking.js";
import {
  judgeAssertedFact,
  type ProposeAssertedInput,
} from "./propose-asserted-pr.js";
import {
  askAboutUnverifiedFact,
  assertedInputOf,
  type FollowedFact,
} from "./run-observation.js";

const logger = createLogger({ module: "ask-after-wait" });

const MINUTE_S = 60;
const LEASE_SECONDS = 5 * MINUTE_S;
/** How long after an answer GitHub could not give it is asked once more. */
export const CHECK_AGAIN_SECONDS = 5 * MINUTE_S;
/** How often a listed claim looks for a connection that reaches its repository. */
export const CONNECTION_CHECK_SECONDS = 15 * MINUTE_S;
/** How often it asks a repository GitHub gave no usable answer about. */
export const UNREADABLE_CHECK_SECONDS = 60 * MINUTE_S;

/**
 * Did this Wait already run? A Wait keeps its first due time in what it waits
 * for; its `until_at` moves with each run (a claim, a later re-check).
 */
const hasRun = (wait: { untilRef: string; untilAt: Date | null }): boolean =>
  wait.untilAt !== null &&
  wait.untilRef !== `date:${wait.untilAt.toISOString()}`;

/** It is not asked about any more: off its repository's request, if on one. */
async function endUnasked(
  fact: FollowedFact,
  outcomeCode: string
): Promise<WaitRunResult> {
  if (fact.factKey) {
    await dropListedFact({
      userId: fact.userId,
      factKey: fact.factKey,
      why: "request_changed",
    });
  }
  return { status: "lost", outcomeCode };
}

/** Ask the person; a copy recorded while this filed did not see the request yet. */
async function ask(
  fact: FollowedFact,
  unchecked?: Parameters<typeof askAboutUnverifiedFact>[1]
): Promise<boolean> {
  const { proposal } = await askAboutUnverifiedFact(fact, unchecked);
  if (proposal && fact.factKey && (await hasVerifiedCopy(fact))) {
    const settled = { userId: fact.userId, factKey: fact.factKey };
    await retireAcceptFactProposals(settled);
    await dropListedFact({ ...settled, why: "record_landed" });
  }
  return proposal !== null;
}

/** A claim that a change merged or closed. */
async function checkThenAsk(
  fact: FollowedFact,
  claim: ProposeAssertedInput & { kind: "merged" | "closed" },
  retried: boolean
): Promise<WaitRunResult> {
  const standing = await acceptFactStanding({
    userId: fact.userId,
    eventId: fact.eventId,
    factKey: fact.factKey ?? null,
    type: fact.eventType,
  });
  if (standing?.state === "answered") {
    return { status: "lost", outcomeCode: "answered" };
  }
  if (!(await judgeAssertedFact(claim)).wouldAct) {
    // Its rooms still hear what it says, as they do when nothing is asked.
    if (!standing) await ask(fact);
    return endUnasked(fact, "nothing_waits");
  }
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
    if (fact.factKey) {
      await dropListedFact({
        userId: fact.userId,
        factKey: fact.factKey,
        why: "record_landed",
      });
    }
    return { status: "applied", outcomeCode: "confirmed" };
  }
  if (check.status === "denied") {
    logger.warn(
      { eventId: fact.eventId, factKey: fact.factKey, says: claim.kind },
      "an unverified source said something GitHub says is not so: dropped"
    );
    return endUnasked(fact, "denied");
  }
  if (check.transient && !retried) {
    return { status: "again", afterSeconds: CHECK_AGAIN_SECONDS };
  }
  // Already asked, and only GitHub's own trouble since: its words still hold.
  if (!(standing && check.transient) && !(await ask(fact, check.why))) {
    return { status: "lost", outcomeCode: "nothing_waits" };
  }
  return {
    status: "again",
    afterSeconds:
      check.why === "unreadable"
        ? UNREADABLE_CHECK_SECONDS
        : CONNECTION_CHECK_SECONDS,
  };
}

/** Registered at boot (`registerWaitEffect`, apps/api). */
export const askAboutFactWaitEffect: WaitEffectOutside = {
  origins: [UNVERIFIED_FACT_WAIT_ORIGIN],
  // It asks, or records what GitHub said: what moves then is that fact's own.
  moves: false,
  leaseSeconds: LEASE_SECONDS,
  async run({ wait, effect }) {
    const fact = effect.params?.fact as FollowedFact | undefined;
    if (!fact) return { status: "lost", outcomeCode: "no_fact" };
    if (await hasVerifiedCopy(fact)) return endUnasked(fact, "verified_copy");
    const claim = assertedInputOf(fact);
    if (claim?.kind) {
      return checkThenAsk(fact, { ...claim, kind: claim.kind }, hasRun(wait));
    }
    return (await ask(fact))
      ? { status: "applied" }
      : { status: "lost", outcomeCode: "nothing_waits" };
  },
};
