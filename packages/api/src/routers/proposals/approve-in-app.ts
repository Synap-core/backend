/**
 * `approveInApp` — the ONE door for an ORDINARY approval by the person's tap
 * inside a trusted pod app (founder, 29 Dec 2026). The rule lives in
 * `services/proposals/ordinary-approval.ts` (`ordinaryApprovalVerdict`); this
 * door only asks it, then runs the SAME `applyProposalApproval` every approval
 * runs, with the pass that stands in for `proposal.approve` on this one
 * proposal. Anything the verdict refuses answers `OPEN_THE_SHEET`: the app
 * opens the pod's confirm sheet instead, as it did before.
 *
 * What the caller must send: the proposal id and `expectedRevision`, the
 * revision count it showed (REQUIRED here, refused when stale: the person
 * taps on what they saw). No dispositions, resolutions or presence: nothing
 * that needs a choice or a proof is ordinary.
 */

import { TRPCError } from "@trpc/server";
import { randomUUID } from "node:crypto";
import { eq, EventRepository, sql } from "@synap/database";
import { AccessContext, scopedDb } from "../../access/index.js";
import { proposals } from "@synap/database/schema";
import {
  OPEN_THE_SHEET,
  ordinaryApprovalVerdict,
  type OrdinaryRefusal,
} from "../../services/proposals/ordinary-approval.js";
import { issueOrdinaryPass } from "../../services/proposals/ordinary-pass.js";
import { assertUserRateLimit } from "../../middleware/ai-rate-limit.js";
import { assertNotForeignLibraryProposal } from "../../utils/proposal-visibility.js";
import { assertReviewedRevision } from "../../utils/reviewed-revision.js";
import { applyProposalApproval } from "./apply-approval.js";
import { claimInPlaceApproval } from "./in-place-approval.js";
import { refuseAgentProposalApprover } from "./review-authority.js";
import type { Context } from "../../context.js";

/** A tap, not a loop: 30 approvals per person in five minutes. */
const IN_APP_APPROVAL_LIMIT = {
  name: "approve-in-app",
  max: 30,
  windowMs: 5 * 60 * 1000,
} as const;

/** The typed refusal: the app must open the pod's confirm sheet. */
export function openTheSheet(why: OrdinaryRefusal): TRPCError {
  return new TRPCError({
    code: "FORBIDDEN",
    message:
      "This one needs your confirmation on Synap. Open it there to approve it.",
    cause: { reasonCode: OPEN_THE_SHEET, why },
  });
}

export async function approveOrdinaryInApp(args: {
  ctx: Context;
  userId: string;
  proposalId: string;
  expectedRevision: number;
  comment?: string;
  roster: boolean;
}) {
  refuseAgentProposalApprover(args.ctx);
  assertUserRateLimit(args.userId, IN_APP_APPROVAL_LIMIT);

  const read = (id: string) =>
    scopedDb(AccessContext.from(args.ctx)).findFirst<
      typeof proposals.$inferSelect
    >(proposals, { where: eq(proposals.id, id) });
  const proposal = await read(args.proposalId);
  if (!proposal) {
    throw new TRPCError({ code: "NOT_FOUND", message: "Proposal not found" });
  }
  assertNotForeignLibraryProposal(proposal, args.userId);
  // The revision the person saw: stale is refused before anything is read
  // further or applied.
  assertReviewedRevision(args.expectedRevision, proposal.revisionHistory);

  const verdict = await ordinaryApprovalVerdict({
    proposal,
    userId: args.userId,
    ctx: args.ctx,
    roster: args.roster,
  });
  if (!verdict.ok) throw openTheSheet(verdict.why);

  const release = claimInPlaceApproval(proposal.id);
  try {
    // Read again once claimed: a second press that read it pending while the
    // first was applying finds it decided, and is refused.
    const fresh = await read(proposal.id);
    if (!fresh || fresh.status !== proposal.status) {
      throw openTheSheet("not_pending");
    }
    assertReviewedRevision(args.expectedRevision, fresh.revisionHistory);

    const result = await applyProposalApproval({
      proposal,
      userId: args.userId,
      input: {
        proposalId: proposal.id,
        ...(args.comment !== undefined ? { comment: args.comment } : {}),
      },
      ctx: args.ctx,
      presence: null,
      door: "trpc.proposals.approveInApp",
      ordinary: issueOrdinaryPass({
        proposalId: proposal.id,
        clientId: verdict.caller.clientId,
        appName: verdict.caller.appName,
      }),
    });
    // The audit line names the app (the proposal also carries `approvedInApp`).
    await new EventRepository(sql).append({
      id: randomUUID(),
      version: "v1",
      type: "proposal.approved_in_app",
      subjectType: "proposal",
      subjectId: proposal.id,
      userId: args.userId,
      source: "api",
      timestamp: new Date(),
      data: {
        proposalId: proposal.id,
        app: verdict.caller.appName,
        clientId: verdict.caller.clientId,
        revision: args.expectedRevision,
        applied: result.success === true,
      },
    });
    return result;
  } finally {
    release();
  }
}
