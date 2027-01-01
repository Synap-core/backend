import { TRPCError } from "@trpc/server";
import {
  db,
  proposals,
  eq,
  drizzleSql,
  transitionProposal,
} from "@synap/database";
import { ProposalStatus } from "@synap/database/schema";
import {
  executeApprovedAsksFirstSend,
  readApprovedSendFacts,
  readAsksFirstSendPayload,
} from "@synap/jobs/utils/asks-first-send.js";
import { assertWorkspaceWrite } from "../../../utils/workspace-write-access.js";
import {
  attachFailureMeta,
  registerProposalExecutor,
} from "../execution-registry.js";
import {
  dispatchExternalOnce,
  reportApproved,
  storedProposalFields,
} from "./shared.js";

/**
 * Approve-executor for `automation.send` (proposalType-only key): a send an
 * automation that ASKS FIRST planned instead of making (a `webhook` POST, a
 * `fetch` that writes, a `channel_message` post; filed by @synap/jobs
 * `proposeAsksFirstSend`). Approving sends exactly the stored plan, once
 * (@synap/jobs `executeApprovedAsksFirstSend`):
 *
 *   - ONLY THE OWNER'S YES. The automation's owner (read from the automation,
 *     and equal to the row's `subjectUserId` set at filing) is the one who
 *     approves: the send resolves the owner's secrets and speaks in the
 *     owner's name. Anyone else, an admin included, is refused.
 *   - A POST INTO A SPACE takes a writing seat there, today: the room is the
 *     space's (the record's, the automation's own). Their own thread and feed
 *     are theirs, and a request goes outside: neither writes in a space.
 *   - IT LAPSES. A plan past its `expiresAt` (24 h, set at filing) is refused
 *     even before the sweep marks it expired: it would send stale run data.
 *   - AT MOST ONCE (`dispatchExternalOnce`): the claim is taken before the
 *     send. A definite "nothing left" (the address refused again, a secret
 *     refused, the far side answering an error, a channel out of reach)
 *     releases it with the reason, so approving again retries; a send that
 *     may have reached the far side keeps it, and is never sent twice.
 *     A channel post is also keyed on the proposal (its message id).
 *   - A FAILURE IS RECORDED: every throw lands the row in APPROVAL_FAILED with
 *     its sentence (the registry's approval catch), never a silent drop.
 */
export function registerAutomationSendExecutors(): void {
  registerProposalExecutor({
    key: "automation.send",
    async execute({ proposal, userId, input, deps }) {
      const plan = readAsksFirstSendPayload(storedProposalFields(proposal));
      if (!plan) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message:
            "Couldn't apply — this planned send is incomplete, so nothing was sent. Run the automation again.",
        });
      }
      const row = await readApprovedSendFacts(
        input.proposalId,
        plan.automationId
      );
      if (row.status === ProposalStatus.APPROVED) {
        return { success: true, alreadyApproved: true };
      }
      if (!row.automationOwnerId) {
        throw attachFailureMeta(
          new TRPCError({
            code: "PRECONDITION_FAILED",
            message:
              "Couldn't apply — the automation that planned this send is gone. Nothing was sent.",
          }),
          { errorClass: "conflict" }
        );
      }
      const ownerId = row.automationOwnerId;
      if (row.subjectUserId && row.subjectUserId !== ownerId) {
        throw attachFailureMeta(
          new TRPCError({
            code: "PRECONDITION_FAILED",
            message:
              "Couldn't apply — this automation changed hands after it planned this send. Nothing was sent; run it again.",
          }),
          { errorClass: "conflict" }
        );
      }
      if (userId !== ownerId) {
        throw new TRPCError({
          code: "FORBIDDEN",
          message:
            "Only the person this automation runs for can approve what it sends: it uses their saved secrets and their name. Nothing was sent.",
        });
      }
      if (row.expiresAt && row.expiresAt.getTime() < Date.now()) {
        throw attachFailureMeta(
          new TRPCError({
            code: "PRECONDITION_FAILED",
            message:
              "Couldn't apply — this send was planned more than a day ago and has lapsed, so its data may be stale. Nothing was sent; run the automation again.",
          }),
          { errorClass: "conflict" }
        );
      }

      if (
        plan.kind === "channel_post" &&
        plan.runWorkspaceId &&
        plan.destination.kind !== "personal_thread" &&
        plan.destination.kind !== "proactive"
      ) {
        await assertWorkspaceWrite(db, userId, {
          workspaceId: plan.runWorkspaceId,
        });
      }

      let result: Record<string, unknown> = {};
      await dispatchExternalOnce(input.proposalId, async () => {
        const outcome = await executeApprovedAsksFirstSend({
          proposalId: input.proposalId,
          payload: plan,
          ownerId,
        });
        if (!outcome.delivered) {
          return { delivered: false, reason: outcome.reason };
        }
        result = outcome.result;
        return { delivered: true };
      });

      await transitionProposal(db, {
        to: ProposalStatus.APPROVED,
        set: {
          reviewedBy: userId,
          reviewedAt: new Date(),
          updatedAt: new Date(),
          // The receipt, merged into the stored request (`data.data`) where
          // the card reads the plan.
          data: drizzleSql`jsonb_set(coalesce(${proposals.data}, '{}'::jsonb), '{data,sentResult}', ${JSON.stringify(result)}::jsonb, true)`,
        },
        where: eq(proposals.id, input.proposalId),
      });
      reportApproved(deps, proposal, input.proposalId);
      deps.emitProposalReviewed(
        input.proposalId,
        proposal.workspaceId,
        "approved",
        userId
      );
      return { success: true };
    },
  });
}
