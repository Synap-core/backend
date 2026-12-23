/**
 * WAKE THE WAITS (Waits plan W2): what a fact's producer calls once the fact
 * is recorded, so the Waits that wait on it are looked up and evaluated now
 * (`workers/waits.ts`). A send only; the lookup by the fact's key runs in the
 * job, never on the producer's path.
 *
 * Kept apart from the evaluator so the producers (hold-resume's AI wake, the
 * api's answer door) import a queue name and a send, not the evaluator and
 * what it imports. An observation reaches its Waits through the Waits
 * reactor (`waits.ts`), from its owed delivery.
 *
 * Best-effort, like the hold-resume sends beside it: a failed send is logged
 * and the one sweeper's safety net (every 5 minutes) evaluates every waiting
 * Wait anyway. Never throws.
 */
import { getBoss } from "@synap/events";
import { createLogger } from "@synap-core/core";
import type { TransitionCause } from "@synap-core/types/lifecycle";

const logger = createLogger({ module: "waits-wake" });

/** The Waits queue: fan-out, per-Wait evaluation, the sweeper's tick, the backfill. */
export const WAITS_QUEUE = "waits";

/**
 * The dedup window of a fact's sends (`singletonSeconds`): on this
 * standard-policy queue a bare `singletonKey` dedups nothing (pg-boss 10.4.2,
 * `src/plans.js` `job_i4`); see waits.ts.
 */
export const WAIT_FACT_DEDUP_SECONDS = 3600;

/**
 * The fact keys of one recorded fact: Waits whose `until_ref` is one of
 * `refs` (in the one spelling, `waitUntilOf`), or, for a session that ended or
 * was answered, whose ref is an `answer:` on one of its slots.
 */
export interface WaitFactKeys {
  refs?: string[];
  answerSessionId?: string;
  /**
   * Things whose OWN Waits are judged now (`subject_type`, `subject_id`): a
   * question that became the person's is checked at once against the facts
   * already recorded (its birth check).
   */
  subjects?: Array<{ subjectType: string; subjectId: string }>;
}

/** The job data of the Waits queue. `{}` (the cron) = the one sweeper's tick. */
export type WaitsJobData =
  | {
      /** One fact's keys: look up the Waits on them, one job each. */
      fanout: WaitFactKeys;
      /** The recorded fact (an `events` id, a transition id), when there is one. */
      eventId: string | null;
      /** What caused the fact (a move's cause): the Wait's fire goes one link deeper. */
      cause?: TransitionCause | null;
    }
  | {
      /** One Wait to evaluate. */
      waitId: string;
      eventId: string | null;
      cause?: TransitionCause | null;
      /** Why it is evaluated now (logged; `lapse` may lapse it). */
      why: "event" | "birth" | "due" | "lapse" | "sweep";
      /**
       * The due-time job's own time (ISO): the queue released it by the
       * DATABASE clock, so the worker judges the date with max(now, dueAt),
       * never a clock a few ms behind.
       */
      dueAt?: string;
    }
  | { backfill: true }
  /** The cron's `{}`: the sweeper's tick. */
  | { tick?: true };

/**
 * JUDGE ONE WAIT NOW (push plan step 7, "judge news when bound"): a Wait just
 * bound whose condition may already hold (a news wake waits on the instant the
 * news happened) is sent its birth check, instead of waiting for the sweeper.
 * One job per Wait under its own key (`wait:<id>:birth`; the reactor's pause
 * path keys its birth check `wait:<id>:<transitionId>`, so both may run: the
 * evaluator is idempotent, the second finds the Wait ended); best-effort, the
 * sweeper recovers a lost send.
 */
export async function judgeWaitNow(waitId: string): Promise<void> {
  try {
    await getBoss().send(
      WAITS_QUEUE,
      {
        waitId,
        eventId: null,
        cause: null,
        why: "birth",
      } satisfies WaitsJobData,
      {
        singletonKey: `wait:${waitId}:birth`,
        singletonSeconds: WAIT_FACT_DEDUP_SECONDS,
      }
    );
  } catch (err) {
    logger.warn(
      { err, waitId },
      "wait birth check not sent — the sweeper evaluates it"
    );
  }
}

/** Wake the Waits on these fact keys (best-effort, never throws). */
export async function wakeWaits(
  keys: WaitFactKeys,
  source: { eventId: string | null; cause?: TransitionCause | null },
  /** One wake per fact: the fact's own id, when it has one. */
  singletonKey?: string
): Promise<void> {
  if (!keys.refs?.length && !keys.answerSessionId && !keys.subjects?.length)
    return;
  try {
    await getBoss().send(
      WAITS_QUEUE,
      {
        fanout: keys,
        eventId: source.eventId,
        cause: source.cause ?? null,
      } satisfies WaitsJobData,
      // A bare singletonKey dedups nothing on this standard-policy queue
      // (pg-boss 10.4.2): the window is what makes it one job per fact
      // ({@link WAIT_FACT_DEDUP_SECONDS}).
      singletonKey
        ? {
            singletonKey: `waits:fanout:${singletonKey}`,
            singletonSeconds: WAIT_FACT_DEDUP_SECONDS,
          }
        : {}
    );
  } catch (err) {
    logger.warn(
      { err, keys },
      "waits wake not sent — the sweeper's safety net (every 5 minutes) evaluates what waited on it"
    );
  }
}
