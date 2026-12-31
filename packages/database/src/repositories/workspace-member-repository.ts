/**
 * Workspace Member Repository
 *
 * Handles workspace membership with event emission
 */

import type { EventRepository } from "./event-repository.js";
import { workspaceMembers, invites } from "../schema/index.js";
import { eq, and } from "drizzle-orm";
import { pauseAutomationsOfRemovedMember } from "../utils/automation-owner-access.js";
import { mirrorPodRoleFromSpace } from "../utils/pod-role.js";
import { newSpaceSeat, seatRoleWrite } from "../utils/seat-role-write.js";
import { handOverNamedSpaces } from "../utils/space-owner.js";

export interface AddMemberInput {
  workspaceId: string;
  userId: string;
  role: "owner" | "editor" | "viewer";
  /** From an invite nobody chose a role for: the seat is not chosen either. */
  unchosen?: boolean;
  inviteId?: string;
}

export interface RemoveMemberInput {
  workspaceId: string;
  userId: string;
}

export interface UpdateRoleInput {
  workspaceId: string;
  userId: string;
  newRole: "owner" | "editor" | "viewer";
}

export type WorkspaceMemberRow = typeof workspaceMembers.$inferSelect;

export class WorkspaceMemberRepository {
  constructor(
    private db: any,
    private eventRepo: EventRepository
  ) {}

  async add(
    input: AddMemberInput,
    actingUserId: string
  ): Promise<WorkspaceMemberRow> {
    const [member] = await this.db
      .insert(workspaceMembers)
      .values({
        workspaceId: input.workspaceId,
        userId: input.userId,
        ...newSpaceSeat(input.role),
        ...(input.unchosen ? { teamRoleId: null } : {}),
      })
      .returning();

    // A seat in the pod-admin space is the pod role: the record follows it
    // (R3 W1 dual-write; a no-op for every other space).
    await mirrorPodRoleFromSpace(this.db, input);

    // Delete invite if provided
    if (input.inviteId) {
      await this.db.delete(invites).where(eq(invites.id, input.inviteId));
    }

    await this.eventRepo.append({
      id: crypto.randomUUID(),
      version: "v1",
      type: "workspaceMembers.add.completed",
      subjectId: member.id,
      subjectType: "workspaceMember",
      userId: actingUserId,
      source: "api",
      timestamp: new Date(),
      data: {
        workspaceId: input.workspaceId,
        userId: input.userId,
        role: input.role,
        memberId: member.id,
      },
      metadata: {},
    });

    return member;
  }

  async remove(input: RemoveMemberInput, actingUserId: string): Promise<void> {
    // Agents hold no seat: an agent acting for this person loses the space
    // with the person's membership, because it acts through it.
    // The space stops naming them its owner with the seat, in one
    // transaction: the name alone would let them back in.
    await this.db.transaction(async (tx: any) => {
      await tx
        .delete(workspaceMembers)
        .where(
          and(
            eq(workspaceMembers.workspaceId, input.workspaceId),
            eq(workspaceMembers.userId, input.userId)
          )
        );
      await handOverNamedSpaces(tx, input);
    });

    // Leaving the pod-admin space ends the pod role (R3 W1 dual-write).
    await mirrorPodRoleFromSpace(this.db, input);

    // Offboarding offboards (audit F9): what ran for this person in the space
    // (their automations, and their agents') stops with their membership.
    await pauseAutomationsOfRemovedMember(this.db, input);

    await this.eventRepo.append({
      id: crypto.randomUUID(),
      version: "v1",
      type: "workspaceMembers.remove.completed",
      subjectId: input.userId,
      subjectType: "workspaceMember",
      userId: actingUserId,
      source: "api",
      timestamp: new Date(),
      data: { workspaceId: input.workspaceId, userId: input.userId },
      metadata: {},
    });
  }

  async updateRole(
    input: UpdateRoleInput,
    actingUserId: string
  ): Promise<WorkspaceMemberRow> {
    const member: WorkspaceMemberRow = await this.db.transaction(
      async (tx: any) => {
        const [row] = await tx
          .update(workspaceMembers)
          // Giving a member role is giving its default row, chosen here
          // (`seatRoleWrite`).
          .set(seatRoleWrite(workspaceMembers, input.newRole, null))
          .where(
            and(
              eq(workspaceMembers.workspaceId, input.workspaceId),
              eq(workspaceMembers.userId, input.userId)
            )
          )
          .returning();
        // A demoted owner is no longer the owner the space names.
        if (input.newRole !== "owner") await handOverNamedSpaces(tx, input);
        return row;
      }
    );

    // A role in the pod-admin space is the pod role (R3 W1 dual-write).
    await mirrorPodRoleFromSpace(this.db, input);

    await this.eventRepo.append({
      id: crypto.randomUUID(),
      version: "v1",
      type: "workspaceMembers.updateRole.completed",
      subjectId: member.id,
      subjectType: "workspaceMember",
      userId: actingUserId,
      source: "api",
      timestamp: new Date(),
      data: {
        workspaceId: input.workspaceId,
        userId: input.userId,
        newRole: input.newRole,
        memberId: member.id,
      },
      metadata: {},
    });

    return member;
  }
}
