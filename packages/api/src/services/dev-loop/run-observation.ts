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
 * FACT CHECKS: a finished run or a deploy moves no work, but may MEET a
 * session's `session.facts` check, as a merge may: those checks are read again
 * (`recheckSessionFacts`). Only for a fact the pod recorded
 * (`isPodRecordedFact`), and outside the posting key's grant: the pod grades
 * its own record, and that key may do nothing but post.
 *
 * TRUST (connected sources, slice 2): a fact whose trust is `asserted` (a
 * shared secret and nothing else) does not sweep: it files a proposal for the
 * person (`propose-asserted-pr.ts`). Keyed and system facts act as above.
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
import {
  isPodRecordedFact,
  runWithGrant,
  type KeyGrant,
} from "@synap/database";
import type { DevLoopObservationJobData } from "@synap/jobs/workers/dev-loop-worker.js";
import {
  sweepClosedPullRequest,
  sweepMergedPullRequest,
  type MergeSweepOutcome,
} from "./merge-sweeper.js";
import { actsOnTrust } from "../observations/accept-unverified-fact.js";
import { proposeAssertedFact } from "./propose-asserted-pr.js";
import { postSweepNotices } from "./sweep-notice.js";
import { resolvePullRequestSessions } from "./pr-session-resolver.js";
import { recheckSessionFacts } from "./recheck-criteria.js";

export type DevLoopRunResult =
  | { status: "swept"; outcomes: MergeSweepOutcome[] }
  /** A run or a deploy: the sessions whose fact checks were read again. */
  | { status: "rechecked"; sessionIds: string[] }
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

/** The sessions a finished run or a deploy is about; null for any other fact. */
async function sessionsToRecheck(
  job: DevLoopObservationJobData
): Promise<string[] | null> {
  const data = job.data as Record<string, unknown>;
  if (job.eventType === DEV_LOOP_EVENT_TYPES.deployed) {
    // The pod's own derivation (`sessionsInDeploy`), never the producer's.
    return Array.isArray(data.sessionIds)
      ? data.sessionIds.filter((id): id is string => typeof id === "string")
      : [];
  }
  if (job.eventType !== DEV_LOOP_EVENT_TYPES.ciFinished) return null;
  const ids = new Set<string>();
  if (typeof data.sessionId === "string") ids.add(data.sessionId);
  if (typeof data.repo === "string" && typeof data.pr === "number") {
    for (const m of await resolvePullRequestSessions({
      userId: job.userId,
      pr: { repo: data.repo, number: data.pr },
    })) {
      ids.add(m.sessionId);
    }
  }
  return [...ids];
}

/** Every session is tried; a failure then THROWS, so pg-boss retries the job. */
async function recheckAll(
  job: DevLoopObservationJobData,
  sessionIds: readonly string[]
): Promise<void> {
  const failed: string[] = [];
  for (const sessionId of sessionIds) {
    try {
      await recheckSessionFacts({ sessionId, userId: job.userId });
    } catch (err) {
      failed.push(
        `${sessionId}: ${err instanceof Error ? err.message : String(err)}`
      );
    }
  }
  if (failed.length > 0) {
    throw new Error(
      `fact re-check after ${job.eventType} (event ${job.eventId}) failed for ${failed.join("; ")}`
    );
  }
}

export async function runDevLoopObservation(
  job: DevLoopObservationJobData
): Promise<DevLoopRunResult> {
  const entry = SWEEPS[job.eventType as keyof typeof SWEEPS];
  // A fact the pod does not act on (`asserted`: a shared secret and nothing
  // else): it files ONE proposal for the person when a reaction WOULD have
  // acted on it, and sweeps nothing (`propose-asserted-pr.ts`). Read from the
  // job's stamp (the pod's own reading of how the fact arrived), never from
  // the payload; a job with no stamp (sent before it existed) is `keyed`.
  const unverified = !actsOnTrust(job.trust);
  const podRecorded = isPodRecordedFact(job.data as Record<string, unknown>);
  if (podRecorded) {
    const sessionIds = await sessionsToRecheck(job);
    if (sessionIds) {
      await recheckAll(job, sessionIds);
      return { status: "rechecked", sessionIds };
    }
  }
  if (!entry && !unverified)
    return { status: "ignored", eventType: job.eventType };
  const parsed = entry ? pullRequestEventSchema.safeParse(job.data) : null;
  if (parsed && !parsed.success) {
    return {
      status: "invalid",
      error: parsed.error.issues.map((i) => i.message).join("; "),
    };
  }
  const event = parsed?.success ? parsed.data : null;
  const outcomes = unverified
    ? await proposeAssertedFact({
        kind: entry?.kind ?? null,
        userId: job.userId,
        producerAgentUserId: job.producerAgentUserId,
        event,
        fact: {
          type: job.eventType,
          data: job.data,
          eventId: job.eventId,
          factKey: job.factKey ?? null,
          subjectType: job.subjectType ?? null,
          workspaceId: job.workspaceId ?? null,
          occurredAt: job.occurredAt ?? null,
        },
      })
    : await runWithGrant(
        job.grant as unknown as KeyGrant | null | undefined,
        () =>
          entry!.sweep({
            userId: job.userId,
            producerAgentUserId: job.producerAgentUserId,
            event: event!,
          })
      );
  // Outside the grant: the pod reports what it did; the key writes nothing.
  if (entry && event) {
    await postSweepNotices({
      kind: entry.kind,
      event,
      eventId: job.eventId,
      outcomes,
      ...(unverified ? { unverified: true as const } : {}),
    });
  }
  const failed = outcomes.filter((o) => o.result === "failed");
  if (failed.length > 0) {
    throw new Error(
      `dev-loop sweep of ${job.eventType} (event ${job.eventId}) failed for ${failed
        .map((o) => `${o.sessionId}/${o.slotKey}: ${o.reason ?? "unknown"}`)
        .join("; ")}`
    );
  }
  if (podRecorded) {
    await recheckAll(job, [...new Set(outcomes.map((o) => o.sessionId))]);
  }
  return { status: "swept", outcomes };
}
