/**
 * Pod hygiene approval halves:
 *
 *   profile/retire           soft-retire a kind after re-running its preflight
 *   property_def/retire      delete a field after re-running its preflight
 *   profile/declare_lifecycle declare a lifecycle on an existing kind after
 *                            re-running its preflight (the same always-pending
 *                            schema policy as property_def/retire, so it
 *                            shares this file's approval bookkeeping)
 *   property_def/change_lifecycle_options
 *                            relabel, reorder or retire a lifecycle's options
 *                            through the lifecycle door (same always-pending
 *                            schema policy)
 *   profile/merge            the retire refusal's merge suggestion, applied by
 *                            the conversions engine (pod admin only)
 *   pod_hygiene/cleanup_pack apply the APPROVED items of a pack through the
 *                            existing doors; items the reviewer rejected
 *                            (`proposals.rejectItem`) are skipped. A v3 item
 *                            whose action has a registered handler
 *                            (`services/pod-hygiene/actions`) is measured
 *                            again and applied by it; an action with no way
 *                            to apply is refused, never a silent no-op
 */

import { TRPCError } from "@trpc/server";
import {
  db,
  eq,
  drizzleSql,
  proposals,
  automations,
  focusSessions,
  users,
  ProposalStatus,
  transitionProposal,
  UNDECIDED_PROPOSAL_STATUSES,
  endedByNoPersonSet,
  NOT_PARTLY_APPLIED,
  and,
  workUnitActorOf,
  personOfOwner,
} from "@synap/database";
import {
  readPackItems,
  type CleanupPackItemOf,
  type CleanupPackAction,
  type ReadCleanupPackItem,
} from "@synap-core/types/pod-hygiene";
import { resolveObjectNoun } from "@synap-core/types/vocabulary";
import type { StoredItemOutcome } from "@synap-core/types/proposals/item-pack";
import type { Context } from "../../../context.js";
import { automationsRouter } from "../../automations.js";
import { completeFocusSession } from "../../../services/focus-sessions/complete-session.js";
import { isTerminalSessionStatus } from "@synap-core/types/focus-sessions";
import { markProposalNotificationsActioned } from "../../../notifications/mark-proposal-notifications-actioned.js";
import { discardProposalSourceBlob } from "../../../utils/store-entity-source-blob.js";
import {
  applyProfileMerge,
  applyProfileRetire,
  type MergeSuggestion,
} from "../../../services/pod-hygiene/retire-profile.js";
import { applyPropertyDefRetire } from "../../../services/pod-hygiene/retire-property-def.js";
import {
  applyKindLifecycle,
  kindLifecycleInputFromProposal,
} from "../../../services/lifecycle/declare-kind-lifecycle.js";
import {
  applyLifecycleOptionsChange,
  lifecycleOptionsChangeInputFromProposal,
} from "../../../services/lifecycle/change-lifecycle-options.js";
import {
  registerProposalExecutor,
  type ProposalExecutorArgs,
  type ProposalExecutorResult,
} from "../execution-registry.js";
import { reportApproved } from "./shared.js";
import {
  applyItemPack,
  type ItemApplyResult,
} from "../../../services/proposals/item-pack.js";
import {
  CHANGED_SINCE_PROPOSED,
  NEEDS_A_PERSON,
  getCleanupAction,
  snapshotDrifted,
} from "../../../services/pod-hygiene/actions/index.js";
import { updateExpectedOutputsLocked } from "../../../services/focus-sessions/delegate-output.js";
import { applyOutputMutations } from "../../../services/focus-sessions/update-session.js";
import { owedAsks } from "../../../services/discover/loose-ends.js";
import { ASK_SETTLED_SESSION_STATUSES } from "../../../services/pod-hygiene/cleanup-pack.js";
import { loadRunCounts } from "../../../services/proposals/automation-health.js";

/** The slot transition's reason when an approved cleanup pack withdraws an ask. */
export const CLEANUP_PACK_WITHDRAW_REASON =
  "Withdrawn in a cleanup you approved: nobody was waiting on it.";

/** Said on an item that is about somebody else's thing. */
export const NOT_THE_PACKS_PERSON =
  "It is not this person's, so nothing was changed";

/** Is `userId` the pack's person, or an agent of theirs? */
const isOf = async (ownerUserId: string, userId: string): Promise<boolean> =>
  userId === ownerUserId || (await personOfOwner(db, userId)) === ownerUserId;

type ItemOutcome = StoredItemOutcome & {
  ref: string;
  subjectId: string;
  name: string;
  subjectKind: string;
};

async function alreadyApproved(proposalId: string): Promise<boolean> {
  const [row] = await db
    .select({ status: proposals.status })
    .from(proposals)
    .where(eq(proposals.id, proposalId));
  return row?.status === ProposalStatus.APPROVED;
}

async function markApproved(
  args: ProposalExecutorArgs,
  dataPatch?: Record<string, unknown>
): Promise<void> {
  const { proposal, userId, input, deps } = args;
  await transitionProposal(db, {
    to: ProposalStatus.APPROVED,
    set: {
      reviewedBy: userId,
      reviewedAt: new Date(),
      updatedAt: new Date(),
      ...(dataPatch
        ? {
            data: drizzleSql`COALESCE(${proposals.data}, '{}'::jsonb) || ${JSON.stringify(dataPatch)}::jsonb`,
          }
        : {}),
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
}

/**
 * A PERSON approves this pack now: the row is not an automatic approval, and
 * the approver is not an agent principal (the approve doors refuse agents
 * already; this is the executor's own floor for `humanApprovalOnly`).
 */
async function packDecidedByAPerson(
  packId: string,
  approverUserId: string
): Promise<boolean> {
  const [[row], [approver]] = await Promise.all([
    db
      .select({ status: proposals.status })
      .from(proposals)
      .where(eq(proposals.id, packId)),
    db
      .select({ type: users.userType })
      .from(users)
      .where(eq(users.id, approverUserId)),
  ]);
  return (
    row?.status !== ProposalStatus.AUTO_APPROVED && approver?.type !== "agent"
  );
}

/** The human a pack is for — every owner-scoped door runs as them. */
function packOwner(proposal: ProposalExecutorArgs["proposal"]): string {
  const owner = proposal.subjectUserId;
  if (!owner) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "Cleanup pack has no owner",
    });
  }
  return owner;
}

/**
 * A v3 item of an action with a registered handler: measured again, refused
 * when anything it measured moved since filing, then applied by the handler.
 * Exported for the behavioural test.
 */
export async function applyHandledItem(
  item: ReadCleanupPackItem,
  ctx: {
    ownerUserId: string;
    approverUserId: string;
    packId: string;
    /** A person approved this pack (not an automatic approval, not an agent). */
    decidedByAPerson: boolean;
  }
): Promise<ItemApplyResult | void> {
  const handler = getCleanupAction(item.action);
  if (!handler || !item.item) {
    throw new Error("Nothing can apply this item");
  }
  if (handler.humanApprovalOnly && !ctx.decidedByAPerson) {
    throw new Error(NEEDS_A_PERSON);
  }
  const now = await handler.inspect({
    ownerUserId: ctx.ownerUserId,
    subjectId: item.subject.id,
    qualifier: item.qualifier,
    params: (item.item.params ?? {}) as never,
  });
  if (!now.ok) throw new Error(now.reason);
  if (snapshotDrifted(item.item.snapshot, now.snapshot)) {
    throw new Error(CHANGED_SINCE_PROPOSED);
  }
  return handler.apply(
    item.item as unknown as CleanupPackItemOf<CleanupPackAction>,
    {
      ownerUserId: ctx.ownerUserId,
      approverUserId: ctx.approverUserId,
      packId: ctx.packId,
    }
  );
}

async function applyPackItem(
  item: ReadCleanupPackItem,
  ctx: {
    ownerUserId: string;
    approverUserId: string;
    packId: string;
    decidedByAPerson: boolean;
  }
): Promise<ItemApplyResult | void> {
  const targetId = item.subject.id;
  // A registered handler decides for its action (the v3 actions have no
  // other way). A legacy v1 row carries no item and keeps the switch.
  if (item.item && getCleanupAction(item.action)) {
    return applyHandledItem(item, ctx);
  }
  switch (item.action) {
    case "close_session": {
      const [session] = await db
        .select({
          status: focusSessions.status,
          updatedAt: focusSessions.updatedAt,
        })
        .from(focusSessions)
        .where(eq(focusSessions.id, targetId));
      if (!session) throw new Error("No longer exists");
      if (isTerminalSessionStatus(session.status)) {
        throw new Error("Already closed");
      }
      // Re-validate against what the reviewer saw: still idle, and untouched
      // since the pack was filed. A v1 item carries no snapshot, so only the
      // status check applies to it.
      const snapshotAt = item.item?.snapshot.updatedAt;
      if (
        session.status !== "stale" ||
        (snapshotAt !== undefined &&
          new Date(session.updatedAt).getTime() > Date.parse(snapshotAt))
      ) {
        throw new Error("Active again since this pack was filed");
      }
      const result = await completeFocusSession({
        sessionId: targetId,
        userId: ctx.ownerUserId,
        terminalStatus: "closed",
        summary: "Closed by an approved cleanup pack (idle, no activity).",
      });
      if (!result) throw new Error("Session no longer exists");
      if (!isTerminalSessionStatus(result.session.status)) {
        throw new Error(
          `Session did not close (status ${result.session.status})`
        );
      }
      return;
    }
    case "expire_proposal": {
      const [target] = await db
        .select({
          data: proposals.data,
          subjectUserId: proposals.subjectUserId,
          createdBy: proposals.createdBy,
        })
        .from(proposals)
        .where(eq(proposals.id, targetId));
      // A pack tidies its own person's things: this request is theirs.
      const askedFor = target?.subjectUserId ?? target?.createdBy;
      if (!askedFor || !(await isOf(ctx.ownerUserId, askedFor))) {
        throw new Error(NOT_THE_PACKS_PERSON);
      }
      // Pending, or failed on approval (plan 8032a127 D2), never as a reject
      // that would score its agent. The pack row names who approved it.
      const rows = await transitionProposal(db, {
        to: ProposalStatus.EXPIRED,
        from: UNDECIDED_PROPOSAL_STATUSES,
        ended: { reason: "cleanup_pack" },
        set: {
          ...endedByNoPersonSet(),
          updatedAt: new Date(),
          data: drizzleSql`COALESCE(${proposals.data}, '{}'::jsonb) || jsonb_build_object('expiredByCleanupPack', ${ctx.packId}::text)`,
        },
        where: and(eq(proposals.id, targetId), NOT_PARTLY_APPLIED),
      }).returning({ id: proposals.id });
      if (rows.length === 0) {
        throw new Error(
          "Proposal was already decided, or part of it landed and it stays for a person"
        );
      }
      markProposalNotificationsActioned([targetId]);
      await discardProposalSourceBlob({
        database: db,
        userId: ctx.ownerUserId,
        proposalData: target?.data,
      });
      return;
    }
    case "retire_profile": {
      const result = await applyProfileRetire({
        profileId: targetId,
        approverUserId: ctx.approverUserId,
        sourceProposalId: ctx.packId,
      });
      if (result.applied === "none") throw new Error(result.reason);
      return;
    }
    case "withdraw_ask": {
      const key = item.item?.slot?.key;
      if (!key) throw new Error("This ask has no key");
      const [asked] = await db
        .select({ userId: focusSessions.userId })
        .from(focusSessions)
        .where(eq(focusSessions.id, targetId));
      if (asked && !(await isOf(ctx.ownerUserId, asked.userId))) {
        throw new Error(NOT_THE_PACKS_PERSON);
      }
      // Under the row lock: withdrawn only while the session is ended or
      // still stale (a write that reopened it since the pack was filed reads
      // `active` and keeps its asks) and the person still owes it. Its
      // transition names the person who approved and why.
      const read: {
        status?: (typeof focusSessions.$inferSelect)["status"];
      } = {};
      const withdrawn = await updateExpectedOutputsLocked(
        targetId,
        (current) => {
          if (!owedAsks(current).some((a) => a.key === key)) return null;
          const applied = applyOutputMutations(
            current,
            { retireOutput: key },
            { keepUnlisted: true }
          );
          return applied.retireOutput?.result === "retired"
            ? applied.outputs
            : null;
        },
        {
          actor: workUnitActorOf(ctx.approverUserId, null),
          reason: CLEANUP_PACK_WITHDRAW_REASON,
          guard: (row) => {
            read.status = row.status;
            return ASK_SETTLED_SESSION_STATUSES.includes(row.status);
          },
        }
      );
      if (!read.status) throw new Error("Session no longer exists");
      if (!ASK_SETTLED_SESSION_STATUSES.includes(read.status)) {
        throw new Error("Its session is running again");
      }
      if (!withdrawn) throw new Error("No longer owed");
      return;
    }
    case "archive_automation": {
      const [row] = await db
        .select({ status: automations.status })
        .from(automations)
        .where(eq(automations.id, targetId));
      if (!row) throw new Error("Automation no longer exists");
      if (row.status === "archived") throw new Error("Already archived");
      // The warden's rule, re-checked on the ledger: one run since filing and
      // it is a live automation, not debris.
      if (((await loadRunCounts([targetId])).get(targetId) ?? 0) > 0) {
        throw new Error("Automation has run since the pack was filed");
      }
      const caller = automationsRouter.createCaller({
        db,
        authenticated: true as const,
        userId: ctx.ownerUserId,
      } as unknown as Context);
      const result = await caller.archive({ id: targetId });
      if (result.status !== "archived")
        throw new Error("Automation was not archived");
      return;
    }
    case "pause_automation": {
      const [row] = await db
        .select({
          runCount: automations.runCount,
          lastRunAt: automations.lastRunAt,
        })
        .from(automations)
        .where(eq(automations.id, targetId));
      if (!row) throw new Error("Automation no longer exists");
      if (row.runCount > 0 || row.lastRunAt) {
        throw new Error("Automation has run since the pack was filed");
      }
      const caller = automationsRouter.createCaller({
        db,
        authenticated: true as const,
        userId: ctx.ownerUserId,
      } as unknown as Context);
      const result = await caller.pause({ id: targetId });
      if (result.status !== "paused")
        throw new Error("Automation did not pause");
      return;
    }
    default: {
      // A v3 action whose handler is not registered in this pod: refused
      // with its reason, never a silent no-op that reads as applied.
      throw new Error(
        `This pod cannot apply "${item.action}" yet: nothing was changed`
      );
    }
  }
}

/** Apply a pack's approved items (v2 and legacy v1). Exported for the behavioural test. */
export async function applyCleanupPack(args: ProposalExecutorArgs): Promise<{
  outcomes: ItemOutcome[];
  appliedIds: string[];
  unreadable: number;
}> {
  const { proposal, userId, input } = args;
  const ownerUserId = packOwner(proposal);
  const decidedByAPerson = await packDecidedByAPerson(input.proposalId, userId);
  const read = readPackItems(proposal.data ?? {});
  const results = await applyItemPack({
    packId: input.proposalId,
    data: proposal.data,
    items: read.items,
    apply: (item) =>
      applyPackItem(item, {
        ownerUserId,
        approverUserId: userId,
        packId: input.proposalId,
        decidedByAPerson,
      }),
  });
  const outcomes: ItemOutcome[] = results.map(({ item, outcome }) => ({
    ...outcome,
    ref: item.ref,
    subjectId: item.subject.id,
    name: item.subject.name,
    subjectKind: item.subject.kind,
  }));
  const appliedIds = outcomes
    .filter((o) => o.outcome === "applied")
    .map((o) => o.subjectId);
  return { outcomes, appliedIds, unreadable: read.unreadable };
}

/** Register the pod hygiene approve executors. */
export function registerPodHygieneExecutors(): void {
  registerProposalExecutor({
    key: "profile/retire",
    async execute(args): Promise<ProposalExecutorResult> {
      if (await alreadyApproved(args.input.proposalId)) {
        return { success: true, alreadyApproved: true };
      }
      const profileId = args.proposal.targetId;
      const result = await applyProfileRetire({
        profileId,
        approverUserId: args.userId,
        sourceProposalId: args.input.proposalId,
      });
      // The reviewer-facing note: which kind the tombstone points at, or why
      // an applied merge's canonical could not be named.
      await markApproved(
        args,
        result.applied === "verified"
          ? {
              ...(result.mergedInto ? { mergedInto: result.mergedInto } : {}),
              ...(result.mergedIntoSkipped
                ? { mergedIntoSkipped: result.mergedIntoSkipped }
                : {}),
            }
          : undefined
      );
      return {
        success: true,
        primaryId: profileId,
        effect:
          result.applied === "verified"
            ? {
                applied: "verified",
                rows: 1,
                ids: [profileId],
                subject: "profiles",
              }
            : { applied: "none", reason: result.reason },
      };
    },
  });

  registerProposalExecutor({
    key: "property_def/retire",
    async execute(args): Promise<ProposalExecutorResult> {
      if (await alreadyApproved(args.input.proposalId)) {
        return { success: true, alreadyApproved: true };
      }
      const propertyDefId = args.proposal.targetId;
      const result = await applyPropertyDefRetire({
        propertyDefId,
        approverUserId: args.userId,
        sourceProposalId: args.input.proposalId,
      });
      await markApproved(args);
      return {
        success: true,
        primaryId: propertyDefId,
        effect:
          result.applied === "verified"
            ? {
                applied: "verified",
                rows: result.deletedIds.length,
                ids: result.deletedIds,
                subject: "property_defs",
              }
            : { applied: "none", reason: result.reason },
      };
    },
  });

  registerProposalExecutor({
    key: "profile/declare_lifecycle",
    async execute(args): Promise<ProposalExecutorResult> {
      if (await alreadyApproved(args.input.proposalId)) {
        return { success: true, alreadyApproved: true };
      }
      const result = await applyKindLifecycle({
        approverUserId: args.userId,
        sourceProposalId: args.input.proposalId,
        input: kindLifecycleInputFromProposal(args.proposal),
      });
      await markApproved(args, {
        declared: {
          propertyDefId: result.propertyDefId,
          status: result.declared,
          initialStatus: result.initialStatus,
        },
      });
      return {
        success: true,
        primaryId: args.proposal.targetId,
        effect: {
          applied: "verified",
          rows: 1,
          ids: [result.propertyDefId],
          subject: "property_defs",
        },
      };
    },
  });

  registerProposalExecutor({
    key: "property_def/change_lifecycle_options",
    async execute(args): Promise<ProposalExecutorResult> {
      if (await alreadyApproved(args.input.proposalId)) {
        return { success: true, alreadyApproved: true };
      }
      const result = await applyLifecycleOptionsChange({
        approverUserId: args.userId,
        sourceProposalId: args.input.proposalId,
        input: lifecycleOptionsChangeInputFromProposal(args.proposal),
      });
      await markApproved(args, { lifecycleChange: result });
      return {
        success: true,
        primaryId: args.proposal.targetId,
        effect:
          result.status === "changed"
            ? {
                applied: "verified",
                rows: 1,
                ids: [args.proposal.targetId],
                subject: "property_defs",
              }
            : {
                applied: "none",
                reason:
                  "The lifecycle already had these options when it was approved.",
              },
      };
    },
  });

  registerProposalExecutor({
    key: "profile/merge",
    async execute(args): Promise<ProposalExecutorResult> {
      if (await alreadyApproved(args.input.proposalId)) {
        return { success: true, alreadyApproved: true };
      }
      const suggestion = (args.proposal.data as Record<string, unknown> | null)
        ?.suggestion as MergeSuggestion | undefined;
      if (!suggestion) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "Merge proposal is missing its suggestion",
        });
      }
      const result = await applyProfileMerge({
        proposalId: args.input.proposalId,
        approverUserId: args.userId,
        suggestion,
      });
      await markApproved(args, { mergeResult: result });
      return {
        success: true,
        primaryId: args.proposal.targetId,
        effect:
          result.status === "applied"
            ? {
                applied: "verified",
                rows: Number(result.counts.entitiesRepointed ?? 0),
                subject: "entities",
              }
            : {
                applied: "none",
                reason: `The conversions ledger reported '${result.status}' for this merge.`,
              },
      };
    },
  });

  registerProposalExecutor({
    key: "pod_hygiene/cleanup_pack",
    holdsItemDecisions: true,
    async execute(args): Promise<ProposalExecutorResult> {
      if (await alreadyApproved(args.input.proposalId)) {
        return { success: true, alreadyApproved: true };
      }
      const { outcomes, appliedIds, unreadable } = await applyCleanupPack(args);
      // Outcomes are already on the row, item by item; only the status is left.
      await markApproved(args);
      // Keyed by the item's NAME — a ref like `close_session:<uuid>` is not
      // something a reviewer can act on.
      const refusals = outcomes
        .filter((o) => o.outcome === "refused")
        .map(
          (o) =>
            `${o.name} (${resolveObjectNoun(o.subjectKind).toLowerCase()}): ${o.reason}`
        );
      if (unreadable > 0) {
        refusals.push(
          `${unreadable} item(s) in this pack could not be read and were not applied.`
        );
      }
      return {
        success: true,
        created: 0,
        effect:
          appliedIds.length > 0
            ? {
                applied: "verified",
                rows: appliedIds.length,
                ids: appliedIds,
                subject: "cleanup_pack",
              }
            : {
                applied: "none",
                reason:
                  refusals.length > 0
                    ? "No item could be applied — see refusals."
                    : "Every item was rejected by the reviewer.",
              },
        ...(refusals.length > 0 ? { refusals } : {}),
      };
    },
  });
}
