/**
 * Proposal Approve Worker (a LARGE approval, applied in the background)
 *
 * The approve door runs every gate in the request, records a
 * `proposal_apply_runs` row and sends its id here. The handler applies the
 * proposal through the same approval door and writes progress to that row
 * (`services/proposals/approval-runs.ts` in @synap/api).
 *
 * Inversion of Control, like `import-corpus-worker.ts`: jobs must not import
 * @synap/api, so this module owns the QUEUE and a handler SLOT that the api
 * layer fills at boot (apps/api/src/index.ts).
 *
 * Queue policy: `retryLimit: 0` and a 4-hour expiry (`LONG_WALK_QUEUES` in
 * ./index.ts). A redelivery while the first delivery still runs would apply
 * the graph twice at once; a worker that dies leaves its run `running`, and
 * readers report it `stalled` once its heartbeat stops, with resume offered.
 *
 * The same queue carries a FAILED request that applies by itself (decisions
 * A5 and A6 of the errors design): a temporary failure retried after a delay
 * (`startAfter`), or a request that waited on a connection the person just
 * made (`services/proposals/auto-apply-failed.ts` in @synap/api). One worker,
 * so it never runs alongside a large apply of the same proposal.
 *
 * Queue: "proposal-approve"
 */

import type PgBoss from "pg-boss";
import { createLogger } from "@synap-core/core";

const logger = createLogger({ module: "proposal-approve-worker" });

export const PROPOSAL_APPROVE_QUEUE = "proposal-approve";

/**
 * Longest a delivery may run before pg-boss expires it: 4 hours. A 4,222-op
 * import took ~15 min at ~5 ops/s; this leaves room for ~70k operations.
 * pg-boss 10 caps expiry below 24 h.
 */
export const PROPOSAL_APPROVE_EXPIRE_SECONDS = 4 * 60 * 60;

/** A failed request the pod applies again without the person (A5, A6). */
export interface ProposalAutoApplyPayload {
  proposalId: string;
  /** The failure this run answers (`data.failure.errorId`). */
  errorId: string | null;
  /** A retry of a temporary failure, or a connection that landed. */
  trigger: "retry" | "connection";
}

export type ProposalApprovePayload =
  /** The `proposal_apply_runs` row this delivery applies. */
  { runId: string } | { autoApply: ProposalAutoApplyPayload };

export interface ProposalApproveOutcome {
  status: "succeeded" | "failed" | "skipped";
}

type Handler = (p: ProposalApprovePayload) => Promise<ProposalApproveOutcome>;

let handler: Handler | null = null;

export function registerProposalApproveHandler(fn: Handler): void {
  handler = fn;
}

export async function handleProposalApprove(
  job: PgBoss.Job<ProposalApprovePayload>
): Promise<ProposalApproveOutcome> {
  if (!handler) {
    throw new Error("proposal-approve handler not registered");
  }
  const startedAt = Date.now();
  const outcome = await handler(job.data);
  logger.info(
    {
      ...("runId" in job.data
        ? { runId: job.data.runId }
        : {
            proposalId: job.data.autoApply.proposalId,
            trigger: job.data.autoApply.trigger,
          }),
      status: outcome.status,
      durationMs: Date.now() - startedAt,
    },
    "Background approval finished"
  );
  return outcome;
}
