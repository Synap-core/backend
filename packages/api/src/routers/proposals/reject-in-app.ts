/**
 * `rejectInApp`: the person's NO with a tap inside a trusted pod app, the other
 * half of `approve-in-app.ts` (founder, 29 Dec 2026). An app's token never holds
 * `proposal.reject` (`appSignInReach` rule 3), so an app that could approve an
 * ordinary request had no way to refuse one. The rule is `inAppRefusalVerdict`
 * (`services/proposals/ordinary-approval.ts`); this door asks it and hands back
 * the row, which the router rejects through the SAME `applyRejection` every
 * rejection runs.
 *
 * `expectedRevision` is REQUIRED, and checked again by the write itself: the
 * person refuses what they saw. Anything the verdict refuses answers
 * `OPEN_THE_SHEET`, as the approve does.
 */

import { TRPCError } from "@trpc/server";
import { db, drizzleSql, eq } from "@synap/database";
import { AccessContext, scopedDb } from "../../access/index.js";
import { proposals } from "@synap/database/schema";
import {
  inAppRefusalVerdict,
  type OrdinaryCaller,
} from "../../services/proposals/ordinary-approval.js";
import { assertUserRateLimit } from "../../middleware/ai-rate-limit.js";
import { assertNotForeignLibraryProposal } from "../../utils/proposal-visibility.js";
import { assertReviewedRevision } from "../../utils/reviewed-revision.js";
import { openTheSheet } from "./approve-in-app.js";
import { refuseAgentProposalApprover } from "./review-authority.js";
import type { Context } from "../../context.js";

/** A tap, not a loop: 30 refusals per person in five minutes. */
const IN_APP_REFUSAL_LIMIT = {
  name: "reject-in-app",
  max: 30,
  windowMs: 5 * 60 * 1000,
} as const;

/** The row the person may refuse here, as they saw it, or a refusal. */
export async function readRefusableInApp(args: {
  ctx: Context;
  userId: string;
  proposalId: string;
  expectedRevision: number;
  roster: boolean;
}): Promise<{
  proposal: typeof proposals.$inferSelect;
  caller: OrdinaryCaller;
}> {
  refuseAgentProposalApprover(args.ctx);
  assertUserRateLimit(args.userId, IN_APP_REFUSAL_LIMIT);
  const proposal = await scopedDb(AccessContext.from(args.ctx)).findFirst<
    typeof proposals.$inferSelect
  >(proposals, { where: eq(proposals.id, args.proposalId) });
  if (!proposal) {
    throw new TRPCError({ code: "NOT_FOUND", message: "Proposal not found" });
  }
  assertNotForeignLibraryProposal(proposal, args.userId);
  const verdict = await inAppRefusalVerdict({
    proposal,
    userId: args.userId,
    ctx: args.ctx,
    roster: args.roster,
  });
  if (!verdict.ok) throw openTheSheet(verdict.why);
  // After the ladder, as on `reject`: a revision count is never told to one
  // who may not decide it.
  assertReviewedRevision(args.expectedRevision, proposal.revisionHistory);
  return { proposal, caller: verdict.caller };
}

/** The audit line names the app, as `approvedInApp` does for a yes. */
export async function stampRejectedInApp(
  proposalId: string,
  caller: OrdinaryCaller
): Promise<void> {
  await db
    .update(proposals)
    .set({
      data: drizzleSql`COALESCE(${proposals.data}, '{}'::jsonb) || jsonb_build_object('rejectedInApp', jsonb_build_object('clientId', ${caller.clientId}::text, 'name', ${caller.appName}::text))`,
    })
    .where(eq(proposals.id, proposalId));
}
