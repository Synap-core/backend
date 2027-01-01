import { TRPCError } from "@trpc/server";
import type { SendGuidanceStamp } from "../../../services/playbooks/playbook-guidance.js";
import { db, proposals, eq, transitionProposal } from "@synap/database";
import { ProposalStatus } from "@synap/database/schema";
import { createLogger } from "@synap-core/core";
import {
  askerOf,
  askersAccountMessage,
} from "../../../connectors/askers-account.js";
import {
  sendExternalMessage,
  type AiDelivery,
} from "../../../connectors/external-dispatch.js";
import { getMessagingConnector } from "../../../connectors/index.js";
import { assertApprovalTargetResolves } from "../../../services/capabilities/execute-capability.js";
import {
  findOwnMessagingAccount,
  queueOwnerHistoryImport,
} from "../../../services/connectors/owner-history-import.js";
import {
  deleteLinkedExternalChannel,
  disconnectOwnMessagingAccount,
  findVisibleLinkedExternalChannel,
} from "../../../services/connectors/owner-messaging-writes.js";
import {
  registerProposalExecutor,
  attachFailureMeta,
  type ProposalExecutorArgs,
} from "../execution-registry.js";
import { reportApproved, dispatchExternalOnce } from "./shared.js";
import { approvedRequestOf } from "../../../services/proposals/approved-request.js";
import {
  mailboxRefusalMessage,
  mailboxSendRefusal,
  seesConversation,
} from "../../../services/connectors/sees-conversation.js";
import { assertWorkspaceWrite } from "../../../utils/workspace-write-access.js";
import { keepRowAsRecorded } from "../failure-classification.js";
import {
  heldSend,
  holdPendingSend,
  noAccountToSendFrom,
  type HeldSend,
} from "../../../services/channels/held-sends.js";

const logger = createLogger({ module: "proposal-approve-executors-messaging" });

/** Register the messaging approve executors (send, history import, disconnect, unlink). */
export function registerMessagingExecutors(): void {
  // ── messaging/delete_account ───────────────────────────────────────────────
  // An agent asked to disconnect an account (`DELETE /messaging/accounts/:id`).
  // Approving disconnects it through the same door as the person's own call,
  // as the approver, who must own the account (the row's target, set at
  // filing). Re-approving does nothing.
  registerProposalExecutor({
    key: "messaging/delete_account",
    async execute({ proposal, payload, userId, input, deps }) {
      if (await alreadyApproved(input.proposalId)) {
        return { success: true, alreadyApproved: true };
      }
      const account = await findOwnMessagingAccount(userId, proposal.targetId);
      if (!account) {
        throw attachFailureMeta(
          new TRPCError({
            code: "PRECONDITION_FAILED",
            message:
              "Couldn't apply — this messaging account is not yours, or it is already gone. Nothing was disconnected.",
          }),
          { errorClass: "conflict" }
        );
      }
      const connector = await getMessagingConnector();
      if (!connector) {
        throw attachFailureMeta(
          new TRPCError({
            code: "PRECONDITION_FAILED",
            message:
              "Couldn't apply — no messaging service is set up on this pod. Nothing was disconnected.",
          }),
          { errorClass: "conflict" }
        );
      }
      await disconnectOwnMessagingAccount(connector, account);
      await markApproved(input.proposalId, payload, userId, {
        disconnectedAt: new Date().toISOString(),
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

  // ── channel/delete_external ────────────────────────────────────────────────
  // An agent asked to unlink an external conversation (`DELETE
  // /messaging/channels/:id`). Approving deletes it as the approver, who must
  // still see the channel (the row's target, set at filing) and write in its
  // space, or be its own person where it is in none. A channel already
  // gone is a conflict, never a silent success.
  registerProposalExecutor({
    key: "channel/delete_external",
    async execute({ proposal, payload, userId, input, deps }) {
      if (await alreadyApproved(input.proposalId)) {
        return { success: true, alreadyApproved: true };
      }
      const channel = await findVisibleLinkedExternalChannel(
        userId,
        proposal.targetId
      );
      // Seeing it is not enough: its messages go with it.
      if (channel)
        await assertWorkspaceWrite(db, userId, {
          workspaceId: channel.workspaceId,
          ownerId: channel.userId,
        });
      if (!channel || !(await deleteLinkedExternalChannel(channel.id))) {
        throw attachFailureMeta(
          new TRPCError({
            code: "PRECONDITION_FAILED",
            message:
              "Couldn't apply — this conversation is not one you can see, or it was already unlinked. Nothing was deleted.",
          }),
          { errorClass: "conflict" }
        );
      }
      await markApproved(input.proposalId, payload, userId, {
        deletedAt: new Date().toISOString(),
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

  // ── messaging/import_history ───────────────────────────────────────────────
  // An agent asked for an account's history import (`POST
  // /messaging/accounts/:id/import-history`). Approving queues it through the
  // same door the person's own call uses, as the approver — who must own the
  // account: the account is the row's target, set at filing.
  registerProposalExecutor({
    key: "messaging/import_history",
    async execute({ proposal, payload, userId, input, deps }) {
      const [current] = await db
        .select({ status: proposals.status })
        .from(proposals)
        .where(eq(proposals.id, input.proposalId));
      if (current?.status === ProposalStatus.APPROVED) {
        return { success: true, alreadyApproved: true };
      }
      const account = await findOwnMessagingAccount(userId, proposal.targetId);
      if (!account) {
        throw attachFailureMeta(
          new TRPCError({
            code: "PRECONDITION_FAILED",
            message:
              "Couldn't apply — this messaging account is not yours, or it was disconnected. Nothing was imported.",
          }),
          { errorClass: "conflict" }
        );
      }
      const result = await queueOwnerHistoryImport(userId, account);
      await transitionProposal(db, {
        to: ProposalStatus.APPROVED,
        set: {
          data: {
            ...payload,
            importResult: {
              queuedAt: new Date().toISOString(),
              queued: result.queued,
            },
          } as unknown as typeof payload,
          reviewedBy: userId,
          reviewedAt: new Date(),
          updatedAt: new Date(),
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

  // ── messaging.external.send (proposalType-only) ─────────────────────────────
  registerProposalExecutor({
    key: "messaging.external.send",
    async execute({ proposal, payload, userId, input, deps }) {
      const data = (proposal.data ?? {}) as Record<string, unknown>;
      // Stale-target preflight — before any at-most-once dispatch. Blocks
      // approving into a workspace the approver has left (phantom/lost-membership)
      // → the P1 recovery chip, no wasted provider call. See
      // assertApprovalTargetResolves.
      const targetFail = await assertApprovalTargetResolves(
        proposal.workspaceId ?? null,
        userId
      );
      if (targetFail) {
        throw attachFailureMeta(
          new TRPCError({
            code: "PRECONDITION_FAILED",
            message: `Couldn't apply — ${targetFail.message}.`,
          }),
          { errorClass: targetFail.errorClass }
        );
      }
      // A proposed message on a person's channel (channels wave, lane D):
      // delivered ON the channel — a chat id when it has one, else the chat is
      // started (1st-degree check first) and its id fills the channel.
      if (typeof data.channelId === "string" && data.channelId) {
        // WHO it goes to is the row's target, set at filing and never
        // revisable. A data.channelId that moved off it is a recipient swap:
        // refused, nothing sent.
        if (data.channelId !== proposal.targetId) {
          throw attachFailureMeta(
            new TRPCError({
              code: "PRECONDITION_FAILED",
              message:
                "Couldn't apply — this message's conversation was changed after it was filed. Nothing was sent; file it again.",
            }),
            { errorClass: "conflict" }
          );
        }
        return executeChannelSend({
          proposal,
          payload,
          data,
          channelId: proposal.targetId,
          userId,
          input,
          deps,
        });
      }

      const threadId = data.threadId as string | undefined;
      const body = data.body as string | undefined;
      const platform = data.platform as string | undefined;

      if (!threadId || !body) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message:
            "External message send requires threadId and body in proposal data",
        });
      }

      // In a conversation the pod keeps, whoever asked and whoever approves
      // both see it, today.
      const { personId } = await approvedRequestOf(proposal, userId);
      const kept = await seesConversation(userId, threadId);
      if (kept === false) throw conversationNotFound();
      if (
        kept &&
        personId &&
        personId !== userId &&
        !(await seesConversation(personId, threadId))
      )
        throw conversationNotFound();
      await assertMaySendFromMailbox(userId, { threadId });

      // Provider-driven account resolution. Connectors with per-user accounts
      // (Unipile/Stalwart) require a messaging_accounts row; server-managed
      // connectors (Discord — shared bot token) do NOT, and ignore accountId.
      const connector = await getMessagingConnector(platform);
      const needsAccount = connector ? connector.requiresAccount() : true;
      // One the pod does not keep is theirs by the account it goes out from:
      // with no account, nothing says so.
      if (kept === null && !needsAccount) throw conversationNotFound();

      let accountId = "";
      if (needsAccount) {
        // A message that names no account would go out from the approver's: it
        // keeps its asker's (`askers-account.ts`). One that names an account is
        // sent from that one or not at all (below).
        const asker =
          typeof data.accountId === "string"
            ? undefined
            : await askerOf(proposal, userId);
        if (asker !== undefined && asker?.id !== userId) {
          throw attachFailureMeta(
            new TRPCError({
              code: "PRECONDITION_FAILED",
              message: await askersAccountMessage(asker),
            }),
            { errorClass: "permission" }
          );
        }
        const msgAccount = await deps.resolveMessagingAccountForPlatform(
          userId,
          platform,
          typeof data.accountId === "string" ? data.accountId : null
        );
        if (!msgAccount) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message:
              "No messaging account found for this platform — connect one first",
          });
        }
        // The provider's account id — every connector hands it straight to
        // the provider as its external account id; the pod row id is unknown
        // there.
        accountId = msgAccount.externalId;
      }

      // Guard: only execute if not already approved (external sends are irreversible).
      const [alreadyDone] = await db
        .select({ status: proposals.status })
        .from(proposals)
        .where(eq(proposals.id, input.proposalId));
      if (alreadyDone?.status === ProposalStatus.APPROVED) {
        return { success: true, alreadyApproved: true };
      }

      // At-most-once external dispatch (hybrid policy — see dispatchExternalOnce).
      // Only a confirmed-delivered send reaches the APPROVED flip below; a lost
      // claim / not-sent / ambiguous failure throws → APPROVAL_FAILED.
      // A LinkedIn account past today's limit (or paused): held, as above.
      let threadHeld: HeldSend | null = null;
      try {
        await dispatchExternalOnce(input.proposalId, async () => {
          // BYPASS the capability gate: this send is already past governance (the
          // proposal was approved). `alreadyApproved` makes sendExternalMessage
          // dispatch directly, exactly once — no double-gate on re-entry.
          const {
            success: sent,
            error,
            errorClass,
            providerRef,
            held,
          } = await sendExternalMessage({
            threadId,
            accountId,
            body,
            userId,
            alreadyApproved: true,
            // The session it was asked in: a worker's send ceiling counts by it.
            sessionId: proposal.sessionId ?? null,
            // An AI post of a space (`delivery-router.ts`).
            ...(data.delivery && typeof data.delivery === "object"
              ? {
                  delivery: data.delivery as AiDelivery,
                  workspaceId: proposal.workspaceId ?? null,
                }
              : {}),
          });
          if (!sent) {
            logger.warn(
              { proposalId: input.proposalId, threadId, platform },
              "messaging.external.send: connector reported not-sent"
            );
            threadHeld = held ?? null;
            return { delivered: false, reason: error, errorClass, providerRef };
          }
          return { delivered: true };
        });
      } catch (err) {
        // Assigned in the closure above; TS cannot see it.
        const hold = threadHeld as HeldSend | null;
        if (hold === null) throw err;
        await holdPendingSend(input.proposalId, hold);
        throw keepRowAsRecorded(
          err instanceof Error ? err : new Error(String(err))
        );
      }

      const materializedPayload = {
        ...payload,
        sentResult: { sentAt: new Date().toISOString(), threadId, platform },
      } as unknown as typeof payload;

      await transitionProposal(db, {
        to: ProposalStatus.APPROVED,
        set: {
          data: materializedPayload,
          reviewedBy: userId,
          reviewedAt: new Date(),
          updatedAt: new Date(),
        },
        where: eq(proposals.id, input.proposalId),
      });

      // Report to IS telemetry (fire-and-forget — never blocks)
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

/** One answer for a conversation that is not there and one they do not see. */
function conversationNotFound() {
  return attachFailureMeta(
    new TRPCError({
      code: "PRECONDITION_FAILED",
      message:
        "Couldn't apply — this conversation was not found for whoever asked, or for you. Nothing was sent.",
    }),
    { errorClass: "target_missing" }
  );
}

/**
 * A message from the pod's mailbox goes out on a pod admin's yes, to an address
 * the conversation keeps. Otherwise it is refused before the send is claimed,
 * and the request goes on waiting.
 */
async function assertMaySendFromMailbox(
  userId: string,
  to: Parameters<typeof mailboxSendRefusal>[1]
): Promise<void> {
  const refusal = await mailboxSendRefusal(userId, to);
  if (!refusal) return;
  throw keepRowAsRecorded(
    refusal === "unseen"
      ? conversationNotFound()
      : attachFailureMeta(
          new TRPCError({
            code:
              refusal === "not_admin" ? "FORBIDDEN" : "PRECONDITION_FAILED",
            message: mailboxRefusalMessage(refusal),
          }),
          { errorClass: refusal === "not_admin" ? "permission" : "validation" }
        )
  );
}

/**
 * Approve a proposed message on a person's channel. At most once
 * (`dispatchExternalOnce`): a second approval finds the claim and sends
 * nothing; a refusal before any send (not a connection, no account) releases
 * the claim and keeps the proposal pending with its next action.
 */
async function executeChannelSend(args: {
  proposal: ProposalExecutorArgs["proposal"];
  payload: ProposalExecutorArgs["payload"];
  data: Record<string, unknown>;
  channelId: string;
  userId: string;
  input: ProposalExecutorArgs["input"];
  deps: ProposalExecutorArgs["deps"];
}) {
  const { proposal, payload, data, userId, input, deps } = args;
  const body = typeof data.body === "string" ? data.body : "";
  if (!body) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "This proposed message has no text.",
    });
  }

  const [alreadyDone] = await db
    .select({ status: proposals.status })
    .from(proposals)
    .where(eq(proposals.id, input.proposalId));
  if (alreadyDone?.status === ProposalStatus.APPROVED) {
    return { success: true, alreadyApproved: true };
  }
  await assertMaySendFromMailbox(userId, { channelId: args.channelId });

  let sent: Awaited<ReturnType<typeof sendExternalMessage>> | null = null;
  // Not a connection yet, or no LinkedIn profile on file (the reach is read
  // live at every approval): the send is HELD, kept PENDING with its text,
  // never APPROVAL_FAILED (CRM Messages contract b4f8c2cd, B). It becomes
  // sendable once they connect. The same for a LinkedIn account past today's
  // limit or paused by LinkedIn: held until the next day
  // (`linkedin-account-limits.ts`).
  let heldRecord: HeldSend | null = null;
  try {
    await dispatchExternalOnce(input.proposalId, async () => {
      const result = await sendExternalMessage({
        channelId: args.channelId,
        threadId: null,
        accountId: typeof data.accountId === "string" ? data.accountId : "",
        body,
        userId,
        workspaceId: proposal.workspaceId ?? null,
        alreadyApproved: true,
        sessionId: proposal.sessionId ?? null,
        proposalId: input.proposalId,
        subject: typeof data.subject === "string" ? data.subject : null,
        // The rules the drafting run used, as the pod stamped them at filing.
        guidance:
          data.guidance && typeof data.guidance === "object"
            ? (data.guidance as SendGuidanceStamp)
            : null,
        draftedBy:
          data.draftedBy && typeof data.draftedBy === "object"
            ? (data.draftedBy as {
                agentUserId: string | null;
                appClientId: string | null;
              })
            : null,
      });
      if (!result.success) {
        logger.warn(
          {
            proposalId: input.proposalId,
            channelId: args.channelId,
            errorClass: result.errorClass,
          },
          "messaging.external.send: not sent on the channel"
        );
        if (result.held) {
          heldRecord = result.held;
        } else if (result.errorClass === "not_connected") {
          heldRecord = heldSend(result.error ?? "Not a connection yet.");
        } else if (result.errorClass === "no_connection") {
          // Still no account to send from: kept, to approve again later.
          heldRecord = heldSend(
            result.error ?? noAccountToSendFrom(result.providerRef),
            new Date(),
            "no_connection"
          );
        } else if (
          result.errorClass === "missing_field" &&
          result.providerRef?.toLowerCase() === "linkedin"
        ) {
          // No LinkedIn profile (or id) on file for them: only the person
          // can fix their record, so the send is kept, held (plan 8032a127
          // D1); it goes out on an approval after the record is fixed.
          heldRecord = heldSend(
            result.error ?? "No LinkedIn profile on file.",
            new Date(),
            "missing_field",
            result.missing
          );
        }
        return {
          delivered: false,
          reason: result.error,
          errorClass: result.errorClass,
          providerRef: result.providerRef,
        };
      }
      sent = result;
      return { delivered: true };
    });
  } catch (err) {
    // Assigned in the closure above; TS cannot see it.
    const hold = heldRecord as HeldSend | null;
    if (hold === null) throw err;
    await holdPendingSend(input.proposalId, hold);
    throw keepRowAsRecorded(
      err instanceof Error ? err : new Error(String(err))
    );
  }
  const done = sent as Awaited<ReturnType<typeof sendExternalMessage>> | null;

  // The message may have landed in the channel that already held the chat:
  // the proposal then points there.
  // Sent: whatever held it is history.
  const { held: _wasHeld, ...sentPayload } = payload as unknown as Record<
    string,
    unknown
  >;
  const materializedPayload = {
    ...sentPayload,
    ...(done?.channelId ? { channelId: done.channelId } : {}),
    ...(done?.chatId ? { threadId: done.chatId } : {}),
    sentResult: {
      sentAt: new Date().toISOString(),
      channelId: done?.channelId ?? args.channelId,
      chatId: done?.chatId ?? null,
      messageId: done?.messageId ?? null,
      externalMessageId: done?.externalMessageId ?? null,
      first: done?.first ?? false,
      platform: data.platform ?? null,
    },
  } as unknown as typeof payload;

  await transitionProposal(db, {
    to: ProposalStatus.APPROVED,
    set: {
      data: materializedPayload,
      ...(done?.channelId && done.channelId !== proposal.targetId
        ? { targetId: done.channelId }
        : {}),
      reviewedBy: userId,
      reviewedAt: new Date(),
      updatedAt: new Date(),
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
}

/** Has this proposal already been applied (a second approval does nothing)? */
async function alreadyApproved(proposalId: string): Promise<boolean> {
  const [current] = await db
    .select({ status: proposals.status })
    .from(proposals)
    .where(eq(proposals.id, proposalId));
  return current?.status === ProposalStatus.APPROVED;
}

/** Flip the proposal to approved, recording what was applied. */
async function markApproved(
  proposalId: string,
  payload: ProposalExecutorArgs["payload"],
  userId: string,
  applied: Record<string, unknown>
): Promise<void> {
  await transitionProposal(db, {
    to: ProposalStatus.APPROVED,
    set: {
      data: { ...payload, applied } as unknown as typeof payload,
      reviewedBy: userId,
      reviewedAt: new Date(),
      updatedAt: new Date(),
    },
    where: eq(proposals.id, proposalId),
  });
}
