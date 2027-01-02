/**
 * Workspaces router — membership + invitation clusters (workspace-scoped
 * invites, pod invites, and the CP-invite public procedures). Extracted
 * verbatim from `workspaces.ts` during router-decomposition Wave 6 — no
 * logic changed. Composed back into `workspacesRouter` by the barrel so the
 * generated `workspaces:` type stays byte-identical.
 */

import { doorMeta } from "../../access/door-rule.js";
import { z } from "zod";
import {
  podAdminProcedure,
  protectedProcedure,
  publicProcedure,
  credentialProcedure,
} from "../../trpc.js";
import {
  db,
  eq,
  and,
  desc,
  inArray,
  or,
  gt,
  isNull,
  notInArray,
  READ_ONLY_INVITE_TYPES,
  isReadOnlyInviteType,
  workspaces,
  workspaceMembers,
  invites,
  getDb,
  eventRepository,
  WorkspaceMemberRepository,
  drizzleSql,
  users,
  ensureTeamPersonForMember,
  detachTeamMemberFacet,
  backfillTeamPersonBridge as runBackfillTeamPersonBridge,
  notAnAppAgent,
  readIdentityKeepers,
  podMembers,
  livePodMemberWhere,
  readPodUserAccess,
  hasActivePodAccess,
  handOverNamedSpaces,
  apiKeys,
  projects,
  readPodManagedMark,
  getWorkspaceMembership,
} from "@synap/database";
import { revokeApiKeys } from "@synap/database/api-key-revocation";
import {
  agentsOfPerson,
  keysOfAgentsOf,
  removeAgentsOfPerson,
} from "../../services/agents-of-person.js";
import { announceAccessLost } from "../../utils/domain-event-bridge.js";
import { revokeAllPersonDevices } from "@synap/database/person-devices";
import { TRPCError } from "@trpc/server";
import { checkPermissionOrPropose } from "../../utils/permission-check.js";
import {
  assertMayAddPeople,
  assertMayGiveOwnerSeat,
  assertMayManageMember,
  assertPodOwnerForPodAdminSpace,
  getPodAdminRole,
  isLastOwner,
  isPodAdmin,
  materializePodAdminsIntoWorkspace,
  mayActOnMember,
  podRankOf,
} from "../../utils/workspace-role.js";
import { POD_ADMIN_SYSTEM_SLUG } from "@synap-core/types/console";
import { auditLog } from "../../utils/audit-log.js";
import {
  acceptInviteFor,
  isOwnershipInvite,
  seatsOfPodInvite,
} from "./accept-invite-for.js";
import {
  endPendingInvitesOf,
  tellCpInvitesEnded,
  type EndedInvite,
} from "./end-pending-invites.js";
import {
  assertMayInviteInto,
  assertMayRenewInviteInto,
  listInviteSpaces,
  roleOfSeats,
} from "./invite-spaces.js";
import { checkHubRateLimit } from "../../utils/hub-protocol-rate-limit.js";
import { isKnownInviteType } from "./invite-type.js";
import { assertAnchorAdmin } from "../../services/sharing/anchor-admin.js";
import {
  assertMayManagePageInvite,
  endPageInvite,
  readPageInviteSubject,
  revokePageSharesOf,
} from "../../services/sharing/page-share-rows.js";
import { readPersonInviteSubject } from "../../services/sharing/share-service.js";
import {
  findInviteByToken,
  inviteTokenColumns,
  inviteTokenDigest,
  newInviteToken,
  newLinkColumns,
} from "./invite-token.js";
import { disconnectAllUserConnections } from "../../services/capabilities/capability-nango-sync.js";
import { endIdentitySessions } from "../../services/kratos-sessions.js";
import { revokePersonAppRefreshTokens } from "../oauth/refresh.js";
import { kratosAdmin } from "@synap/auth";
import {
  ensureAgentThread,
  ensureWorkspaceGroupChannel,
  ensureProactiveFeedChannel,
  getAgentIdBySlug,
} from "../../utils/personal-channel.js";
import {
  askCpInviteAccountStatus,
  emailAnswer,
  emailInvite,
  INVITE_TTL_MS,
  logger,
  notifyCpInviteSync,
  notifyCpInviteLifecycle,
  type CpInviteEmailResult,
} from "./helpers.js";

/**
 * What a list of pending invites carries: never the link (decision B2: a
 * link is shown once, at creation; its token is kept only as a digest).
 */
const INVITE_LIST_COLUMNS = {
  token: false,
  tokenDigest: false,
  earlierTokenDigests: false,
} as const;

/**
 * Ask the CP to email an invite and record it there; KEEP the email's answer:
 * the inviter must learn when the email did not go (a refusal is not "sent").
 * A pod with no Control Plane sends nothing: the link must be copied.
 */
async function deliverInvite(args: {
  type: "workspace" | "pod";
  email: string;
  role: string;
  token: string;
  workspaceId: string | null;
  workspaceName: string | null;
  invitedBy: string;
  expiresAt: Date;
}): Promise<CpInviteEmailResult> {
  // The one body builder (`emailInvite`), shared with the share door's
  // person invite: never a refusal read as "sent".
  const email = await emailInvite({
    type: args.type,
    email: args.email,
    role: args.role,
    inviteToken: args.token,
    inviterUserId: args.invitedBy,
    workspaceName: args.workspaceName,
  });

  void notifyCpInviteSync({
    type: args.type,
    inviteToken: args.token,
    email: args.email,
    role: args.role,
    workspaceId: args.workspaceId,
    workspaceName: args.workspaceName,
    invitedByUserId: args.invitedBy,
    expiresAt: args.expiresAt,
  });
  return email;
}

/**
 * Materialize the pod's admins into every live pod-visible space
 * (`materializePodAdminsIntoWorkspace`, idempotent and owner-first), so a newly
 * made pod admin's write reaches the shared spaces. Best-effort: a failure
 * grants LESS, never more (the 0217 backfill / next trigger reconciles).
 */
async function materializePodAdminsIntoPodVisibleSpaces(
  context: Record<string, unknown>
): Promise<void> {
  try {
    // JUSTIFIED KEEP of the bare pod-visible literal (Sites W2): this is
    // not a caller-scoped READ, it enumerates EVERY pod-visible workspace
    // to materialize pod admins into it, after the caller was already
    // proven allowed to change pod admins. No floor applies.
    const podVisible = await db.query.workspaces.findMany({
      where: drizzleSql`${workspaces.settings}->>'workspaceVisibility' IN ('pod_visible', 'pod_joinable')`,
      columns: { id: true, archivedAt: true },
    });
    for (const w of podVisible) {
      if (w.archivedAt != null) continue;
      await materializePodAdminsIntoWorkspace(w.id);
    }
  } catch (err) {
    logger.warn(
      { err, ...context },
      "Failed to materialize pod admins into pod-visible workspaces (non-fatal)"
    );
  }
}

/** The live ownership invite ("Change the owner"), or undefined. */
async function findPendingOwnershipInvite(conn: Pick<typeof db, "query"> = db) {
  return conn.query.invites.findFirst({
    where: and(
      eq(invites.type, "pod"),
      eq(invites.role, "owner"),
      gt(invites.expiresAt, new Date())
    ),
    columns: INVITE_LIST_COLUMNS,
    orderBy: [desc(invites.createdAt)],
  });
}

/** Who may revoke an invite, or mint a new link for it: one rule for both. */
async function assertCanManageInvite(
  invite: typeof invites.$inferSelect,
  userId: string
): Promise<void> {
  if (isOwnershipInvite(invite)) {
    // "Change the owner" is the owner's alone: an admin neither cancels nor
    // re-sends it (founder, 15 Dec 2026).
    if ((await getPodAdminRole(userId)) !== "owner") {
      throw new TRPCError({
        code: "FORBIDDEN",
        message: "Only the pod's owner can manage a change of owner.",
      });
    }
    return;
  }
  if (invite.type === "page") {
    await assertMayManagePageInvite(invite, userId);
  } else if (invite.type === "project") {
    // A person invite is the share door's: whoever administers its anchor
    // (the people who may share into it, `assertAnchorAdmin`).
    const [anchor] = invite.projectId
      ? await db
          .select({
            workspaceId: projects.workspaceId,
            userId: projects.userId,
          })
          .from(projects)
          .where(eq(projects.id, invite.projectId))
          .limit(1)
      : [];
    if (!anchor) {
      throw new TRPCError({ code: "NOT_FOUND", message: "Invite not found" });
    }
    await assertAnchorAdmin(db, userId, anchor);
  } else if (invite.type === "workspace" && invite.workspaceId) {
    const membership = await db.query.workspaceMembers.findFirst({
      where: and(
        eq(workspaceMembers.workspaceId, invite.workspaceId),
        eq(workspaceMembers.userId, userId)
      ),
    });
    if (!membership || !["owner", "admin"].includes(membership.role)) {
      throw new TRPCError({
        code: "FORBIDDEN",
        message: "Only owners/admins can manage invites",
      });
    }
  } else if (!(await isPodAdmin(userId))) {
    // A pod invite is a POD owner's or admin's, the same people who may
    // create one (`createInvite`): owning an ordinary space is not enough.
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "Only pod owners and admins can manage pod invites",
    });
  }
}

export const inviteProcedures = {
  /**
   * Add member to workspace
   */
  addMember: credentialProcedure
    .meta(
      doorMeta({
        class: "governed",
        act: "space.manage",
        target: { on: "space", field: "workspaceId" },
      })
    )
    .input(
      z.object({
        workspaceId: z.string().uuid(),
        userId: z.string(),
        role: z.enum(["owner", "editor", "viewer"]),
      })
    )
    .mutation(async ({ input, ctx }) => {
      // 1. Permission check
      const perm = await checkPermissionOrPropose({
        userId: ctx.userId,
        workspaceId: input.workspaceId,
        subjectType: "workspaceMember",
        action: "add",
        data: {
          workspaceId: input.workspaceId,
          targetUserId: input.userId,
          role: input.role,
        },
      });

      if ("denied" in perm && perm.denied) {
        throw new TRPCError({ code: "FORBIDDEN", message: perm.reason });
      }
      if ("granted" in perm && !perm.granted) {
        return {
          status: "proposed" as const,
          proposalId: perm.proposalId,
          message: "Member addition requires approval.",
        };
      }

      await assertMayAddPeople({
        actorId: ctx.userId,
        workspaceId: input.workspaceId,
      });
      // The pod-admin space: only its owner adds anyone there, and never a
      // second owner (ownership moves only with `changeOwner`; 0528 refuses
      // the row anyway).
      await assertPodOwnerForPodAdminSpace({
        actorId: ctx.userId,
        workspaceId: input.workspaceId,
      });
      if (input.role === "owner") {
        await assertMayGiveOwnerSeat({
          actorId: ctx.userId,
          workspaceId: input.workspaceId,
        });
        const ws = await db.query.workspaces.findFirst({
          where: eq(workspaces.id, input.workspaceId),
          columns: { systemSlug: true },
        });
        if (ws?.systemSlug === POD_ADMIN_SYSTEM_SLUG) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message:
              "A pod has one owner. Use Change the owner to hand the pod over.",
          });
        }
      }

      // 2. Direct DB operation
      const dbConn = await getDb();
      // Shared singleton — a fresh EventRepository has no registered hooks, so
      // its emitCompleted() append would silently never reach the
      // realtime/materialization/sync hooks.
      const eventRepo = eventRepository;
      const memberRepo = new WorkspaceMemberRepository(dbConn, eventRepo);

      const member = await memberRepo.add(
        {
          workspaceId: input.workspaceId,
          userId: input.userId,
          role: input.role,
        },
        ctx.userId
      );

      // Team roster → person bridge (best-effort; never blocks membership)
      void ensureTeamPersonForMember(dbConn, {
        memberUserId: input.userId,
        workspaceId: input.workspaceId,
        ownerUserId: ctx.userId,
      }).catch((err) => {
        logger.warn(
          { err, memberUserId: input.userId, workspaceId: input.workspaceId },
          "Failed to ensure team person for member"
        );
      });

      // 3. Audit log
      auditLog({
        subjectType: "workspaceMember",
        action: "add",
        phase: "completed",
        subjectId: member.id,
        userId: ctx.userId,
        workspaceId: input.workspaceId,
        data: {
          workspaceId: input.workspaceId,
          targetUserId: input.userId,
          role: input.role,
          memberId: member.id,
        },
      });

      // 4. Auto-provision per-agent thread + workspace group + proactive feed for new member (idempotent)
      getAgentIdBySlug("orchestrator")
        .then(async (orchestratorId) => {
          if (orchestratorId) {
            await ensureAgentThread(input.userId, orchestratorId);
          }
        })
        .catch((err) => {
          logger.warn(
            { err },
            "Failed to provision orchestrator thread on workspace join"
          );
        });
      ensureWorkspaceGroupChannel(input.userId, input.workspaceId).catch(
        (err) => {
          logger.warn(
            { err },
            "Failed to provision workspace group channel on workspace join"
          );
        }
      );
      ensureProactiveFeedChannel(input.userId, input.workspaceId).catch(
        (err) => {
          logger.warn(
            { err },
            "Failed to provision proactive feed channel on workspace join"
          );
        }
      );

      return {
        status: "added" as const,
        memberId: member.id,
        message: "Member added successfully.",
      };
    }),

  /**
   * List workspace members
   */
  listMembers: protectedProcedure
    .input(z.object({ workspaceId: z.string().uuid() }))
    .query(async ({ input, ctx }) => {
      // Check user has access to workspace
      const membership = await db.query.workspaceMembers.findFirst({
        where: and(
          eq(workspaceMembers.workspaceId, input.workspaceId),
          eq(workspaceMembers.userId, ctx.userId)
        ),
      });

      if (!membership) {
        throw new TRPCError({ code: "FORBIDDEN", message: "Access denied" });
      }

      return await db.query.workspaceMembers.findMany({
        // An app's own agent holds a membership (its approved reach) but is
        // shown only as its app, never as a member.
        where: and(
          eq(workspaceMembers.workspaceId, input.workspaceId),
          notAnAppAgent(workspaceMembers.userId)
        ),
        orderBy: [desc(workspaceMembers.joinedAt)],
        // Named one by one: what a member list shows of a person, so a new
        // column of `users` never reaches the others by existing.
        columns: {
          id: true,
          workspaceId: true,
          userId: true,
          role: true,
          joinedAt: true,
          // An id; the shared hooks' member type requires it.
          invitedBy: true,
        },
        with: {
          user: {
            columns: {
              id: true,
              name: true,
              email: true,
              avatarUrl: true,
              // A list tells people from agents by these two.
              userType: true,
              agentType: true,
            },
          },
        },
      });
    }),

  /**
   * Remove member from workspace
   */
  removeMember: protectedProcedure
    .meta(
      doorMeta({
        class: "governed",
        act: "space.manage",
        target: { on: "space", field: "workspaceId" },
      })
    )
    .input(
      z.object({
        workspaceId: z.string().uuid(),
        userId: z.string(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      // 1. Permission check
      const perm = await checkPermissionOrPropose({
        userId: ctx.userId,
        workspaceId: input.workspaceId,
        subjectType: "workspaceMember",
        action: "remove",
        data: {
          workspaceId: input.workspaceId,
          targetUserId: input.userId,
        },
      });

      if ("denied" in perm && perm.denied) {
        throw new TRPCError({ code: "FORBIDDEN", message: perm.reason });
      }
      if ("granted" in perm && !perm.granted) {
        return {
          status: "proposed" as const,
          proposalId: perm.proposalId,
          message: "Member removal requires approval.",
        };
      }

      // Owner protection: the governance gate asks only `write` of a person,
      // so the door itself requires a manager the target does not outrank,
      // and keeps the last owner (a proposal's replay checks its approver).
      await assertMayManageMember({
        actorId: ctx.userId,
        workspaceId: input.workspaceId,
        targetUserId: input.userId,
        newRole: null,
      });
      // In the pod-admin space, removing a member removes a pod admin: the
      // owner's call alone.
      await assertPodOwnerForPodAdminSpace({
        actorId: ctx.userId,
        workspaceId: input.workspaceId,
      });

      // 2. Direct DB operation
      const dbConn = await getDb();
      // Shared singleton — a fresh EventRepository has no registered hooks, so
      // its emitCompleted() append would silently never reach the
      // realtime/materialization/sync hooks.
      const eventRepo = eventRepository;
      const memberRepo = new WorkspaceMemberRepository(dbConn, eventRepo);

      // The invites to this space still waiting for them end with the seat.
      let endedInvites: EndedInvite[] = [];
      await memberRepo.remove(
        {
          workspaceId: input.workspaceId,
          userId: input.userId,
        },
        ctx.userId,
        async (tx) => {
          endedInvites = await endPendingInvitesOf(tx, {
            userId: input.userId,
            from: { workspaceId: input.workspaceId },
          });
        }
      );
      tellCpInvitesEnded(endedInvites, ctx.userId);

      // That was their last place on the pod: the pages sent to them end too.
      if (!hasActivePodAccess(await readPodUserAccess(input.userId, db))) {
        await revokePageSharesOf(input.userId, ctx.userId);
      }

      // Team roster → person bridge: soft-detach team-member facet (best-effort)
      void detachTeamMemberFacet(dbConn, {
        memberUserId: input.userId,
        workspaceId: input.workspaceId,
        ownerUserId: ctx.userId,
      }).catch((err) => {
        logger.warn(
          {
            err,
            memberUserId: input.userId,
            workspaceId: input.workspaceId,
          },
          "Failed to detach team-member facet on member remove"
        );
      });

      // 3. Audit log
      auditLog({
        subjectType: "workspaceMember",
        action: "remove",
        phase: "completed",
        subjectId: `${input.workspaceId}-${input.userId}`,
        userId: ctx.userId,
        workspaceId: input.workspaceId,
        data: {
          workspaceId: input.workspaceId,
          targetUserId: input.userId,
          endedInviteIds: endedInvites.map((invite) => invite.id),
        },
      });

      return {
        status: "removed" as const,
        message: "Member removed successfully.",
      };
    }),

  /**
   * Backfill person entities + team-member facets for all human workspace members.
   * Owner/admin only. Idempotent (ensureTeamPersonForMember is safe to re-run).
   */
  backfillTeamPersonBridge: protectedProcedure
    .input(z.object({ workspaceId: z.string().uuid() }))
    .mutation(async ({ input, ctx }) => {
      const membership = await db.query.workspaceMembers.findFirst({
        where: and(
          eq(workspaceMembers.workspaceId, input.workspaceId),
          eq(workspaceMembers.userId, ctx.userId)
        ),
        columns: { role: true },
      });

      if (
        !membership ||
        (membership.role !== "owner" && membership.role !== "admin")
      ) {
        throw new TRPCError({
          code: "FORBIDDEN",
          message:
            "Backfilling the team-person bridge requires owner or admin access.",
        });
      }

      const dbConn = await getDb();
      return runBackfillTeamPersonBridge(dbConn, {
        workspaceId: input.workspaceId,
        ownerUserId: ctx.userId,
      });
    }),

  /**
   * Update member role
   */
  updateMemberRole: credentialProcedure
    .meta(
      doorMeta({
        class: "governed",
        act: "space.manage",
        target: { on: "space", field: "workspaceId" },
      })
    )
    .input(
      z.object({
        workspaceId: z.string().uuid(),
        userId: z.string(),
        role: z.enum(["admin", "editor", "viewer"]),
      })
    )
    .mutation(async ({ input, ctx }) => {
      // 1. Permission check
      const perm = await checkPermissionOrPropose({
        userId: ctx.userId,
        workspaceId: input.workspaceId,
        subjectType: "workspaceMember",
        action: "updateRole",
        data: {
          workspaceId: input.workspaceId,
          targetUserId: input.userId,
          newRole: input.role,
        },
      });

      if ("denied" in perm && perm.denied) {
        throw new TRPCError({ code: "FORBIDDEN", message: perm.reason });
      }
      if ("granted" in perm && !perm.granted) {
        return {
          status: "proposed" as const,
          proposalId: perm.proposalId,
          message: "Role update requires approval.",
        };
      }

      // Owner protection, as in `removeMember`.
      await assertMayManageMember({
        actorId: ctx.userId,
        workspaceId: input.workspaceId,
        targetUserId: input.userId,
        newRole: input.role,
      });
      // A role in the pod-admin space grants or removes pod admin: the
      // owner's call alone (admins keep their rights in every other space).
      await assertPodOwnerForPodAdminSpace({
        actorId: ctx.userId,
        workspaceId: input.workspaceId,
      });

      // 2. Direct DB operation
      const dbConn = await getDb();
      // Shared singleton — a fresh EventRepository has no registered hooks, so
      // its emitCompleted() append would silently never reach the
      // realtime/materialization/sync hooks.
      const eventRepo = eventRepository;
      const memberRepo = new WorkspaceMemberRepository(dbConn, eventRepo);

      const member = await memberRepo.updateRole(
        {
          workspaceId: input.workspaceId,
          userId: input.userId,
          newRole: input.role as "owner" | "editor" | "viewer",
        },
        ctx.userId
      );

      // 3. Audit log
      auditLog({
        subjectType: "workspaceMember",
        action: "updateRole",
        phase: "completed",
        subjectId: member.id,
        userId: ctx.userId,
        workspaceId: input.workspaceId,
        data: {
          workspaceId: input.workspaceId,
          targetUserId: input.userId,
          newRole: input.role,
          memberId: member.id,
        },
      });

      // 4. If this promotion made the target a pod admin (admin of the
      // `pod-admin` system workspace), materialize them into every EXISTING
      // pod_visible/pod_joinable workspace so their admin write reaches shared
      // surfaces. The materialization is idempotent + owner-first — re-running
      // for every pod-visible workspace adds only the newly-promoted admin (all
      // existing pod-admin rows no-op). GATED to the pod-admin workspace + admin
      // role; best-effort/non-fatal (fail-closed: a failure grants LESS, never
      // more — the 0217 backfill / next trigger reconciles).
      if (input.role === "admin") {
        const ws = await db.query.workspaces.findFirst({
          where: eq(workspaces.id, input.workspaceId),
          columns: { systemSlug: true },
        });
        if (ws?.systemSlug === POD_ADMIN_SYSTEM_SLUG) {
          await materializePodAdminsIntoPodVisibleSpaces({
            workspaceId: input.workspaceId,
            userId: input.userId,
          });
        }
      }

      return {
        status: "updated" as const,
        message: "Member role updated successfully.",
      };
    }),

  /**
   * Create an invite (workspace or pod-level).
   * - type='workspace': requires workspaceId, adds invitee to that workspace only.
   * - type='pod': no workspaceId required; on accept the invitee joins the pod
   *   and the spaces open to it (`podInviteSpaces`), never a members-only one.
   */
  createInvite: credentialProcedure
    .input(
      z.discriminatedUnion("type", [
        z.object({
          type: z.literal("workspace"),
          workspaceId: z.string().uuid(),
          email: z.string().email(),
          role: z.enum(["admin", "editor", "viewer"]),
        }),
        z.object({
          type: z.literal("pod"),
          email: z.string().email(),
          role: z.enum(["admin", "editor", "viewer"]).default("viewer"),
          /**
           * The spaces this invitation gives, each with its right: these and no
           * other. `role` is then read from the list. Omitted: the spaces open
           * to the pod, with `role`.
           */
          spaces: z
            .array(
              z.object({
                id: z.string().uuid(),
                role: z.enum(["editor", "viewer"]),
              })
            )
            .max(500)
            .refine(
              (seats) => new Set(seats.map((s) => s.id)).size === seats.length,
              "A space is named twice."
            )
            .optional(),
        }),
      ])
    )
    .mutation(async ({ input, ctx }) => {
      if (input.type === "workspace") {
        await assertMayAddPeople({
          actorId: ctx.userId,
          workspaceId: input.workspaceId,
        });
        // An invite into the pod-admin space makes a pod admin once
        // accepted: the owner's call alone, as `addMember` (founder,
        // 15 Dec 2026).
        await assertPodOwnerForPodAdminSpace({
          actorId: ctx.userId,
          workspaceId: input.workspaceId,
        });
      } else {
        // Pod invite — a POD owner or admin only. Owning an ordinary space
        // is not enough: any signed-in person can create one, and a pod invite
        // may carry role admin into every open space, so that gate let a member
        // invite an account they control as an admin.
        if (!(await isPodAdmin(ctx.userId))) {
          throw new TRPCError({
            code: "FORBIDDEN",
            message: "Only pod owners and admins can send pod invites",
          });
        }
        if (input.spaces) await assertMayInviteInto(ctx.userId, input.spaces);
      }
      const spaces = input.type === "pod" ? (input.spaces ?? null) : null;
      const role = spaces ? await roleOfSeats(spaces) : input.role;

      // An existing account for this email is never touched here. Naming an
      // email must not let an inviter delete, or later re-password, an account
      // (an identity with no workspace membership can still be a pod member, a
      // linked Synap account or the author of data). The invitee signs in to
      // accept instead (`/setup/accept-invite` answers 409 for an existing
      // identity).

      const token = newInviteToken();
      const expiresAt = new Date(Date.now() + INVITE_TTL_MS);

      const [invite] = await db
        .insert(invites)
        .values({
          type: input.type,
          workspaceId: input.type === "workspace" ? input.workspaceId : null,
          email: input.email,
          role,
          spaces,
          ...inviteTokenColumns(token),
          invitedBy: ctx.userId,
          expiresAt,
        })
        .returning();

      let workspaceNameForSync: string | null = null;
      if (input.type === "workspace") {
        const ws = await db.query.workspaces.findFirst({
          where: eq(workspaces.id, input.workspaceId),
          columns: { name: true },
        });
        workspaceNameForSync = ws?.name ?? "Synap Workspace";
      }

      const email = await deliverInvite({
        type: input.type,
        email: input.email,
        role,
        token: invite.token,
        workspaceId: input.type === "workspace" ? input.workspaceId : null,
        workspaceName: workspaceNameForSync,
        invitedBy: ctx.userId,
        expiresAt: invite.expiresAt,
      });

      return {
        id: invite.id,
        token: invite.token,
        expiresAt: invite.expiresAt,
        ...emailAnswer(email),
      };
    }),

  /**
   * The spaces the caller may put in a pod invitation (`listInviteSpaces`):
   * what the form offers before it sends one. The gate of sending one (a pod
   * owner or admin). A space only its own people manage is not in it.
   */
  podInviteSpaces: podAdminProcedure.query(({ ctx }) =>
    listInviteSpaces(ctx.userId)
  ),

  /**
   * List invites addressed to the current user email (recipient inbox): the
   * invites to a space or to the pod. A record or a page shared with this
   * person by email (`READ_ONLY_INVITE_TYPES`) is not one: the apps would draw it as "Join this
   * pod"; it reaches the person by its email and link (the population the
   * needs-you space-invite signal reads, `services/signals/space-invites.ts`).
   */
  listMyInvites: protectedProcedure.query(async ({ ctx }) => {
    const me = await db.query.users.findFirst({
      where: eq(users.id, ctx.userId),
      columns: { email: true },
    });
    if (!me?.email) return [];
    return db.query.invites.findMany({
      where: and(
        eq(invites.email, me.email.toLowerCase()),
        notInArray(invites.type, [...READ_ONLY_INVITE_TYPES])
      ),
      // The recipient's own links (the apps accept by token); never a digest.
      columns: { tokenDigest: false, earlierTokenDigests: false },
      with: { workspace: { columns: { name: true } } },
      orderBy: [desc(invites.createdAt)],
    });
  }),

  /**
   * List pending invites. Pass workspaceId to list workspace invites,
   * omit it (or pass type='pod') to list pod invites (pod owners and admins only).
   */
  listInvites: protectedProcedure
    .input(
      z.object({
        type: z.enum(["workspace", "pod"]),
        workspaceId: z.string().uuid().optional(),
      })
    )
    .query(async ({ input, ctx }) => {
      if (input.type === "workspace") {
        if (!input.workspaceId)
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: "workspaceId required for workspace invites",
          });
        const membership = await db.query.workspaceMembers.findFirst({
          where: and(
            eq(workspaceMembers.workspaceId, input.workspaceId),
            eq(workspaceMembers.userId, ctx.userId)
          ),
        });
        if (!membership)
          throw new TRPCError({ code: "FORBIDDEN", message: "Access denied" });

        return db.query.invites.findMany({
          where: and(
            eq(invites.type, "workspace"),
            eq(invites.workspaceId, input.workspaceId),
            gt(invites.expiresAt, new Date())
          ),
          // A link is shown once, at creation (decision B2): a list never
          // carries one; "Copy a new link" is `regenerateInvite`.
          columns: INVITE_LIST_COLUMNS,
          orderBy: [desc(invites.createdAt)],
        });
      } else {
        // Pod invites are a pod owner's or admin's, as in `createInvite`.
        if (!(await isPodAdmin(ctx.userId))) {
          throw new TRPCError({
            code: "FORBIDDEN",
            message: "Only pod owners and admins can see pod invites",
          });
        }

        return db.query.invites.findMany({
          where: and(
            eq(invites.type, "pod"),
            gt(invites.expiresAt, new Date())
          ),
          columns: INVITE_LIST_COLUMNS,
          orderBy: [desc(invites.createdAt)],
        });
      }
    }),

  /**
   * Accept invitation (workspace or pod). Works for both types.
   */
  acceptInvite: protectedProcedure
    .input(z.object({ token: z.string() }))
    .mutation(async ({ input, ctx }) => {
      const invite = await findInviteByToken(input.token);
      if (!invite)
        throw new TRPCError({ code: "NOT_FOUND", message: "Invite not found" });
      if (invite.expiresAt < new Date())
        throw new TRPCError({ code: "BAD_REQUEST", message: "Invite expired" });
      const me = await db.query.users.findFirst({
        where: eq(users.id, ctx.userId),
        columns: { email: true },
      });
      if (
        me?.email &&
        invite.email &&
        me.email.toLowerCase() !== invite.email.toLowerCase()
      ) {
        throw new TRPCError({
          code: "FORBIDDEN",
          message: "This invite is addressed to another email",
        });
      }

      // The one accept door (`accept-invite-for.ts`), shared with the
      // console's "Create account and join" (`/setup/accept-invite`).
      if (invite.type === "workspace" && !invite.workspaceId)
        throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      if (invite.type === "project" && !invite.projectId)
        throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      return acceptInviteFor(invite, { id: ctx.userId, email: me?.email });
    }),

  /**
   * Revoke an invite (workspace or pod).
   */
  revokeInvite: protectedProcedure
    .meta(
      doorMeta({
        class: "person-only",
        target: { on: "row", table: "invites", field: "id" },
      })
    )
    .input(z.object({ id: z.string().uuid() }))
    .mutation(async ({ input, ctx }) => {
      const invite = await db.query.invites.findFirst({
        where: eq(invites.id, input.id),
      });
      if (!invite)
        throw new TRPCError({ code: "NOT_FOUND", message: "Invite not found" });
      await assertCanManageInvite(invite, ctx.userId);

      if (invite.type === "page") await endPageInvite(invite, ctx.userId);
      else await db.delete(invites).where(eq(invites.id, input.id));
      // A person invite (project, page) is pod-local: the CP holds no record.
      if (!isReadOnlyInviteType(invite.type)) {
        void notifyCpInviteLifecycle({
          inviteToken: invite.token,
          event: "revoked",
          actorUserId: ctx.userId,
        });
      }
      return { success: true };
    }),

  /**
   * "Copy a new link" (decision B2): the pod keeps only a digest of a link's
   * token, so an old link cannot be shown again. This mints a new one for the
   * same invite (same person, role and space), gives the invite a fresh 7
   * days, and answers the new token ONCE.
   *
   * The links already sent for a pod or space invite keep working until it is
   * accepted, withdrawn or expired (`newLinkColumns`). An invite to OWN the
   * pod, and a record or page shared by email, keep one link: the new one ends
   * the old one.
   */
  regenerateInvite: credentialProcedure
    .meta(
      doorMeta({
        class: "person-only",
        target: { on: "row", table: "invites", field: "id" },
      })
    )
    .input(z.object({ id: z.string().uuid() }))
    .mutation(async ({ input, ctx }) => {
      const invite = await db.query.invites.findFirst({
        where: eq(invites.id, input.id),
      });
      if (!invite)
        throw new TRPCError({ code: "NOT_FOUND", message: "Invite not found" });
      await assertCanManageInvite(invite, ctx.userId);
      // A link is what gives the spaces: one for a named list is made only for
      // somebody who may give them.
      if (invite.spaces)
        await assertMayRenewInviteInto(ctx.userId, invite.spaces);

      const token = newInviteToken();
      const expiresAt = new Date(Date.now() + INVITE_TTL_MS);
      const keepsEarlierLinks =
        !isReadOnlyInviteType(invite.type) && !isOwnershipInvite(invite);
      // The row is read again under its lock: two new links asked for at once
      // must both end up kept.
      const renewed = await db.transaction(async (tx) => {
        const [current] = await tx
          .select()
          .from(invites)
          .where(eq(invites.id, invite.id))
          .for("update");
        if (!current) return undefined;
        const [row] = await tx
          .update(invites)
          .set({
            ...(keepsEarlierLinks
              ? newLinkColumns(current, token)
              : { ...inviteTokenColumns(token), earlierTokenDigests: null }),
            expiresAt,
          })
          .where(eq(invites.id, invite.id))
          .returning({
            id: invites.id,
            token: invites.token,
            expiresAt: invites.expiresAt,
          });
        return row;
      });
      if (!renewed)
        throw new TRPCError({ code: "NOT_FOUND", message: "Invite not found" });

      // The Control Plane holds ONE record per invite, keyed by the token the
      // row holds. While the earlier links live that token does not change, so
      // the record only gets its new date, and an accept or a withdrawal still
      // settles it. Otherwise the old one is revoked there and the new one
      // synced (no email either way: the inviter copies the link).
      // A person invite (project, page) is pod-local: the CP holds no record.
      if (!isReadOnlyInviteType(invite.type)) {
        if (!keepsEarlierLinks) {
          void notifyCpInviteLifecycle({
            inviteToken: invite.token,
            event: "revoked",
            actorUserId: ctx.userId,
          });
        }
        let workspaceName: string | null = null;
        if (invite.type === "workspace" && invite.workspaceId) {
          const ws = await db.query.workspaces.findFirst({
            where: eq(workspaces.id, invite.workspaceId),
            columns: { name: true },
          });
          workspaceName = ws?.name ?? null;
        }
        void notifyCpInviteSync({
          type: invite.type,
          inviteToken: renewed.token,
          email: invite.email,
          role: invite.role,
          workspaceId: invite.workspaceId,
          workspaceName,
          invitedByUserId: ctx.userId,
          expiresAt,
        });
      }
      auditLog({
        subjectType: "invite",
        action: "update",
        phase: "completed",
        subjectId: invite.id,
        userId: ctx.userId,
        workspaceId: invite.workspaceId ?? undefined,
        data: { type: invite.type, change: "link_regenerated" },
      });
      return { id: renewed.id, token, expiresAt: renewed.expiresAt };
    }),

  /**
   * "Change the owner" (founder, 15 Dec 2026): the pod's OWNER names the
   * person who will own the pod. It makes an ownership invite (a pod invite
   * whose role is `owner`, `isOwnershipInvite`) and emails it like any
   * invite; the owner can cancel it (`revokeInvite`) or copy a new link
   * (`regenerateInvite`) until it is accepted. Nothing moves now: the
   * invitee's own acceptance hands the pod over (`acceptInviteFor` →
   * `handOverPodOwnership`), and the owner stays as an admin. One at a time.
   */
  changeOwner: credentialProcedure
    .input(z.object({ email: z.string().email() }))
    .mutation(async ({ input, ctx }) => {
      if ((await getPodAdminRole(ctx.userId)) !== "owner") {
        throw new TRPCError({
          code: "FORBIDDEN",
          message: "Only the pod's owner can change the owner.",
        });
      }
      const email = input.email.trim().toLowerCase();
      const me = await db.query.users.findFirst({
        where: eq(users.id, ctx.userId),
        columns: { email: true },
      });
      if (me?.email?.toLowerCase() === email) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "You already own this pod.",
        });
      }
      const token = newInviteToken();
      const expiresAt = new Date(Date.now() + INVITE_TTL_MS);
      // The check and the insert are one step under a lock: two taps at once
      // cannot both find none waiting and file two invites (the table has no
      // unique key for it: an owner may re-send after one expires).
      const invite = await db.transaction(async (tx) => {
        await tx.execute(
          drizzleSql`SELECT pg_advisory_xact_lock(hashtext('synap:change-owner-invite'))`
        );
        if (await findPendingOwnershipInvite(tx)) {
          throw new TRPCError({
            code: "CONFLICT",
            message:
              "A change of owner is already waiting. Cancel it before you start another.",
          });
        }
        const [row] = await tx
          .insert(invites)
          .values({
            type: "pod",
            workspaceId: null,
            email,
            role: "owner",
            ...inviteTokenColumns(token),
            invitedBy: ctx.userId,
            expiresAt,
          })
          .returning();
        return row!;
      });

      const sent = await deliverInvite({
        type: "pod",
        email,
        role: "owner",
        token,
        workspaceId: null,
        workspaceName: null,
        invitedBy: ctx.userId,
        expiresAt: invite.expiresAt,
      });

      auditLog({
        subjectType: "invite",
        action: "create",
        phase: "completed",
        subjectId: invite.id,
        userId: ctx.userId,
        data: { type: "pod", role: "owner", change: "ownership_offered" },
      });

      return {
        id: invite.id,
        // Shown once (decision B2): the owner copies it when no email went.
        token,
        expiresAt: invite.expiresAt,
        ...emailAnswer(sent),
      };
    }),

  /**
   * Where "Change the owner" stands, for People: the waiting ownership invite
   * (never its link) and the pod's managed mark (who handed it over, since
   * when). A pod admin's read; `isOwner` says whether the caller may act.
   */
  ownerChange: protectedProcedure.query(async ({ ctx }) => {
    const role = await getPodAdminRole(ctx.userId);
    if (role === null) {
      throw new TRPCError({
        code: "FORBIDDEN",
        message: "Only pod owners and admins can see this.",
      });
    }
    const pending = await findPendingOwnershipInvite();
    const mark = await readPodManagedMark(db);
    const manager = mark
      ? await db.query.users.findFirst({
          where: eq(users.id, mark.userId),
          columns: { name: true, email: true },
        })
      : undefined;
    return {
      isOwner: role === "owner",
      pending: pending
        ? {
            id: pending.id,
            email: pending.email,
            expiresAt: pending.expiresAt,
            createdAt: pending.createdAt,
          }
        : null,
      managedBy: mark
        ? {
            userId: mark.userId,
            name: manager?.name ?? null,
            email: manager?.email ?? null,
            since: mark.since,
          }
        : null,
    };
  }),

  /**
   * "Make admin" / "Remove admin" (founder, 15 Dec 2026): only the pod's
   * OWNER grants or removes pod admin, the `admin` role of the pod-admin
   * space. A new admin must already be a person on the pod; they are then
   * materialized into every pod-visible space. Removing takes their
   * pod-admin membership away (the admin rows a materialization gave them in
   * pod-visible spaces stay: they cannot be told apart from a space's own
   * grant).
   */
  setPodAdmin: credentialProcedure
    .input(z.object({ userId: z.string().min(1), admin: z.boolean() }))
    .mutation(async ({ input, ctx }) => {
      if ((await getPodAdminRole(ctx.userId)) !== "owner") {
        throw new TRPCError({
          code: "FORBIDDEN",
          message: "Only the pod's owner can make or remove a pod admin.",
        });
      }
      if (input.userId === ctx.userId) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "You own this pod. To step down, use Change the owner.",
        });
      }
      const podAdminWs = await db.query.workspaces.findFirst({
        where: and(
          eq(workspaces.systemSlug, POD_ADMIN_SYSTEM_SLUG),
          isNull(workspaces.archivedAt)
        ),
        columns: { id: true },
      });
      if (!podAdminWs) {
        throw new TRPCError({
          code: "PRECONDITION_FAILED",
          message: "This pod has no pod-admin space.",
        });
      }
      const target = await db.query.users.findFirst({
        where: eq(users.id, input.userId),
        columns: { id: true, userType: true },
      });
      if (!target || target.userType !== "human") {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "Only a person on this pod can be a pod admin.",
        });
      }
      const current = await getWorkspaceMembership(
        db,
        podAdminWs.id,
        input.userId
      );

      const dbConn = await getDb();
      const memberRepo = new WorkspaceMemberRepository(dbConn, eventRepository);
      if (input.admin) {
        if (!hasActivePodAccess(await readPodUserAccess(input.userId, db))) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: "Invite this person to the pod first.",
          });
        }
        if (current?.role === "admin") return { status: "unchanged" as const };
        if (current) {
          await memberRepo.updateRole(
            {
              workspaceId: podAdminWs.id,
              userId: input.userId,
              newRole: "admin" as "owner" | "editor" | "viewer",
            },
            ctx.userId
          );
        } else {
          await memberRepo.add(
            {
              workspaceId: podAdminWs.id,
              userId: input.userId,
              role: "admin" as "owner" | "editor" | "viewer",
            },
            ctx.userId
          );
        }
        await materializePodAdminsIntoPodVisibleSpaces({
          userId: input.userId,
        });
      } else {
        if (current?.role !== "admin") return { status: "unchanged" as const };
        let endedInvites: EndedInvite[] = [];
        await memberRepo.remove(
          { workspaceId: podAdminWs.id, userId: input.userId },
          ctx.userId,
          async (tx) => {
            endedInvites = await endPendingInvitesOf(tx, {
              userId: input.userId,
              from: { workspaceId: podAdminWs.id },
            });
          }
        );
        tellCpInvitesEnded(endedInvites, ctx.userId);
      }

      auditLog({
        subjectType: "workspaceMember",
        action: "updateRole",
        phase: "completed",
        subjectId: `${podAdminWs.id}-${input.userId}`,
        userId: ctx.userId,
        workspaceId: podAdminWs.id,
        data: {
          targetUserId: input.userId,
          change: input.admin ? "pod_admin_granted" : "pod_admin_removed",
        },
      });
      return { status: "updated" as const };
    }),

  /**
   * List ALL members across every workspace the caller has access to,
   * deduplicated by user. The operator's "pod-wide roster" view in
   * settings/members reads this — see Eve dashboard
   * `app/(os)/settings/members/page.tsx`.
   *
   * Permission model (intentionally permissive read):
   *   • Caller must be a member of at least one workspace.
   *   • Returned membership rows are restricted to workspaces the caller
   *     is also a member of — we never expose memberships from
   *     workspaces the caller can't see. (Conservative: this is the
   *     same surface listMembers already exposes per-workspace.)
   *
   * Shape:
   *   {
   *     id, email, name, avatarUrl,
   *     primaryRole: "owner" | "admin" | "editor" | "viewer",
   *     workspaceCount: number,
   *     workspaces: Array<{ id, name, role, joinedAt }>
   *   }
   *
   * `primaryRole` is the highest-precedence role across the user's
   * memberships in workspaces the caller can see. Order:
   *   owner > admin > editor > viewer
   */
  listPodMembers: protectedProcedure.query(async ({ ctx }) => {
    // 1. Find every workspace the caller belongs to.
    const myMemberships = await db.query.workspaceMembers.findMany({
      where: eq(workspaceMembers.userId, ctx.userId),
      columns: { workspaceId: true },
    });
    const accessibleWorkspaceIds = myMemberships.map((m) => m.workspaceId);
    if (accessibleWorkspaceIds.length === 0) return [];

    // 2. Pull every membership row for those workspaces, joined with
    //    user + workspace metadata for display.
    const rows = await db.query.workspaceMembers.findMany({
      where: inArray(workspaceMembers.workspaceId, accessibleWorkspaceIds),
      with: {
        user: {
          columns: {
            id: true,
            email: true,
            name: true,
            avatarUrl: true,
            userType: true,
          },
        },
        workspace: { columns: { id: true, name: true } },
      },
    });

    // 3. Deduplicate by userId. Compute the highest role across the
    //    user's memberships (operator's lens).
    const roleRank: Record<string, number> = {
      owner: 4,
      admin: 3,
      editor: 2,
      viewer: 1,
    };
    type WorkspaceRef = {
      id: string;
      name: string;
      role: string;
      joinedAt: Date;
    };
    const byUser = new Map<
      string,
      {
        id: string;
        email: string;
        name: string | null;
        avatarUrl: string | null;
        userType: string;
        primaryRole: string;
        workspaces: WorkspaceRef[];
      }
    >();
    for (const r of rows) {
      // Skip rows whose user row is missing (orphaned membership) and
      // skip non-human users (agents) — they show up in
      // workspace_members for governance reasons but the operator
      // roster is for human teammates.
      if (!r.user) continue;
      if (r.user.userType !== "human") continue;
      const existing = byUser.get(r.user.id);
      const wsRef: WorkspaceRef = {
        id: r.workspace?.id ?? r.workspaceId,
        name: r.workspace?.name ?? "",
        role: r.role,
        joinedAt: r.joinedAt,
      };
      if (!existing) {
        byUser.set(r.user.id, {
          id: r.user.id,
          email: r.user.email,
          name: r.user.name,
          avatarUrl: r.user.avatarUrl,
          userType: r.user.userType,
          primaryRole: r.role,
          workspaces: [wsRef],
        });
      } else {
        existing.workspaces.push(wsRef);
        if ((roleRank[r.role] ?? 0) > (roleRank[existing.primaryRole] ?? 0)) {
          existing.primaryRole = r.role;
        }
      }
    }

    // 4. Stable sort: operator first, then by primaryRole desc, then
    //    by name/email asc.
    const list = [...byUser.values()].map((u) => ({
      id: u.id,
      email: u.email,
      name: u.name,
      avatarUrl: u.avatarUrl,
      primaryRole: u.primaryRole as "owner" | "admin" | "editor" | "viewer",
      workspaceCount: u.workspaces.length,
      workspaces: u.workspaces,
    }));
    list.sort((a, b) => {
      if (a.id === ctx.userId) return -1;
      if (b.id === ctx.userId) return 1;
      const dr =
        (roleRank[b.primaryRole] ?? 0) - (roleRank[a.primaryRole] ?? 0);
      if (dr !== 0) return dr;
      const an = (a.name ?? a.email).toLowerCase();
      const bn = (b.name ?? b.email).toLowerCase();
      return an.localeCompare(bn);
    });
    return list;
  }),

  /**
   * List ALL pending invites across every workspace the caller can
   * manage, plus pod-level invites if the caller is a pod owner.
   *
   * Used by the Eve members page to show a single "Pending invites"
   * table. Returns invites with workspace name (when applicable) so
   * the UI doesn't need a second round-trip per row.
   *
   * Permission model:
   *   • Workspace invites: returned only for workspaces where caller
   *     is owner or admin (matches createInvite/revokeInvite gates).
   *   • Pod invites: returned only to a pod owner or admin (`isPodAdmin`,
   *     the gate `createInvite` / `revokeInvite` apply).
   */
  listAllInvites: protectedProcedure.query(async ({ ctx }) => {
    const myMemberships = await db.query.workspaceMembers.findMany({
      where: eq(workspaceMembers.userId, ctx.userId),
      columns: { workspaceId: true, role: true },
    });
    const manageableWorkspaceIds = myMemberships
      .filter((m) => m.role === "owner" || m.role === "admin")
      .map((m) => m.workspaceId);
    const podAdmin = await isPodAdmin(ctx.userId);

    // Query workspace invites for manageable workspaces + pod invites
    // for pod admins. Empty arrays bail early so we don't issue empty
    // IN-clause queries.
    const conditions = [];
    if (manageableWorkspaceIds.length > 0) {
      conditions.push(
        and(
          eq(invites.type, "workspace"),
          inArray(invites.workspaceId, manageableWorkspaceIds)
        )
      );
    }
    if (podAdmin) {
      conditions.push(eq(invites.type, "pod"));
    }
    if (conditions.length === 0) return [];

    const rows = await db.query.invites.findMany({
      where: conditions.length === 1 ? conditions[0] : or(...conditions),
      with: { workspace: { columns: { id: true, name: true } } },
      orderBy: [desc(invites.createdAt)],
    });

    return rows.map((r) => ({
      id: r.id,
      type: r.type,
      email: r.email,
      role: r.role,
      workspaceId: r.workspaceId,
      workspaceName: r.workspace?.name ?? null,
      invitedBy: r.invitedBy,
      expiresAt: r.expiresAt,
      createdAt: r.createdAt,
    }));
  }),

  /**
   * Remove a user from EVERY workspace the caller can manage.
   * Pod-wide eviction in a single call.
   *
   * Why this exists (vs. iterating removeMember from the UI):
   *   • One permission check vs. N round-trips.
   *   • One audit-log row summarising the eviction.
   *   • Atomic "no-op when not allowed" semantics — if the caller
   *     can't manage ANY of the target's workspaces we throw
   *     FORBIDDEN, instead of partial removal.
   *
   * Permission model:
   *   • Caller must be owner or admin of at least one workspace
   *     containing the target user.
   *   • Removal happens for every workspace where:
   *       (a) caller is owner|admin, AND
   *       (b) target is currently a member, AND
   *       (c) target's role does not outrank the caller's
   *           (`mayActOnMember`: an admin never removes an owner).
   *   • Caller cannot remove themselves (use a per-workspace
   *     leaveWorkspace procedure for that — out of scope here).
   *   • Removal is blocked when it would leave a workspace with zero
   *     owners (last-owner guard).
   */
  removeFromPod: protectedProcedure
    .input(z.object({ userId: z.string() }))
    .mutation(async ({ input, ctx }) => {
      if (input.userId === ctx.userId) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "You can't remove yourself from the pod.",
        });
      }

      // Fetch the caller's manageable workspaces and the target's
      // workspaces in parallel.
      const [myMemberships, targetMemberships] = await Promise.all([
        db.query.workspaceMembers.findMany({
          where: eq(workspaceMembers.userId, ctx.userId),
          columns: { workspaceId: true, role: true },
        }),
        db.query.workspaceMembers.findMany({
          where: eq(workspaceMembers.userId, input.userId),
          columns: { workspaceId: true, role: true },
        }),
      ]);

      // Removing a pod admin from the pod removes their admin: the owner's
      // call alone (founder, 15 Dec 2026). The owner is protected by the same
      // rank, seated in the Pod Admin space or only named there.
      const [targetRank, myPodRole] = await Promise.all([
        podRankOf(input.userId),
        getPodAdminRole(ctx.userId),
      ]);
      if (targetRank !== null && myPodRole !== "owner") {
        throw new TRPCError({
          code: "FORBIDDEN",
          message:
            targetRank === "owner"
              ? "The pod's owner cannot be removed. They hand the pod over first, with Change the owner."
              : "Only the pod's owner can remove a pod admin.",
        });
      }

      const myRoleByWs = new Map(
        myMemberships.map((m) => [m.workspaceId, m.role])
      );
      const targetWs = new Map(
        targetMemberships.map((m) => [m.workspaceId, m.role])
      );

      // Workspaces where the caller manages the TARGET (owner protection,
      // the rule `removeMember` applies): the caller is owner|admin there and
      // the target does not outrank them, so an admin never removes an owner.
      const toRemove = [...targetWs.entries()]
        .filter(([wid, targetRole]) =>
          mayActOnMember(myRoleByWs.get(wid), targetRole)
        )
        .map(([wid]) => wid);
      if (toRemove.length === 0) {
        throw new TRPCError({
          code: "FORBIDDEN",
          message:
            "You don't have permission to remove this member from any workspace.",
        });
      }

      // Last-owner guard: if removing the target would leave any
      // workspace with zero owners, refuse the whole operation.
      for (const wid of toRemove) {
        if (
          await isLastOwner({
            workspaceId: wid,
            userId: input.userId,
            role: targetWs.get(wid),
          })
        ) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message:
              "Cannot remove the last owner of a workspace. Promote another member first.",
          });
        }
      }

      // Execute removals — best-effort serial; we collect failures so
      // a single broken workspace doesn't abort the rest. Audit-log
      // covers each removal for forensics.
      const dbConn = await getDb();
      // Shared singleton — a fresh EventRepository has no registered hooks, so
      // its emitCompleted() append would silently never reach the
      // realtime/materialization/sync hooks.
      const eventRepo = eventRepository;
      const memberRepo = new WorkspaceMemberRepository(dbConn, eventRepo);
      const removed: string[] = [];
      const errors: Array<{ workspaceId: string; error: string }> = [];
      // What still waited for them there ends with each seat; out of the pod,
      // the rest ends too, below.
      const endedInvites: EndedInvite[] = [];
      for (const wid of toRemove) {
        try {
          await memberRepo.remove(
            { workspaceId: wid, userId: input.userId },
            ctx.userId,
            async (tx) => {
              endedInvites.push(
                ...(await endPendingInvitesOf(tx, {
                  userId: input.userId,
                  from: { workspaceId: wid },
                }))
              );
            }
          );
          removed.push(wid);
          // Team roster → person bridge: soft-detach team-member facet (best-effort)
          void detachTeamMemberFacet(dbConn, {
            memberUserId: input.userId,
            workspaceId: wid,
            ownerUserId: ctx.userId,
          }).catch((err) => {
            logger.warn(
              {
                err,
                memberUserId: input.userId,
                workspaceId: wid,
              },
              "Failed to detach team-member facet on removeFromPod"
            );
          });
        } catch (err) {
          errors.push({
            workspaceId: wid,
            error: err instanceof Error ? err.message : "Unknown error",
          });
        }
      }

      tellCpInvitesEnded(endedInvites, ctx.userId);

      // Removal removes MEMBERSHIPS. The identity goes only when a pod owner
      // or admin asked AND nothing still holds it (`readIdentityKeepers`: a
      // pod_members row, a linked account, authored data, access elsewhere).
      // Otherwise it is kept and access still ends: every door reads
      // membership, not the account's existence.
      let identity: "deleted" | "kept" = "kept";
      let identityKeptBy: string[] = [];
      let keysRevoked = 0;
      let sessionsEnded: boolean | null = null;
      if (removed.length > 0) {
        const remainingMembership = await db.query.workspaceMembers.findFirst({
          where: eq(workspaceMembers.userId, input.userId),
          columns: { workspaceId: true },
        });
        if (!remainingMembership) {
          // Out of every space = out of the pod: the pod_members row stops
          // counting as access (0357, founder Q-B1). Stamped BEFORE the
          // keepers are read, whose `active_access` counts a live row.
          // In the same transaction, every space that still names them its
          // owner without seating them goes to an owner seated there, and
          // their devices end: a device is judged by access on each use, so
          // it must not outlive this removal on a name left behind.
          let endedWithPod: EndedInvite[] = [];
          const { isOut, stampedNew } = await db.transaction(async (tx) => {
            await tx
              .update(podMembers)
              .set({ removedAt: new Date() })
              .where(livePodMemberWhere(input.userId));
            // Somebody who never joined through a pod invite holds no row:
            // the removal is recorded all the same, for what reads it later.
            const inserted = await tx
              .insert(podMembers)
              .values({
                userId: input.userId,
                podRole: "member",
                removedAt: new Date(),
              })
              .onConflictDoNothing()
              .returning({ id: podMembers.id });
            const stampedNew = inserted.length > 0;
            // An accept clears the stamp, so no invite sent before it may
            // still be open once it commits.
            endedWithPod = await endPendingInvitesOf(tx, {
              userId: input.userId,
              from: { pod: true, byPodOwner: myPodRole === "owner" },
            });
            await handOverNamedSpaces(tx, { userId: input.userId });
            // Their last SEAT is gone. A space nobody else owns still names
            // them (the caller cannot take it): with the removal recorded it
            // is no access (`readPodUserAccess`), now or at a next sign-in.
            if (hasActivePodAccess(await readPodUserAccess(input.userId, tx)))
              return { isOut: false, stampedNew };
            await revokeAllPersonDevices(tx, {
              userId: input.userId,
              reason: "Removed from the pod",
            });
            return { isOut: true, stampedNew };
          });
          tellCpInvitesEnded(endedWithPod, ctx.userId);
          endedInvites.push(...endedWithPod);
          // The pages sent to them by name end with it.
          await revokePageSharesOf(input.userId, ctx.userId);
          // Nothing else lets them in (a project membership would): their
          // keys and Kratos sessions end too (founder Q-B3). The request-time
          // pod-access floor is the guarantee (`access/pod-access.ts`); this
          // keeps the key list and "signed in on N devices" equal to it. A key
          // acting FOR them (`linked_user_id`) is theirs as much as one they
          // own, and so is a key their agents hold in their own name.
          if (isOut) {
            // Before the keys: an app they are signed in to would otherwise
            // refresh its way to a new one, now or once they are back.
            await revokePersonAppRefreshTokens(input.userId);
            const revokedKeys = await revokeApiKeys(db, {
              where: and(
                or(
                  eq(apiKeys.userId, input.userId),
                  eq(apiKeys.linkedUserId, input.userId),
                  keysOfAgentsOf(input.userId)
                ),
                eq(apiKeys.isActive, true)
              ),
              revokedBy: ctx.userId,
              reason: "Removed from the pod",
            });
            keysRevoked = revokedKeys.length;
            sessionsEnded = await endIdentitySessions(input.userId);
            if (!sessionsEnded) {
              logger.warn(
                { userId: input.userId },
                "Removed from the pod, but Kratos did not end the person's sessions"
              );
            }
            // A key an agent holds in its own name reads for the agent.
            for (const agent of await agentsOfPerson(input.userId))
              announceAccessLost({ personId: agent.id });
          }
          // Each seat was announced as it went; the rest of their access only
          // ended here.
          announceAccessLost({ personId: input.userId });
          identityKeptBy = (await isPodAdmin(ctx.userId))
            ? (await readIdentityKeepers(input.userId, db)).filter(
                // The row just written records the removal, not how they
                // joined: it keeps nobody's identity.
                (keeper) => !(stampedNew && keeper === "pod_member")
              )
            : ["caller_is_not_a_pod_admin"];
        }
        if (!remainingMembership && identityKeptBy.length === 0) {
          // The person's connections go before the person does.
          try {
            await disconnectAllUserConnections(input.userId);
          } catch (err) {
            throw new TRPCError({
              code: "PRECONDITION_FAILED",
              message: `Removed from every workspace, but the account was kept because its connections could not be removed: ${
                err instanceof Error ? err.message : String(err)
              }`,
              cause: err,
            });
          }
          try {
            await kratosAdmin.deleteIdentity({ id: input.userId });
          } catch (err) {
            logger.warn(
              { err, userId: input.userId },
              "Failed to delete Kratos identity on pod removal — re-invite may not work"
            );
          }
          // Their agents go with them, as when an account is deleted.
          await db.transaction(async (tx) => {
            await removeAgentsOfPerson(tx, input.userId, {
              revokedBy: ctx.userId,
              reason: "Removed from the pod",
            });
            await tx.delete(users).where(eq(users.id, input.userId));
            await tx
              .delete(podMembers)
              .where(eq(podMembers.userId, input.userId));
          });
          identity = "deleted";
        }
      }

      auditLog({
        subjectType: "workspaceMember",
        action: "removeFromPod",
        phase: "completed",
        subjectId: input.userId,
        userId: ctx.userId,
        data: {
          targetUserId: input.userId,
          removedFromWorkspaces: removed,
          identity,
          identityKeptBy,
          keysRevoked,
          sessionsEnded,
          endedInviteIds: endedInvites.map((invite) => invite.id),
          errors,
        },
      });

      return {
        status: "removed" as const,
        removedFromWorkspaces: removed.length,
        totalWorkspaces: toRemove.length,
        errors,
      };
    }),

  /**
   * Whether the invited address has a Synap Cloud account, for the invite
   * page's "Continue with Synap Cloud" (sign-up for a newcomer, sign-in for a
   * returning person). Only the token's holder can ask, only for a live
   * pod/workspace invite (the kinds the Control Plane records); anything else,
   * and any Control Plane failure, is `{ hasAccount: null }`: no hint, the
   * person lands on sign-in. The Control Plane answers the calling pod about
   * its own invite only. Never logged.
   */
  inviteAccountStatus: publicProcedure
    .input(z.object({ token: z.string().min(1).max(512) }))
    .query(async ({ input }) => {
      // A small budget per invite, keyed on the token's digest (never the
      // token); over it the answer is the same as any other: no hint.
      try {
        checkHubRateLimit(
          inviteTokenDigest(input.token),
          "inviteAccountStatus"
        );
      } catch {
        return { hasAccount: null };
      }
      const invite = await findInviteByToken(input.token);
      const live =
        invite !== undefined &&
        (invite.type === "pod" || invite.type === "workspace") &&
        invite.expiresAt >= new Date();
      // Asked with the token the CP knows this invite by, whichever of the
      // invite's links the person opened.
      return {
        hasAccount: live ? await askCpInviteAccountStatus(invite.token) : null,
      };
    }),

  /**
   * Preview invite details (public — no auth required).
   * Returns type so the landing page can adapt its UI.
   */
  previewInvite: publicProcedure
    .input(z.object({ token: z.string() }))
    .query(async ({ input }) => {
      const invite = await findInviteByToken(input.token);
      if (!invite) return null;
      // Never drawn as a pod invite (the last branch below).
      if (!isKnownInviteType(invite.type)) return null;
      if (invite.expiresAt < new Date()) return { expired: true as const };
      const workspace = invite.workspaceId
        ? await db.query.workspaces.findFirst({
            where: eq(workspaces.id, invite.workspaceId),
            columns: { name: true },
          })
        : undefined;

      const inviter = await db.query.users.findFirst({
        where: eq(users.id, invite.invitedBy),
        columns: { name: true, email: true },
      });
      // The one place an address stands in for a name to somebody else: the
      // person invited must recognise who writes to them.
      const inviterName = inviter?.name ?? inviter?.email ?? "A Synap user";

      // The token already grants the holder permission to consume this
      // invite, so echoing the canonical email back is not a leak — the
      // invitee needs it to lock the signup form to the right address.
      // Anyone with the token can already see workspace name + role.
      if (invite.type === "workspace") {
        return {
          expired: false as const,
          type: "workspace" as const,
          workspaceName: workspace?.name ?? "Unknown Workspace",
          inviterName,
          role: invite.role,
          email: invite.email,
          expiresAt: invite.expiresAt,
        };
      } else if (invite.type === "page") {
        // One page shared with this person. A share stopped or past its date
        // reads as no invite: there is nothing left to accept.
        const share = await readPageInviteSubject(invite);
        if (!share) return null;
        return {
          expired: false as const,
          type: "page" as const,
          inviterName,
          role: invite.role,
          email: invite.email,
          expiresAt: invite.expiresAt,
          resourceTitle: share.title,
          shareId: share.shareId,
        };
      } else if (invite.type === "project") {
        // A record shared with this person by email. The token holder may
        // know what was shared with them: the project's name and the record's
        // title, and where it opens once they accepted. A READ: viewing this
        // (a mail scanner's GET included) never spends the invite or seats
        // anyone; only `acceptInvite` (a POST) does.
        const share = await readPersonInviteSubject(invite);
        return {
          expired: false as const,
          type: "project" as const,
          inviterName,
          role: invite.role,
          email: invite.email,
          expiresAt: invite.expiresAt,
          projectName: share.projectName,
          resourceTitle: share.resourceTitle,
          resource: share.resource,
        };
      } else {
        // What accepting gives, by name. A change of owner is not a fan-out:
        // it names none here.
        const spaces = isOwnershipInvite(invite)
          ? null
          : (await seatsOfPodInvite(invite)).map(({ name, role }) => ({
              name,
              role,
            }));
        return {
          expired: false as const,
          type: "pod" as const,
          inviterName,
          role: invite.role,
          email: invite.email,
          expiresAt: invite.expiresAt,
          spaceNames: spaces?.map((space) => space.name) ?? null,
          /** The same spaces, each with what the person may do there. */
          spaces,
        };
      }
    }),

  /**
   * Reject an invite addressed to the current user (recipient decline).
   */
  rejectInvite: protectedProcedure
    .meta(
      doorMeta({
        class: "person-only",
        target: { on: "row", table: "invites", field: "id" },
      })
    )
    .input(z.object({ id: z.string().uuid(), reason: z.string().optional() }))
    .mutation(async ({ input, ctx }) => {
      const me = await db.query.users.findFirst({
        where: eq(users.id, ctx.userId),
        columns: { email: true },
      });
      if (!me?.email) {
        throw new TRPCError({
          code: "FORBIDDEN",
          message: "No email found for current user",
        });
      }
      const invite = await db.query.invites.findFirst({
        where: eq(invites.id, input.id),
      });
      if (!invite) {
        throw new TRPCError({ code: "NOT_FOUND", message: "Invite not found" });
      }
      if (invite.email.toLowerCase() !== me.email.toLowerCase()) {
        throw new TRPCError({
          code: "FORBIDDEN",
          message: "Invite is not addressed to current user",
        });
      }
      if (invite.type === "page") await endPageInvite(invite, ctx.userId);
      else await db.delete(invites).where(eq(invites.id, input.id));
      if (!isReadOnlyInviteType(invite.type)) {
        void notifyCpInviteLifecycle({
          inviteToken: invite.token,
          event: "rejected",
          actorEmail: me.email,
          actorUserId: ctx.userId,
          reason: input.reason,
        });
      }
      auditLog({
        subjectType: "invite",
        action: "delete",
        phase: "completed",
        subjectId: input.id,
        userId: ctx.userId,
        workspaceId: invite.workspaceId ?? undefined,
        data: {
          type: invite.type,
          reason: input.reason ?? null,
          disposition: "rejected_by_recipient",
        },
      });
      return { success: true };
    }),
};
