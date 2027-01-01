import { TRPCError } from "@trpc/server";
import {
  and,
  db,
  eq,
  inArray,
  ne,
  or,
  isApprovedAct,
  personOfOwner,
  runWithApprovedAct,
  verifyPermission,
} from "@synap/database";
import { users, workspaceMembers, workspaces } from "@synap/database/schema";
import { requiredPermissionFor } from "@synap/governance-policy";
import { podAdminRolesOf } from "../../utils/workspace-role.js";
import { approvalPolicyOf, approverSeatRoles } from "./who-may-approve.js";

/** The acts on a record: approving one replays its door as the approver. */
const RECORD_TARGETS = ["entity", "facet", "relation"];
/** These two replay no door: their executors ask their own rule. */
const OWN_RULE = ["merge", "purge"];

interface AskedAct {
  id: string;
  sessionId: string | null;
  targetType: string;
  targetId: string;
  proposalType?: string | null;
  workspaceId: string | null;
  agentUserId?: string | null;
  proposedByUserId?: string | null;
  /** The person it was filed for. */
  subjectUserId?: string | null;
  createdBy?: string | null;
  data: unknown;
}

/**
 * Did `userId` ask for this, themselves or through an agent? The person its row
 * names answers; on an older row that names nobody, whoever wrote it, or the
 * person of the agent that did. An automation's own request, which no agent
 * and nobody asked for (`sourceId` absent), is nobody's.
 */
async function askedBy(proposal: AskedAct, userId: string): Promise<boolean> {
  if (proposal.proposedByUserId === userId) return true;
  const { sourceId } = (proposal.data ?? {}) as Record<string, unknown>;
  if (typeof sourceId !== "string" && !proposal.agentUserId) return false;
  const person = proposal.subjectUserId
    ? await personOfOwner(db, proposal.subjectUserId)
    : null;
  if (person) return person === userId;
  return (
    proposal.createdBy === userId ||
    (!!proposal.agentUserId &&
      (await personOfOwner(db, proposal.agentUserId)) === userId)
  );
}

/**
 * Who else can really decide this request, by name. The candidates are the
 * people THE RULE (`who-may-approve.ts`) can admit: a seat of the space its
 * policy or space-manage rung names (`approverSeatRoles`), and every pod
 * admin; the review ladder then says which of them really may. Null when it
 * admits none of them. Four are asked at most; with more there, nobody is
 * named.
 */
async function othersWhoDecide(
  proposal: AskedAct & { workspaceId: string },
  userId: string
): Promise<string | null> {
  const [space] = await db
    .select({ settings: workspaces.settings })
    .from(workspaces)
    .where(eq(workspaces.id, proposal.workspaceId))
    .limit(1);
  const policy = approvalPolicyOf(
    space?.settings as Parameters<typeof approvalPolicyOf>[0]
  );
  const seatRoles = [
    ...new Set([
      ...approverSeatRoles({ rung: "policy", policy }),
      ...approverSeatRoles({ rung: "space-manage", policy }),
    ]),
  ];
  const podAdmins = [...(await podAdminRolesOf()).keys()];
  const seated = db
    .select({ id: workspaceMembers.userId })
    .from(workspaceMembers)
    .where(
      and(
        eq(workspaceMembers.workspaceId, proposal.workspaceId),
        inArray(workspaceMembers.role, seatRoles)
      )
    );
  const people = await db
    .select({ id: users.id, name: users.name })
    .from(users)
    .where(
      and(
        podAdmins.length > 0
          ? or(inArray(users.id, seated), inArray(users.id, podAdmins))
          : inArray(users.id, seated),
        ne(users.id, userId),
        eq(users.userType, "human")
      )
    )
    .orderBy(users.name)
    .limit(4);
  const { computeCanReviewApproval } =
    await import("../../routers/proposals/review-authority.js");
  const may: typeof people = [];
  for (const person of people) {
    const { allowed } = await computeCanReviewApproval({
      proposal,
      userId: person.id,
      roster: true,
      purpose: "approve",
    });
    if (allowed) may.push(person);
  }
  if (may.length === 0 && people.length < 4) return null;
  const names = may.flatMap((p) => (p.name?.trim() ? [p.name.trim()] : []));
  return may.length > 0 && names.length === may.length && people.length < 4
    ? names.join(" or ")
    : "somebody else who may decide it in this space";
}

/**
 * Run an approved act. Whoever may decide a request and did not ask for it
 * consents by saying yes: the act runs without being asked for a second time,
 * for exactly what was approved (its kind, its record, its space).
 *
 * A yes to one's OWN request is no second opinion: it goes only as far as
 * one's own role. When that is not enough the request is left as it was,
 * waiting for somebody else, and the refusal says so.
 */
export async function runApprovedAct<T>(
  proposal: AskedAct,
  userId: string,
  run: () => Promise<T>
): Promise<T> {
  const action = proposal.proposalType;
  if (
    !action ||
    !proposal.workspaceId ||
    !RECORD_TARGETS.includes(proposal.targetType) ||
    OWN_RULE.includes(action)
  )
    return run();

  const own = await verifyPermission({
    db,
    userId,
    workspace: { id: proposal.workspaceId },
    // A pack holds updates.
    requiredPermission: requiredPermissionFor(
      action === "update_pack" ? "update" : action
    ),
  });
  // The record's owner decides by their own right, with no seat in the
  // request's space: the act replays outside it (`approverSeat`), and the door
  // that applies it asks what they may do themselves.
  if (!own.allowed) {
    const { decidesAsRecordOwner } = await import("./record-gate.js");
    if (await decidesAsRecordOwner(proposal, userId)) return run();
  }
  if (!own.allowed && (await askedBy(proposal, userId))) {
    // People are named to a member of the space only: whoever asked may have
    // left it since.
    const others = own.role
      ? await othersWhoDecide(
          { ...proposal, workspaceId: proposal.workspaceId },
          userId
        )
      : null;
    const nothing = "Nothing was changed: the request stays open";
    throw new TRPCError({
      code: "FORBIDDEN",
      message: !own.role
        ? `${nothing} for somebody who may decide it.`
        : `You asked for this yourself, and your role here does not let you do it alone. ${
            others
              ? `${nothing} for ${others} to decide.`
              : `${nothing}, but nobody else can decide it as it stands. Somebody whose role allows it can do it directly.`
          }`,
    });
  }

  const inner = (proposal.data as { data?: { id?: unknown } } | null)?.data;
  return runWithApprovedAct(
    {
      subjectType: proposal.targetType,
      action,
      targetId: typeof inner?.id === "string" ? inner.id : proposal.targetId,
      workspaceId: proposal.workspaceId,
    },
    run
  );
}

/**
 * DELETING ASKS FOR THE DELETE RIGHT, not the write right, on the thing itself:
 * the approver's, in the space it is kept in, by the role its own door asks.
 * Its door is then replayed as the thing's person, whose own role is not asked
 * for: the approver's yes is the consent, for this one deletion. A thing in no
 * space has no role to ask about: its executor asks whose it is.
 */
export async function runDeletionOf<T>(
  thing: { subjectType: string; id: string; workspaceId: string | null },
  approverId: string,
  run: () => Promise<T>
): Promise<T> {
  const { workspaceId } = thing;
  if (!workspaceId) return run();
  const act = {
    subjectType: thing.subjectType,
    action: "delete",
    targetId: thing.id,
    workspaceId,
  };
  const own = await verifyPermission({
    db,
    userId: approverId,
    workspace: { id: workspaceId },
    requiredPermission: requiredPermissionFor("delete"),
  });
  // Or the yes just given, by somebody who may decide it, to this very act
  // (`runApprovedAct`).
  if (!own.allowed && !isApprovedAct(act))
    throw new TRPCError({
      code: "FORBIDDEN",
      message:
        "Deleting this takes the right to delete in its space, which your role there does not give. Nothing was deleted.",
    });
  return runWithApprovedAct(act, run);
}
