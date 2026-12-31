/**
 * A FAILED REQUEST APPLIES BY ITSELF WHEN ONLY TIME OR A CONNECTION WAS
 * MISSING (founder, 3 Dec 2026: "If there is an error, it should be automatic
 * by resolving the proposal… the user don't need to click again"; decisions
 * A5 and A6 of the errors design, pod document 98ace188).
 *
 * Two triggers, ONE apply:
 *
 *   - A5, a temporary failure (`transient`: a provider timeout, a rate
 *     limit, a 5xx). The hand-back (`hand-back-failure.ts`) stamps it
 *     `system` / `retrying` and schedules a retry here, at 1 minute, 10
 *     minutes and 1 hour after each failure ({@link FAILURE_RETRY_DELAYS_MS}).
 *     After the third retry the next failure is stamped `person` /
 *     `retries_done`, with one action: Try again. Never for a send whose
 *     outcome is unknown (its at-most-once claim is kept): that one is never
 *     resent, the hand-back does not schedule it.
 *   - A6, a missing connection (`no_connection`, `auth`), for the whole
 *     request or for a member of a capture that waits on it (#1560's
 *     `failedOps`). When the person who approved it connects that service
 *     (`syncNangoConnectionsToRegistry` mirrors a NEW connection row, the
 *     same moment connect-and-answer answers an owed ask), every request of
 *     theirs waiting on it applies, with no second approval.
 *
 * THE APPLY is the approval after its gates (`completeProposalApproval`), the
 * door the background approval job already runs (`approval-runs.ts`): every
 * gate ran when the person approved. It runs AS the person who approved
 * (`reviewedBy`), with the approve input they sent (their dispositions, their
 * same-name choices), so the approval's idempotency key is theirs and a
 * capture that applied part of itself LINKS what already landed and files
 * only the rest (#1560). It never double-applies: each run first claims the
 * failure it answers (a compare-and-set on `data.autoApply.claimed` while the
 * row is still THAT failure, same `errorId`), so a second delivery, a second
 * connection event or a person's click in between finds the row moved on and
 * does nothing.
 *
 * THE RECORDED APPROVAL lives beside the failure, on `data.autoApply`
 * ({@link RecordedApproval}): who approved, when, at which revision, with
 * what input, and how many retries ran. Outside `data.failure` on purpose:
 * every failure rewrites `data.failure`, and the retry count must survive
 * it. A revision drops it (`withoutFailureRecord`, the revise door): a new
 * version needs a new approval. It HOLDS while the request is still a failed
 * approval by the same person, at the same revision, and younger than
 * {@link AUTO_APPLY_APPROVAL_DAYS} days (or its class's lifetime when that is
 * shorter: an outbound call's moment passes in 24 h). An approval that no
 * longer holds (expired, or revoked: the person dismissed or rejected the
 * request, or a revision reopened it) never applies by itself.
 *
 * Every run leaves one event on the proposal (`proposal.auto_apply.attempted`,
 * by the pod, with its trigger, its retry number and how it ended); a run
 * that failed again is handled by the same hand-back as any failure, and a
 * failure that comes back to the person rings them
 * (`notifyUnseenApprovalFailure`), since nobody watched it fail.
 *
 * The job rides the `proposal-approve` queue (`proposal-approve-worker.ts`,
 * a payload `{ autoApply }` beside the background run's `{ runId }`):
 * `retryLimit: 0`, one worker, a delay through pg-boss's `startAfter`. Local
 * mode (desktop, no pg-boss) runs it in this process after the same delay.
 */

import {
  and,
  db,
  desc,
  drizzleSql,
  eq,
  or,
  proposals,
  ProposalStatus,
} from "@synap/database";
import { config, createLogger } from "@synap-core/core";
import { getBoss, recordLogOnly } from "@synap/events";
import {
  CONNECTION_FIXED_FAILURE_CLASSES,
  FAILURE_RETRY_ATTEMPTS,
  failureHandlingStamp,
  readFailureHandling,
} from "@synap-core/types/proposals/failure-handling";
import {
  PROPOSAL_APPROVE_EXPIRE_SECONDS,
  PROPOSAL_APPROVE_QUEUE,
  type ProposalApproveOutcome,
  type ProposalAutoApplyPayload,
} from "@synap/jobs/workers/proposal-approve-worker.js";
import { runForPerson } from "../../access/person-grant.js";
import type { Context } from "../../context.js";
import { sameService } from "../focus-sessions/provide-connect.js";
import {
  capabilityRunVerbId,
  proposalLifetimeHours,
} from "./proposal-class.js";
import { resolveProposalHumanOwner } from "./scan-stale-proposals.js";

const logger = createLogger({ module: "auto-apply-failed" });

/** Where the recorded approval lives: `data[AUTO_APPLY_KEY]`. */
export const AUTO_APPLY_KEY = "autoApply" as const;

/** The event every run leaves on the proposal. */
export const AUTO_APPLY_EVENT_TYPE = "proposal.auto_apply.attempted";

/**
 * How long a person's approval carries to a request that applies by itself,
 * from the moment they approved it. An outbound call's class lifetime (24 h)
 * caps it lower. Default chosen in this slice (overridable).
 */
export const AUTO_APPLY_APPROVAL_DAYS = 7;

/** Most requests one new connection applies at once. */
const CONNECTION_APPLY_LIMIT = 50;

/**
 * The approve input a run replays: the person's own choices, nothing else
 * (no presence proof, no revision pin, no allow-without-review tick).
 */
const REPLAYED_INPUT_KEYS = [
  "comment",
  "dispositions",
  "propertyDecisions",
  "propertyDecisionsByRef",
  "facets",
  "facetsByRef",
  "identityResolution",
  "identityResolutionByRef",
  "identityResolutionForTwins",
] as const;

/** The person's approval, as the pod keeps it for a run without them. */
export interface RecordedApproval {
  /** `revisionHistory.length` the approval was for. */
  revision: number;
  approvedBy: string;
  /** ISO: when they approved (the first failure of this approval). */
  approvedAt: string;
  /** Their approve input ({@link REPLAYED_INPUT_KEYS} only). */
  input: Record<string, unknown>;
  /** Runs the pod made without them (retries and connection applies). */
  runs: number;
  /** Retries of a temporary failure among them (decision A5). */
  retries: number;
  /**
   * The failure the last run claimed (`data.failure.errorId`, `"none"` for a
   * failure with no id): one run per failure, ever.
   */
  claimed: string | null;
}

type Rec = Record<string, unknown>;
const rec = (v: unknown): Rec | null =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Rec) : null;
const count = (v: unknown): number =>
  typeof v === "number" && Number.isFinite(v) && v >= 0 ? Math.floor(v) : 0;
const revisionOf = (history: unknown): number =>
  Array.isArray(history) ? history.length : 0;

/** The approve input to keep: the replayed keys, JSON-safe. */
export function replayableApprovalInput(input: unknown): Rec {
  const r = rec(input);
  if (!r) return {};
  const out: Rec = {};
  for (const key of REPLAYED_INPUT_KEYS) {
    if (r[key] !== undefined) out[key] = r[key];
  }
  return JSON.parse(JSON.stringify(out)) as Rec;
}

interface ApprovalRowFacts {
  data: unknown;
  revisionHistory: unknown;
  reviewedBy: string | null;
}

/**
 * The recorded approval of THIS approval: null when none was kept, or when
 * it was kept for another approver or another revision (a different
 * approval, whose input and retries do not carry).
 */
export function readRecordedApproval(
  row: ApprovalRowFacts
): RecordedApproval | null {
  const raw = rec(rec(row.data)?.[AUTO_APPLY_KEY]);
  if (!raw) return null;
  if (
    typeof raw.approvedBy !== "string" ||
    raw.approvedBy !== row.reviewedBy ||
    typeof raw.approvedAt !== "string" ||
    Number.isNaN(Date.parse(raw.approvedAt)) ||
    raw.revision !== revisionOf(row.revisionHistory)
  ) {
    return null;
  }
  return {
    revision: raw.revision,
    approvedBy: raw.approvedBy,
    approvedAt: raw.approvedAt,
    input: rec(raw.input) ?? {},
    runs: count(raw.runs),
    retries: count(raw.retries),
    claimed: typeof raw.claimed === "string" ? raw.claimed : null,
  };
}

/** A fresh record of the approval that just failed. */
export function freshRecordedApproval(
  row: ApprovalRowFacts & { reviewedAt: Date | null },
  approvedWith: unknown,
  now: Date
): RecordedApproval | null {
  if (!row.reviewedBy) return null;
  return {
    revision: revisionOf(row.revisionHistory),
    approvedBy: row.reviewedBy,
    approvedAt: (row.reviewedAt ?? now).toISOString(),
    input: replayableApprovalInput(approvedWith),
    runs: 0,
    retries: 0,
    claimed: null,
  };
}

/**
 * Does the person's approval still carry to a run without them? The row is
 * still a failed approval (not rejected, dismissed, revised or expired), by
 * the same person, and the approval is younger than its window.
 */
export function approvalStillHolds(
  row: ApprovalRowFacts & {
    status: string;
    proposalType: string;
    targetType: string;
  },
  approval: RecordedApproval | null,
  now: Date = new Date()
): boolean {
  if (!approval) return false;
  if (row.status !== ProposalStatus.APPROVAL_FAILED) return false;
  if (approval.approvedBy !== row.reviewedBy) return false;
  const lifetimeHours = proposalLifetimeHours(
    row.proposalType,
    row.targetType,
    capabilityRunVerbId(row.data)
  );
  const windowMs = Math.min(
    AUTO_APPLY_APPROVAL_DAYS * 24 * 3_600_000,
    lifetimeHours !== null ? lifetimeHours * 3_600_000 : Infinity
  );
  return now.getTime() - Date.parse(approval.approvedAt) <= windowMs;
}

/**
 * Send one run to the queue, after `delayMs`. Throws when it could not be
 * queued: the caller then leaves the request with the person.
 */
export async function scheduleAutoApply(
  payload: ProposalAutoApplyPayload,
  delayMs: number
): Promise<void> {
  if (config.server.localMode) {
    const timer = setTimeout(() => {
      void runAutoApplyJob(payload).catch((err) =>
        logger.error({ err, payload }, "auto-apply (local) crashed")
      );
    }, delayMs);
    timer.unref?.();
    return;
  }
  const jobId = await getBoss().send(
    PROPOSAL_APPROVE_QUEUE,
    { autoApply: payload },
    {
      retryLimit: 0,
      expireInSeconds: PROPOSAL_APPROVE_EXPIRE_SECONDS,
      ...(delayMs > 0 ? { startAfter: Math.ceil(delayMs / 1000) } : {}),
    }
  );
  if (!jobId) throw new Error("pg-boss returned no job id");
}

/** A failed member of a capture, as `data.materialized.failedOps` records it. */
function failedMembersOf(data: unknown): Rec[] {
  const failed = rec(rec(data)?.materialized)?.failedOps;
  return Array.isArray(failed)
    ? failed.flatMap((f) => (rec(f) ? [rec(f)!] : []))
    : [];
}

const isConnectionClass = (v: unknown) =>
  typeof v === "string" &&
  (CONNECTION_FIXED_FAILURE_CLASSES as readonly string[]).includes(v);

/**
 * Does this failed request wait on a connection to `provider`: the request
 * itself (`data.failure`), or one member of a capture that applied part of
 * itself?
 */
export function waitsOnConnection(data: unknown, provider: string): boolean {
  const failure = rec(rec(data)?.failure);
  if (
    failure &&
    isConnectionClass(failure.errorClass) &&
    sameService(
      typeof failure.providerRef === "string" ? failure.providerRef : null,
      provider
    )
  ) {
    return true;
  }
  return failedMembersOf(data).some(
    (m) =>
      isConnectionClass(m.errorClass) &&
      sameService(
        typeof m.providerRef === "string" ? m.providerRef : null,
        provider
      )
  );
}

/**
 * A NEW connection landed for `userId` and `provider`: every failed request
 * that person approved and that waits on it applies by itself (one queued run
 * each). Never throws: the connection stands whatever this does.
 */
export async function applyRequestsWaitingOnConnection(args: {
  userId: string;
  provider: string;
  now?: Date;
}): Promise<{ queued: string[] }> {
  const queued: string[] = [];
  try {
    const classes = drizzleSql.join(
      CONNECTION_FIXED_FAILURE_CLASSES.map((c) => drizzleSql`${c}`),
      drizzleSql`, `
    );
    const memberWaits = CONNECTION_FIXED_FAILURE_CLASSES.map(
      (c) =>
        drizzleSql`${proposals.data} -> 'materialized' -> 'failedOps' @> ${JSON.stringify([{ errorClass: c }])}::jsonb`
    );
    const rows = await db
      .select({
        id: proposals.id,
        status: proposals.status,
        proposalType: proposals.proposalType,
        targetType: proposals.targetType,
        // Only the keys read here (the failure's class, service and id, the
        // failed members' classes and services, the kept approval, a run's
        // verb), never the whole payload (`read-patterns`, backend#1345).
        data: drizzleSql<Record<string, unknown>>`jsonb_build_object(
          'failure', jsonb_build_object(
            'errorClass', ${proposals.data} -> 'failure' -> 'errorClass',
            'providerRef', ${proposals.data} -> 'failure' -> 'providerRef',
            'errorId', ${proposals.data} -> 'failure' -> 'errorId'
          ),
          'materialized', jsonb_build_object(
            'failedOps', ${proposals.data} -> 'materialized' -> 'failedOps'
          ),
          'autoApply', ${proposals.data} -> 'autoApply',
          'verbId', ${proposals.data} -> 'verbId'
        )`,
        revisionHistory: proposals.revisionHistory,
        reviewedBy: proposals.reviewedBy,
      })
      .from(proposals)
      .where(
        and(
          eq(proposals.status, ProposalStatus.APPROVAL_FAILED),
          eq(proposals.reviewedBy, args.userId),
          or(
            drizzleSql`${proposals.data} -> 'failure' ->> 'errorClass' IN (${classes})`,
            ...memberWaits
          )
        )
      )
      .orderBy(desc(proposals.reviewedAt))
      .limit(CONNECTION_APPLY_LIMIT);
    const now = args.now ?? new Date();
    for (const row of rows) {
      if (!waitsOnConnection(row.data, args.provider)) continue;
      if (!approvalStillHolds(row, readRecordedApproval(row), now)) continue;
      const errorId = rec(rec(row.data)?.failure)?.errorId;
      try {
        await scheduleAutoApply(
          {
            proposalId: row.id,
            errorId: typeof errorId === "string" ? errorId : null,
            trigger: "connection",
          },
          0
        );
        queued.push(row.id);
      } catch (err) {
        logger.warn(
          { err, proposalId: row.id },
          "a request waiting on this connection could not be queued: it stays with the person"
        );
      }
    }
    if (queued.length > 0) {
      logger.info(
        { userId: args.userId, provider: args.provider, queued: queued.length },
        "connection landed: requests waiting on it apply by themselves"
      );
    }
  } catch (err) {
    logger.warn(
      { err, userId: args.userId, provider: args.provider },
      "requests waiting on a connection were not read: they stay with the person"
    );
  }
  return { queued };
}

/** Record one run on the proposal, by the pod. Best-effort. */
async function recordRun(
  row: {
    id: string;
    workspaceId: string | null;
    sessionId: string | null;
    proposedByUserId: string | null;
    agentUserId: string | null;
    createdBy: string | null;
  },
  approverId: string,
  data: Rec
): Promise<void> {
  const owner =
    (await resolveProposalHumanOwner(row).catch(() => null)) ?? approverId;
  await recordLogOnly(db, {
    type: AUTO_APPLY_EVENT_TYPE,
    subjectId: row.id,
    subjectType: "proposal",
    userId: owner,
    source: "system",
    workspaceId: row.workspaceId,
    sessionId: row.sessionId,
    data,
  }).catch((err: unknown) =>
    logger.error(
      { err, type: AUTO_APPLY_EVENT_TYPE, proposalId: row.id },
      "auto-apply: event not recorded"
    )
  );
}

/**
 * A retry that can no longer run (its approval stopped holding while it
 * waited): the request goes back to the person, who may try it again.
 */
async function handRetryToPerson(
  proposalId: string,
  errorId: string | null,
  errorClass: string | null,
  retries: number
): Promise<void> {
  const handling = failureHandlingStamp({
    owner: "person",
    // "Tried N times on its own" only when it did try.
    why: retries > 0 ? "retries_done" : "not_fixable",
    at: new Date(),
    errorId,
    errorClass,
    priorReturns: {},
  });
  const stamp = retries > 0 ? { ...handling, maxAttempts: retries } : handling;
  await db
    .update(proposals)
    .set({
      data: drizzleSql`jsonb_set(${proposals.data}, '{failure,handling}', ${JSON.stringify(stamp)}::jsonb, true)`,
    })
    .where(
      and(
        eq(proposals.id, proposalId),
        eq(proposals.status, ProposalStatus.APPROVAL_FAILED),
        drizzleSql`(${proposals.data} -> 'failure' ->> 'errorId') IS NOT DISTINCT FROM ${errorId}`
      )
    );
}

/**
 * The job: re-read the request, check it is still the failure this run
 * answers and that the person's approval still holds, claim it, and apply it
 * through the approval door as that person.
 */
export async function runAutoApplyJob(
  payload: ProposalAutoApplyPayload
): Promise<ProposalApproveOutcome> {
  const { proposalId, errorId, trigger } = payload;
  const row = await db.query.proposals.findFirst({
    where: eq(proposals.id, proposalId),
  });
  if (!row || row.status !== ProposalStatus.APPROVAL_FAILED) {
    return { status: "skipped" };
  }
  const failure = rec(rec(row.data)?.failure);
  const currentErrorId =
    typeof failure?.errorId === "string" ? failure.errorId : null;
  // A newer failure, or a person's click in between: this run answers a
  // failure that is no longer there.
  if (currentErrorId !== errorId) return { status: "skipped" };
  if (trigger === "retry") {
    const handling = readFailureHandling(row.data);
    if (handling?.owner !== "system" || handling.why !== "retrying") {
      return { status: "skipped" };
    }
  }
  const approval = readRecordedApproval(row);
  if (!approval || !approvalStillHolds(row, approval)) {
    if (trigger === "retry") {
      await handRetryToPerson(
        row.id,
        currentErrorId,
        typeof failure?.errorClass === "string" ? failure.errorClass : null,
        approval?.retries ?? 0
      );
    }
    return { status: "skipped" };
  }
  if (trigger === "connection" && !rec(row.data)?.failure) {
    return { status: "skipped" };
  }

  // THE CLAIM: one run per failure, ever. A second delivery, a second
  // trigger, or a run that reads the row after this claim (while this run
  // still applies) finds the failure already claimed and does nothing.
  const claimKey = errorId ?? "none";
  if (approval.claimed === claimKey) return { status: "skipped" };
  const next: RecordedApproval = {
    ...approval,
    runs: approval.runs + 1,
    retries: approval.retries + (trigger === "retry" ? 1 : 0),
    claimed: claimKey,
  };
  const [claimed] = await db
    .update(proposals)
    .set({
      data: drizzleSql`jsonb_set(${proposals.data}, '{autoApply}', ${JSON.stringify(next)}::jsonb, true)`,
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(proposals.id, row.id),
        eq(proposals.status, ProposalStatus.APPROVAL_FAILED),
        drizzleSql`(${proposals.data} -> 'failure' ->> 'errorId') IS NOT DISTINCT FROM ${errorId}`,
        drizzleSql`(${proposals.data} -> 'autoApply' ->> 'claimed') IS DISTINCT FROM ${claimKey}`
      )
    )
    .returning();
  if (!claimed) return { status: "skipped" };

  const { completeProposalApproval } =
    await import("../../routers/proposals/apply-approval.js");
  // The person's context, rebuilt as the background approval job does: every
  // gate ran when they approved; no agent can reach this point. Under their
  // team roles, as that job does.
  const ctx = {
    db,
    authenticated: true,
    userId: approval.approvedBy,
    workspaceId: claimed.workspaceId ?? null,
  } as unknown as Context;
  let outcome: "applied" | "partial" | "failed" = "failed";
  let errorClass: string | null = null;
  let decidedApart = false;
  try {
    const result = await runForPerson(approval.approvedBy, null, () =>
      completeProposalApproval(
        {
          proposal: claimed,
          userId: approval.approvedBy,
          input: {
            ...(approval.input as Parameters<
              typeof completeProposalApproval
            >[0]["input"]),
            proposalId: claimed.id,
          },
          ctx,
        },
        null
      )
    );
    outcome = result.success
      ? "applied"
      : result.partial
        ? "partial"
        : "failed";
  } catch (err) {
    // The approval door already recorded the failure and handed it to whoever
    // fixes it (another retry, the AI, or the person).
    const { classifyThrownFailure, keepsRowAsRecorded } =
      await import("../../routers/proposals/failure-classification.js");
    const meta = classifyThrownFailure(err);
    decidedApart = keepsRowAsRecorded(err);
    errorClass = meta.errorClass ?? null;
    logger.warn(
      { proposalId: row.id, trigger, errorClass },
      "auto-apply: the request failed again"
    );
  }
  await recordRun(row, approval.approvedBy, {
    trigger,
    outcome,
    run: next.runs,
    ...(trigger === "retry"
      ? { retry: next.retries, of: FAILURE_RETRY_ATTEMPTS }
      : {}),
    answered: errorId,
    ...(errorClass ? { errorClass } : {}),
  });
  // Undone or decided while this run waited: they were there, nobody is rung.
  if (decidedApart) return { status: "skipped" };
  if (outcome !== "applied") {
    // Nobody watched it fail: ring the person when it is theirs now (it does
    // nothing while the pod or the AI still holds it).
    const { notifyUnseenApprovalFailure } =
      await import("./unseen-approval-failure.js");
    await notifyUnseenApprovalFailure(row.id).catch(() => false);
    return { status: "failed" };
  }
  return { status: "succeeded" };
}
