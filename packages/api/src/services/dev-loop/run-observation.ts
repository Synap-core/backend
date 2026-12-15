/**
 * The api-side runner of the dev-loop job (`@synap/jobs` `dev-loop-worker.ts`,
 * slot filled at boot by apps/api): one recorded fact the pod acts on → the
 * consumer that moves the work it is about.
 *
 * Today: `dev.pr_merged` → the PR outcome is completed, `dev.pr_closed` → it
 * is withdrawn (`merge-sweeper.ts`). Every other dev-loop type fires
 * automations only (the trigger hop), so a person or an agent decides in
 * stored config what a CI run or a deploy should move — configuration over
 * code.
 *
 * GRANT (founder F1): the sweep runs inside the grant of the key that posted
 * the fact, carried in the job (`DevLoopObservationJobData.grant`, as a
 * deferred write carries its grant). The request that recorded the fact is
 * gone by the time the job runs, so without it `checkPermissionOrPropose`
 * would see "no grant" (a legacy key) and a key allowed only `event.create`
 * could complete any outcome it names a PR of.
 *
 * THE POD'S OWN ACT (plan d679e92c C11(a)): inside the sweep, the slot that IS
 * the merged PR, on the session the PR body's `Pod session:` line names, is
 * closed by the pod through the done door (`satisfyPullRequestByMerge`), which
 * reads no grant: the fact is checked against the slot's own `ref`. The key
 * keeps `event.create` only, and still cannot complete anything else: every
 * other session or slot goes through the governed door and its grant.
 *
 * A `failed` outcome (a transient error) THROWS once every session was tried,
 * so pg-boss retries the job: the sweep is idempotent (a settled slot is
 * skipped), and no producer replays a fact it already delivered.
 *
 * FIXES-FINDING (founder decision a74280cf): a `dev.pr_merged` whose body
 * names findings on a `Fixes-finding:` line moves them to fixed
 * (`finding-loop/fixes-finding.ts`), also the pod's own act, outside the
 * grant, after the session sweep; what it did is said in the room of the
 * session the PR names. A `failed` one throws like a failed sweep (retried;
 * what settled is skipped).
 *
 * VISIBLE: every verdict that says something (delivered, withdrawn, waiting
 * on review, DENIED by the grant) is posted to the session's room as the pod,
 * outside the grant, before a failure throws (`sweep-notice.ts`). A key that
 * holds only `event.create` is denied by design (F1); the room line names the
 * grant it lacks (`session.update`) and the by-hand fallback.
 */

import {
  DEV_LOOP_EVENT_TYPES,
  pullRequestEventSchema,
} from "@synap-core/types";
import { runWithGrant, type KeyGrant } from "@synap/database";
import type { DevLoopObservationJobData } from "@synap/jobs/workers/dev-loop-worker.js";
import {
  sweepClosedPullRequest,
  sweepMergedPullRequest,
  type MergeSweepOutcome,
} from "./merge-sweeper.js";
import { postFixesFindingNotice, postSweepNotices } from "./sweep-notice.js";
import {
  applyFixesFinding,
  type FixesFindingOutcome,
} from "../finding-loop/fixes-finding.js";

export type DevLoopRunResult =
  | {
      status: "swept";
      outcomes: MergeSweepOutcome[];
      /** What the PR's `Fixes-finding:` lines did (merged facts only). */
      findings?: FixesFindingOutcome[];
    }
  | { status: "ignored"; eventType: string }
  /** The payload no longer parses (the door validated it; a replay may not). */
  | { status: "invalid"; error: string };

const SWEEPS = {
  [DEV_LOOP_EVENT_TYPES.prMerged]: {
    sweep: sweepMergedPullRequest,
    kind: "merged",
  },
  [DEV_LOOP_EVENT_TYPES.prClosed]: {
    sweep: sweepClosedPullRequest,
    kind: "closed",
  },
} as const;

export async function runDevLoopObservation(
  job: DevLoopObservationJobData
): Promise<DevLoopRunResult> {
  const entry = SWEEPS[job.eventType as keyof typeof SWEEPS];
  if (!entry) return { status: "ignored", eventType: job.eventType };
  const parsed = pullRequestEventSchema.safeParse(job.data);
  if (!parsed.success) {
    return {
      status: "invalid",
      error: parsed.error.issues.map((i) => i.message).join("; "),
    };
  }
  const outcomes = await runWithGrant(
    job.grant as unknown as KeyGrant | null | undefined,
    () =>
      entry.sweep({
        userId: job.userId,
        producerAgentUserId: job.producerAgentUserId,
        event: parsed.data,
      })
  );
  // Outside the grant: the pod reports what it did; the key writes nothing.
  await postSweepNotices({
    kind: entry.kind,
    event: parsed.data,
    eventId: job.eventId,
    outcomes,
  });
  // Outside the grant too: the merged body is the proof (fixes-finding.ts).
  const findings =
    entry.kind === "merged"
      ? await applyFixesFinding({ userId: job.userId, event: parsed.data })
      : [];
  if (findings.length > 0) {
    await postFixesFindingNotice({
      event: parsed.data,
      eventId: job.eventId,
      outcomes: findings,
    });
  }
  const failed = outcomes.filter((o) => o.result === "failed");
  const failedFindings = findings.filter((f) => f.result === "failed");
  if (failed.length > 0 || failedFindings.length > 0) {
    throw new Error(
      `dev-loop sweep of ${job.eventType} (event ${job.eventId}) failed for ${[
        ...failed.map(
          (o) => `${o.sessionId}/${o.slotKey}: ${o.reason ?? "unknown"}`
        ),
        ...failedFindings.map(
          (f) => `finding ${f.findingId ?? f.named}: ${f.reason ?? "unknown"}`
        ),
      ].join("; ")}`
    );
  }
  return {
    status: "swept",
    outcomes,
    ...(findings.length > 0 ? { findings } : {}),
  };
}
