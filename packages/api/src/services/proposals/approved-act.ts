import { TRPCError } from "@trpc/server";
import {
  and,
  db,
  eq,
  inArray,
  ne,
  or,
  personOfOwner,
  runWithApprovedAct,
  teamRoleAllows,
} from "@synap/database";
import { users, workspaceMembers, workspaces } from "@synap/database/schema";
import { readersOf } from "@synap/database/channel-visibility";
import { requiredPermissionFor } from "@synap/governance-policy";
import type { RoleWriteTold } from "../../utils/team-role-write-check.js";
import { podAdminRolesOf } from "../../utils/workspace-role.js";
import { approvalPolicyOf, approverSeatRoles } from "./who-may-approve.js";
import { ACT_OF_PERMISSION } from "@synap-core/types/grants";

/** The acts on a record: approving one replays its door as the approver. */
const RECORD_TARGETS = ["entity", "facet", "relation"];
/**
 * What a person says yes to ALONE, whatever their role in the space answers for
 * changing things: what is their own (their sessions, their AI, their accounts
 * and secrets), a question put to them, a run of something that already exists,
 * and what has a rule of its own (the pod's governance and settings). Anything
 * else a request writes in a shared space is the space's: where their role asks
 * first, somebody else says yes. A kind nobody listed here therefore asks.
 */
const OWN_TO_DECIDE: ReadonlySet<string> = new Set([
  "agent",
  "agent_user",
  "apiKey",
  "app",
  "command",
  "connection",
  "focus_session",
  "governance",
  "message",
  "messaging",
  "observation",
  "personality",
  "pod_hygiene",
  "proactive",
  "secret",
  "settings",
  "trusted_issuer",
  "vault",
]);
/** ...and these, of any kind: a run, an answer, the person's own accounts. */
const RUNS_OR_ANSWERS: ReadonlySet<string> = new Set([
  "add_credential",
  "capability.run",
  "delete_credential",
  "execute",
  "playbook.stage_gate",
  "provider.action",
  "run",
  "update_credential",
]);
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

/** Does a role they hold on a project the request touches ask first for it? */
async function asksOnProject(
  proposal: AskedAct,
  userId: string
): Promise<boolean> {
  const { teamRoleWriteDenial } =
    await import("../../utils/team-role-write-check.js");
  const inner = (proposal.data as { data?: unknown } | null)?.data;
  const told: RoleWriteTold = {};
  await teamRoleWriteDenial(
    userId,
    {
      subjectType: proposal.targetType,
      action: proposal.proposalType ?? "",
      workspaceId: proposal.workspaceId,
      data: {
        id: proposal.targetId,
        ...(inner && typeof inner === "object" ? inner : {}),
      },
    },
    undefined,
    told
  );
  return !!told.asksFirst;
}

/**
 * Is a yes of `userId` to this request, which they or their AI asked for, only
 * their own opinion? In a space they share, where their role asks first for
 * changing things and they could not do this directly.
 */
async function needsSomebodyElse(
  proposal: AskedAct,
  workspaceId: string,
  userId: string
): Promise<boolean> {
  if (
    OWN_TO_DECIDE.has(proposal.targetType) ||
    RUNS_OR_ANSWERS.has(proposal.proposalType ?? "")
  )
    return false;
  if (!(await askedBy(proposal, userId))) return false;
  const own = await teamRoleAllows({
    db,
    userId,
    workspaceId,
    act: "record.change",
  });
  // With no seat in the space, the review ladder alone said they may.
  if (!own.role) return false;
  if (own.allowed && !(await asksOnProject(proposal, userId))) return false;
  // Alone in the space, there is nobody else to ask.
  const others = (await readersOf(db, { space: workspaceId })).filter(
    (id) => id !== userId
  );
  if (others.length === 0) return false;
  // A document they may edit directly, through a project, is theirs to edit.
  if (
    proposal.targetType === "document" &&
    proposal.proposalType !== "create"
  ) {
    const { resolveDocumentRoomAccess } =
      await import("../../utils/document-edit-access.js");
    if ((await resolveDocumentRoomAccess(userId, proposal.targetId)) === "edit")
      return false;
  }
  return true;
}

/** The refusal of a yes that is not enough: what stays open, and for whom. */
async function staysOpen(
  proposal: AskedAct,
  workspaceId: string,
  userId: string,
  isMember: boolean
): Promise<TRPCError> {
  // People are named to a member of the space only: whoever asked may have
  // left it since.
  const others = isMember
    ? await othersWhoDecide({ ...proposal, workspaceId }, userId)
    : null;
  const nothing = "Nothing was changed: the request stays open";
  return new TRPCError({
    code: "FORBIDDEN",
    message: !isMember
      ? `${nothing} for somebody who may decide it.`
      : `You asked for this yourself, and your role here does not let you do it alone. ${
          others
            ? `${nothing} for ${others} to decide.`
            : `${nothing}, but nobody else can decide it as it stands. Somebody whose role allows it can do it directly.`
        }`,
  });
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
  if (!action || !proposal.workspaceId || OWN_RULE.includes(action))
    return run();
  if (!RECORD_TARGETS.includes(proposal.targetType)) {
    if (await needsSomebodyElse(proposal, proposal.workspaceId, userId))
      throw await staysOpen(proposal, proposal.workspaceId, userId, true);
    return run();
  }

  let own = await teamRoleAllows({
    db,
    userId,
    workspaceId: proposal.workspaceId,
    // A pack holds updates.
    act: ACT_OF_PERMISSION[
      requiredPermissionFor(action === "update_pack" ? "update" : action)
    ],
  });
  // Their role on the record's project may ask first where the space's goes
  // ahead: the stricter answer holds, as at the gate.
  if (own.allowed && (await askedBy(proposal, userId))) {
    if (await asksOnProject(proposal, userId)) own = { ...own, allowed: false };
  }
  // The record's owner decides by their own right, with no seat in the
  // request's space: the act replays outside it (`approverSeat`), and the door
  // that applies it asks what they may do themselves.
  if (!own.allowed) {
    const { decidesAsRecordOwner } = await import("./record-gate.js");
    if (await decidesAsRecordOwner(proposal, userId)) return run();
  }
  if (!own.allowed && (await askedBy(proposal, userId))) {
    throw await staysOpen(proposal, proposal.workspaceId, userId, !!own.role);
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
