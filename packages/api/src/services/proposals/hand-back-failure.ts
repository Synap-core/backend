/**
 * A FAILED REQUEST GOES BACK TO THE AI THAT ASKED, NOT TO THE PERSON (founder,
 * 3 Dec 2026: "If there is an error, it should be automatic by resolving the
 * proposal… the user don't need to click again"; decisions A1, A2 and A4 of
 * the errors design, pod document 98ace188).
 *
 * Called once a request lands `approval_failed` (the approve door's two
 * writers, `apply-approval.ts`, which every inline and background approval
 * goes through). It decides who handles the failure, ONCE per failure, and
 * writes the answer beside it (`data.failure.handling`,
 * `@synap-core/types/proposals/failure-handling`):
 *
 *   - one of the five classes the AI can fix (missing field, validation, kind
 *     missing, conflict, provider refusal), filed in a session by an AI, and
 *     handed back fewer than the loop cap's times: HANDED BACK. The pod posts
 *     a note in that session's room telling its AI why and what to do
 *     (revise the request), and wakes it (`wakeSessionHolder`, the door that
 *     hands a session back to its agent, under the coordination wake cap). The
 *     request leaves the person's needs-you count;
 *   - a temporary failure (`transient`, decision A5): the POD's. It schedules
 *     a retry through the same approval door with the person's approval
 *     (`auto-apply-failed.ts`), at 1 minute, 10 minutes and 1 hour; after the
 *     third retry the next failure is the person's (`retries_done`, "Try
 *     again"). Never for a send whose outcome is unknown (its at-most-once
 *     claim, `external_dispatched_at`, is kept): that one is never resent;
 *   - a missing connection (`no_connection`, `auth`) naming its service
 *     (decision A6): the person's, said as `awaiting_connection`: it applies
 *     by itself once they connect that service;
 *   - otherwise, or when no AI can be reached (the session is not active, no
 *     agent works it, the wake failed): the PERSON's, as before, with why.
 *
 * THE PERSON'S APPROVAL is kept beside the failure (`data.autoApply`, who,
 * when, at which revision, with what input), the first time an approval
 * fails: what a retry or a connection replays, as that person.
 *
 * WHY NOT THE `session_message` DOOR. A coordination post is one AGENT's
 * message to another session: its stamp requires the sender agent's id, and
 * the inbox reads it only when that id is the row's recorded agent (the
 * anti-forgery floor of `session-inbox.ts`). The pod is no agent, so a
 * system sender there would be a forged one. `wakeSessionHolder` is the
 * pod's own door for exactly this ("any door that must hand a session back to
 * its agent calls it the same way"): a note written by the pod, the same 3
 * wakes per 10 minutes, and each agent reached the way it can be (an IS turn,
 * its binding, or its room for an agent on a computer, whose change feed also
 * carries the failure as `proposal_decided`). The one thing it lacked, a note
 * delivered past the wake cap, is its opt-in `deliverWhenHeld`.
 *
 * WHAT THE NOTE CARRIES. The pod's reason line, then the failure as fenced
 * data: the safe sentence the person also reads, the class, the missing
 * fields, the missing kind. NEVER `data.failure.detail`: the redacted raw
 * error is agent-only and reaches no tool result or room
 * (`failure-projection.ts`); the room is the person's too.
 *
 * ONCE. Keyed on the failure's `errorId` (every failure writes a new one): a
 * stamp already there for it means this ran, and the note's idempotency key
 * is `failure:<proposalId>:<errorId>`. The stamp is written only while the
 * row is still that failure (same status, same `errorId`), so a retry that
 * applied it or a newer failure is never overwritten.
 *
 * Best-effort, like the notifier beside it: it never throws into the approve
 * door. An error leaves the request with the person, which is what a failure
 * meant before this file.
 */

import { othersMayOpenSession } from "../../access/session-visibility.js";
import { createLogger } from "@synap-core/core";
import { dispatchOwed, oweEvent, type OwedEvent } from "@synap/events";
import {
  and,
  db,
  drizzleSql,
  eq,
  proposals,
  ProposalStatus,
  personalRequestOwner,
} from "@synap/database";
import {
  decideFailureHandling,
  failureHandlingStamp,
  failureRetryDelayMs,
  failureReturnsOf,
  readFailureHandling,
  FAILURE_RETURNS_PER_CLASS,
  type FailureHandling,
  type FailureHandlingOwner,
  type FailureHandlingWhy,
} from "@synap-core/types/proposals/failure-handling";
import { hasAppliedItems } from "@synap-core/types/proposals/item-pack";
import { buildObjectActionTitle } from "@synap-core/types/vocabulary";
import {
  wakeSessionHolder,
  type WakeSessionHolderResult,
} from "../focus-sessions/wake-session-holder.js";
import {
  freshRecordedApproval,
  readRecordedApproval,
  scheduleAutoApply,
} from "./auto-apply-failed.js";
import { extractProposalName } from "./fingerprint.js";
import { resolveProposalHumanOwner } from "./scan-stale-proposals.js";

const logger = createLogger({ module: "hand-back-failure" });

/**
 * The event the handling leaves on the spine, on the proposal and on the
 * session's timeline (`session_id`), by the pod (`source: system`, no agent):
 * what lets Activity say the pod did it, not the person.
 */
export const FAILURE_HANDLED_EVENT_TYPE = "proposal.failure_handled.completed";

export type HandBackResult =
  | {
      status: "skipped";
      why: "not_found" | "not_failed" | "no_failure" | "already";
    }
  | {
      status: "stamped";
      handling: FailureHandling;
      /** What the hand-back's wake did, when one was tried. */
      wake?: WakeSessionHolderResult["status"];
    }
  /** The row moved on before the stamp landed (a retry, a newer failure). */
  | { status: "superseded" }
  /** A read or write threw: nothing was stamped, the person keeps it. */
  | { status: "failed"; message: string };

type Rec = Record<string, unknown>;
const rec = (v: unknown): Rec | null =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Rec) : null;
const strList = (v: unknown): string[] =>
  Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];

/** The pod's line to the AI: what failed, what to do, how often it may. */
export function handBackReason(p: {
  proposalId: string;
  title: string;
  errorClass: string;
  returnsOfClass: number;
}): string {
  return [
    `Your request (proposal ${p.proposalId}: ${p.title}) was approved, but it could not be applied (${p.errorClass}). Nothing was applied, and the person was not asked to fix it: it is back with you.`,
    `Fix what failed with synap_revise_proposal (proposalId ${p.proposalId}): the revision reopens it for review. If it is no longer needed, withdraw it with synap_reject_proposal.`,
    `This is hand-back ${p.returnsOfClass} of ${FAILURE_RETURNS_PER_CLASS} for this problem; after that the person decides.`,
  ].join("\n\n");
}

/** The failure, as data for the AI (fenced by the door): never `detail`. */
export function handBackContext(p: {
  rejectionReason: string | null;
  failure: Rec;
}): string {
  const lines: string[] = [];
  if (p.rejectionReason?.trim()) lines.push(`Reason: ${p.rejectionReason}`);
  const missing = strList(p.failure.missingFields);
  if (missing.length) lines.push(`Missing: ${missing.join(", ")}`);
  const kind = rec(p.failure.kindMissing);
  if (kind && typeof kind.profileSlug === "string") {
    lines.push(`Missing kind: ${kind.profileSlug}`);
  }
  const existing = Array.isArray(p.failure.existing)
    ? p.failure.existing.flatMap((e) => {
        const r = rec(e);
        return r && typeof r.id === "string"
          ? [
              `${typeof r.title === "string" ? r.title : "(untitled)"} (${r.id})`,
            ]
          : [];
      })
    : [];
  if (existing.length) lines.push(`Already exists: ${existing.join("; ")}`);
  if (typeof p.failure.providerRef === "string") {
    lines.push(`Provider: ${p.failure.providerRef}`);
  }
  return lines.join("\n");
}

export async function handBackFailedApproval(
  proposalId: string,
  opts: {
    now?: Date;
    /** The approve input the person sent, kept for a run without them. */
    approvedWith?: unknown;
  } = {}
): Promise<HandBackResult> {
  try {
    return await handBack(
      proposalId,
      opts.now ?? new Date(),
      opts.approvedWith
    );
  } catch (err) {
    logger.error(
      { err, proposalId },
      "failed request NOT handed back: it stays with the person"
    );
    return {
      status: "failed",
      message: err instanceof Error ? err.message : String(err),
    };
  }
}

async function handBack(
  proposalId: string,
  now: Date,
  approvedWith: unknown
): Promise<HandBackResult> {
  const [row] = await db
    .select({
      id: proposals.id,
      status: proposals.status,
      proposalType: proposals.proposalType,
      targetType: proposals.targetType,
      data: proposals.data,
      sessionId: proposals.sessionId,
      agentUserId: proposals.agentUserId,
      workspaceId: proposals.workspaceId,
      subjectUserId: proposals.subjectUserId,
      proposedByUserId: proposals.proposedByUserId,
      createdBy: proposals.createdBy,
      reviewedBy: proposals.reviewedBy,
      reviewedAt: proposals.reviewedAt,
      externalDispatchedAt: proposals.externalDispatchedAt,
      rejectionReason: proposals.rejectionReason,
      revisionHistory: proposals.revisionHistory,
    })
    .from(proposals)
    .where(eq(proposals.id, proposalId))
    .limit(1);
  if (!row) return { status: "skipped", why: "not_found" };
  if (row.status !== ProposalStatus.APPROVAL_FAILED) {
    return { status: "skipped", why: "not_failed" };
  }
  const failure = rec(rec(row.data)?.failure);
  if (!failure) return { status: "skipped", why: "no_failure" };
  const errorId = typeof failure.errorId === "string" ? failure.errorId : null;
  const errorClass =
    typeof failure.errorClass === "string" ? failure.errorClass : null;
  const prior = readFailureHandling(row.data);
  if (prior && prior.errorId === errorId) {
    return { status: "skipped", why: "already" };
  }

  // The person's approval, kept the first time it fails (a retry's own
  // failure finds it, with the retries it counted).
  const kept = readRecordedApproval(row);
  const approval = kept ?? freshRecordedApproval(row, approvedWith, now);
  const providerRef =
    typeof failure.providerRef === "string" ? failure.providerRef : null;

  const priorReturns = failureReturnsOf(row.revisionHistory);
  let decision: { owner: FailureHandlingOwner; why: FailureHandlingWhy } =
    decideFailureHandling({
      errorClass,
      priorReturns,
      filedInSession: Boolean(row.sessionId && row.agentUserId),
      // Retried by the pod only with a person's approval to replay, and never
      // a send whose outcome is unknown (its claim is kept: never resent).
      ...(approval && !row.externalDispatchedAt
        ? { retriesDone: approval.retries }
        : {}),
      providerRef,
    });

  // Part of it applied: the AI has nothing to fix, and "nothing was applied"
  // would be false. The person finishes it, or takes back what it did.
  if (decision.owner === "ai" && hasAppliedItems(row.data)) {
    decision = { owner: "person", why: "not_fixable" };
  }

  // A temporary failure: the pod tries again on its own, later.
  // Handing back posts in the session's room: a personal request stays with
  // its person when somebody else may read there.
  const person = personalRequestOwner(row);
  if (
    decision.owner === "ai" &&
    person !== undefined &&
    row.sessionId &&
    (!person || (await othersMayOpenSession(row.sessionId, person)))
  ) {
    decision = { owner: "person", why: "not_fixable" };
  }

  let retry: { attempt: number; nextAt: Date } | undefined;
  if (decision.owner === "system" && approval) {
    const attempt = approval.retries + 1;
    const delayMs = failureRetryDelayMs(attempt);
    try {
      await scheduleAutoApply(
        { proposalId: row.id, errorId, trigger: "retry" },
        delayMs
      );
      retry = { attempt, nextAt: new Date(now.getTime() + delayMs) };
    } catch (err) {
      logger.warn(
        { err, proposalId: row.id },
        "retry not scheduled: the failure stays with the person"
      );
      decision = { owner: "person", why: "not_fixable" };
    }
  }

  let wake: WakeSessionHolderResult | undefined;
  if (decision.owner === "ai" && row.sessionId && errorClass) {
    const title = buildObjectActionTitle({
      action: row.proposalType,
      objectKind: row.targetType,
      objectName: extractProposalName(row.data) ?? null,
      mood: "imperative",
    });
    wake = await wakeSessionHolder({
      sessionId: row.sessionId,
      reason: handBackReason({
        proposalId: row.id,
        title,
        errorClass,
        returnsOfClass: (priorReturns[errorClass] ?? 0) + 1,
      }),
      context: handBackContext({
        rejectionReason: row.rejectionReason ?? null,
        failure,
      }),
      idempotencyKey: `failure:${row.id}:${errorId ?? "none"}`,
      deliverWhenHeld: true,
    }).catch((err: unknown): WakeSessionHolderResult => ({
      status: "failed",
      message: err instanceof Error ? err.message : String(err),
    }));
    // Never "sent back" when nobody was told: the note did not land, or no
    // AI works the session. A note posted whose wake failed is not enough
    // either: the AI may never read it.
    if (wake.status === "nobody" || wake.status === "failed") {
      decision = { owner: "person", why: "unreachable" };
    }
  }

  const handling = failureHandlingStamp({
    ...decision,
    at: now,
    errorId,
    errorClass,
    priorReturns,
    ...(retry ? { attempt: retry.attempt, nextAt: retry.nextAt } : {}),
    ...(decision.why === "awaiting_connection" && providerRef
      ? { provider: providerRef }
      : {}),
  });
  const stamped = drizzleSql`jsonb_set(${proposals.data}, '{failure,handling}', ${JSON.stringify(handling)}::jsonb, true)`;
  // The trail: what the pod did, on the spine and the session's timeline. It
  // is owed with the stamp: the two commit together. Nobody it is about (no
  // owner, no reviewer): the stamp alone.
  const owner =
    (await resolveProposalHumanOwner(row).catch(() => null)) ??
    row.reviewedBy ??
    null;
  const { written, owed } = await db.transaction(async (tx) => {
    const rows = await tx
      .update(proposals)
      .set({
        data:
          !kept && approval
            ? drizzleSql`jsonb_set(${stamped}, '{autoApply}', ${JSON.stringify(approval)}::jsonb, true)`
            : stamped,
      })
      .where(
        and(
          eq(proposals.id, row.id),
          eq(proposals.status, ProposalStatus.APPROVAL_FAILED),
          drizzleSql`(${proposals.data} -> 'failure' ->> 'errorId') IS NOT DISTINCT FROM ${errorId}`,
          // Nobody answered it meanwhile (an undo hands it to the person).
          drizzleSql`(${proposals.data} #>> '{failure,handling,at}') IS NOT DISTINCT FROM ${prior?.at ?? null}`
        )
      )
      .returning({ id: proposals.id });
    let fact: OwedEvent | null = null;
    if (rows.length > 0 && owner) {
      fact = await oweEvent(tx, {
        type: FAILURE_HANDLED_EVENT_TYPE,
        subjectType: "proposal",
        action: "failure_handled",
        subjectId: row.id,
        userId: owner,
        source: "system",
        workspaceId: row.workspaceId ?? null,
        sessionId: row.sessionId ?? null,
        at: now,
        data: {
          owner: handling.owner,
          why: handling.why,
          errorClass: handling.errorClass,
          errorId: handling.errorId,
          returns: handling.returns,
          ...(retry
            ? { attempt: retry.attempt, nextAt: retry.nextAt.toISOString() }
            : {}),
          ...(wake ? { wake: wake.status } : {}),
        },
        delivery: "log",
      });
    }
    return { written: rows, owed: fact };
  });
  if (written.length === 0) return { status: "superseded" };
  if (owed) await dispatchOwed(owed);
  return {
    status: "stamped",
    handling,
    ...(wake ? { wake: wake.status } : {}),
  };
}
