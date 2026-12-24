/**
 * THE trigger for holds that wait on the person (plan 07f8a997 "Agents wait
 * on anything", W1 part C): `until.moves` = `answer:<session>/<slot>` or
 * `proposal:<id>`. Sent by the answer door (`answerExpectedOutput`) once an
 * answer is recorded; the hold-resume job (`@synap/jobs`) re-checks the wait
 * holds that name it and resumes the met ones, so a sleeping agent's session
 * comes back now rather than at the hourly sweep. A proposal's decision needs
 * no send: hold-resume's reactor checks its waits on the proposal's
 * transition.
 *
 * Best-effort, like the dev-fact trigger (`record-observation.ts`): a failed
 * send is logged and the hourly sweep finds the hold anyway. Never throws.
 */
import { getBoss } from "@synap/events";
import { createLogger } from "@synap-core/core";
import {
  HOLD_RESUME_QUEUE,
  holdResumeOnce,
  type HoldResumeJobData,
} from "@synap/jobs/workers/hold-resume.js";
import { wakeWaits } from "@synap/jobs/workers/waits-wake.js";

const logger = createLogger({ module: "wait-hold-check" });

export async function sendWaitHoldCheck(
  waits: NonNullable<HoldResumeJobData["waits"]>,
  /** One send per landing (an answer's time, a proposal's decision). */
  singletonKey: string
): Promise<void> {
  try {
    await getBoss().send(
      HOLD_RESUME_QUEUE,
      { waits } satisfies HoldResumeJobData,
      holdResumeOnce(`hold-resume:wait:${singletonKey}`)
    );
  } catch (err) {
    logger.warn(
      { err, waits },
      "wait hold check not sent — the hourly sweep resumes what waited on it"
    );
  }
  // The Waits on the same answer or decision (Waits plan W2, the dual-run).
  await wakeWaits(
    waits.proposalId
      ? { refs: [`proposal:${waits.proposalId.toLowerCase()}`] }
      : { answerSessionId: waits.sessionId },
    { eventId: null },
    `wait:${singletonKey}`
  );
}
