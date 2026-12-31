/**
 * The `tell_pod_admins` effect (`builtin:pod-wide-proposal-told`): a proposal
 * that belongs to no space has no members to tell, so the pod's owner and
 * admins are told instead (`notifyPodWideProposal`, THE pod-wide fan-out).
 *
 * WHY A RULE: a filer in @synap/jobs cannot import this package, so it cannot
 * call the fan-out itself. Every filer owes `proposal.created`
 * (`insertPendingProposal`), so the rule covers them all. The filers here
 * that call it first (`notifyProposalCreatedOrdered`) are not doubled: the
 * fan-out tells each person once per proposal, on the notification rows.
 *
 * The ROW decides, not the fact: whose space it is and whether it still waits
 * are read from it. A proposal of a space is told by `fromProposal`, a decided
 * one is no news. A failed read or write throws, so the job is retried.
 */
import { db, eq, personalRequestOwner, proposals } from "@synap/database";
import type { ReactionEffect } from "@synap/jobs/utils/reaction-effects.js";
import { notifyPodWideProposal } from "../../notifications/notify-pod-wide-proposal.js";

/**
 * The label the notice reads, `<target>.<verb>`. A governance row's
 * `proposalType` is already dotted (`governance.tighten`); a plain verb
 * (`create`) takes its target.
 */
function labelOf(targetType: string, proposalType: string): string {
  return proposalType.includes(".")
    ? proposalType
    : `${targetType}.${proposalType}`;
}

const textIn = (data: unknown, key: string): string | undefined => {
  const value =
    data && typeof data === "object"
      ? (data as Record<string, unknown>)[key]
      : undefined;
  return typeof value === "string" ? value : undefined;
};

export const tellPodAdminsReactionEffect: ReactionEffect = {
  key: "tell_pod_admins",
  // A fact rule only: a move asks for nothing.
  async plan() {
    return [];
  },
  async planFact(fact) {
    const proposal = await db.query.proposals.findFirst({
      where: eq(proposals.id, fact.subjectId),
      columns: {
        id: true,
        workspaceId: true,
        status: true,
        targetType: true,
        subjectUserId: true,
        createdBy: true,
        proposalType: true,
        agentUserId: true,
        sessionId: true,
        data: true,
      },
    });
    if (!proposal) return [];
    if (proposal.workspaceId !== null || proposal.status !== "pending") {
      return [];
    }
    // A personal request is told to its person only; with nobody recorded as
    // its person, to nobody: an admin could not open it.
    const owner = personalRequestOwner(proposal);
    const personal = owner !== undefined;
    if (personal && !owner) return [];
    const label = labelOf(proposal.targetType, proposal.proposalType);
    const pattern = textIn(proposal.data, "targetPattern");
    const notice: Parameters<typeof notifyPodWideProposal>[0] = {
      onlyFor: personal ? owner : null,
      proposalId: proposal.id,
      proposalType: label,
      description: pattern !== undefined ? `${label} — ${pattern}` : label,
      // A governance row names its agent in `data`: its own column is null,
      // the pod filed it.
      agentUserId: proposal.agentUserId ?? textIn(proposal.data, "agentUserId"),
      sessionId: proposal.sessionId,
    };
    return [
      {
        kind: "act",
        target: { subjectType: "proposal", subjectId: proposal.id },
        to: "tell_pod_admins",
        toCategory: "active",
        expectedFrom: null,
        ownerUserId: fact.userId,
        detail: { notice },
        say: {
          name: "a proposal",
          applied: "Told the pod's owner and admins about a proposal.",
        },
      },
    ];
  },
  async apply(write) {
    const told = await notifyPodWideProposal({
      ...(write.detail.notice as Parameters<typeof notifyPodWideProposal>[0]),
      rethrowFailure: true,
    });
    return told > 0
      ? { status: "applied", transitionIds: [] }
      : { status: "unchanged" };
  },
};
