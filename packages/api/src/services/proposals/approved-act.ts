import { SPACE_MANAGE_ROLES } from "@synap-core/types/workspaces";
import { TRPCError } from "@trpc/server";
import {
  and,
  db,
  eq,
  inArray,
  ne,
  personOfOwner,
  runWithApprovedAct,
  verifyPermission,
} from "@synap/database";
import { users, workspaceMembers } from "@synap/database/schema";
import { requiredPermissionFor } from "@synap/governance-policy";

/** The acts on a record: approving one replays its door as the approver. */
const RECORD_TARGETS = ["entity", "facet", "relation"];
/**
 * The other acts approved the same way, as `subject/action`. The one door that
 * files `view/update` finds the view by its owner, so a yes to one's own request
 * reaches one's own view only. A door that files one for a colleague's view must
 * say who may decide it first.
 */
const MORE_ACTS = ["view/update", "relation_def/create"];
/** These two replay no door: their executors ask their own rule. */
const OWN_RULE = ["merge", "purge"];

interface AskedAct {
  sessionId: string | null;
  targetType: string;
  targetId: string;
  proposalType?: string | null;
  workspaceId: string | null;
  agentUserId?: string | null;
  proposedByUserId?: string | null;
  data: unknown;
}

/** Did `userId` ask for this, themselves or through their own agent? */
async function askedBy(proposal: AskedAct, userId: string): Promise<boolean> {
  const data = proposal.data as Record<string, unknown> | null;
  if (data?.sourceId === userId || proposal.proposedByUserId === userId)
    return true;
  return (
    !!proposal.agentUserId &&
    (await personOfOwner(db, proposal.agentUserId)) === userId
  );
}

/**
 * Who else can really decide this request, by name: the owners and admins of
 * the space the review ladder admits. Null when it admits none of them. Four
 * are asked at most; with more there, nobody is named.
 */
async function othersWhoDecide(
  proposal: AskedAct & { workspaceId: string },
  userId: string
): Promise<string | null> {
  const people = await db
    .select({ id: users.id, name: users.name })
    .from(workspaceMembers)
    .innerJoin(users, eq(users.id, workspaceMembers.userId))
    .where(
      and(
        eq(workspaceMembers.workspaceId, proposal.workspaceId),
        inArray(workspaceMembers.role, [...SPACE_MANAGE_ROLES]),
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
    : "another owner or admin of this space";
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
    !(
      RECORD_TARGETS.includes(proposal.targetType) ||
      MORE_ACTS.includes(`${proposal.targetType}/${action}`)
    ) ||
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
