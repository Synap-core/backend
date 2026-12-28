/**
 * A PROJECT SEAT IS WRITTEN WITH ITS FACT.
 *
 * `ProjectMemberRepository.add` appends a repository echo of another type
 * (`projectMembers.add.completed`), which no catalogue knows and no reactor
 * hears. The seat's own fact, `projectMember.create.completed`, was only a
 * log line (`auditLog`) written beside it: an automation on "a person was
 * added to a project", a webhook and the search never heard it.
 *
 * Now the seat and the fact are saved in ONE transaction (`oweEvent`,
 * `delivery: "full"`), the echo held to the commit, then the log row is
 * written under the fact's id and time (so the delivery adopts it: ONE
 * `events` row of this type) and the fact is delivered. A seat that fails
 * (the unique index of a racing redeem) owes and logs nothing.
 *
 * Three doors seat a person: a share link's redeem, a project invite's
 * acceptance and `relations.grantAccess`.
 */
import { getDb, ProjectMemberRepository } from "@synap/database";
import { dispatchOwed, oweEvent } from "@synap/events";
import { auditLog } from "../utils/audit-log.js";
import { commitEntityWrite } from "./entities/entity-fact.js";

type AddMemberInput = Parameters<ProjectMemberRepository["add"]>[0];

export async function addProjectMemberOwing(args: {
  member: AddMemberInput;
  /** The person acting: the fact's and the log row's user. */
  actingUserId: string;
  /** The project's space: the fact's lens. */
  workspaceId: string | null;
  /** What the log row says beside the seat (the invite, the link, the anchor). */
  auditData: Record<string, unknown>;
}): Promise<Awaited<ReturnType<ProjectMemberRepository["add"]>>> {
  const database = await getDb();
  const committed = await commitEntityWrite(database, async (tx, events) => {
    const row = await new ProjectMemberRepository(tx, events).add(
      args.member,
      args.actingUserId
    );
    const owed = await oweEvent(tx, {
      subjectType: "projectMember",
      action: "create",
      subjectId: row.id,
      userId: args.actingUserId,
      workspaceId: args.workspaceId,
      data: {
        projectId: args.member.projectId,
        userId: args.member.userId,
        role: args.member.role,
        memberId: row.id,
      },
      delivery: "full",
    });
    return { row, owed };
  });
  await committed.afterCommit();
  const { row, owed } = committed.result;
  // The log row IS the fact's one events row (same type, the owed id).
  await auditLog({
    subjectType: "projectMember",
    action: "create",
    phase: "completed",
    subjectId: row.id,
    userId: args.actingUserId,
    workspaceId: args.workspaceId,
    data: args.auditData,
    id: owed.id,
    timestamp: owed.at,
  });
  await dispatchOwed(owed);
  return row;
}
