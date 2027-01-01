/**
 * Roles Router - Custom Role Management (RBAC + ABAC)
 *
 * Synchronous CRUD with inline permission checks.
 * Supports workspace-scoped and global roles.
 */

import { doorMeta } from "../access/door-rule.js";
import { z } from "zod";
import { router, protectedProcedure } from "../trpc.js";
import { AccessContext, scopedDb } from "../access/index.js";
import { TRPCError } from "@trpc/server";
import {
  eq,
  isNull,
  getDb,
  EventRepository,
  RoleRepository,
  holdEchoes,
  sql,
} from "@synap/database";
import { roles } from "@synap/database/schema";
import { checkPermissionOrPropose } from "../utils/permission-check.js";
import { assertWorkspaceWrite } from "../utils/workspace-write-access.js";
import { auditLog } from "../utils/audit-log.js";
import { dispatchOwed, oweEvent } from "@synap/events";
import { randomUUID } from "crypto";

export const rolesRouter = router({
  /**
   * List roles (workspace-scoped or global)
   */
  list: protectedProcedure
    .input(
      z
        .object({
          workspaceId: z.string().uuid().optional(),
        })
        .optional()
    )
    .query(async ({ input, ctx }) => {
      // scopedDb auto-ANDs the membership predicate: workspace roles are only
      // returned to members; the global branch (workspaceId IS NULL) is pod-wide.
      const sdb = scopedDb(AccessContext.from(ctx));
      return sdb.findMany<typeof roles.$inferSelect>(roles, {
        where: input?.workspaceId
          ? eq(roles.workspaceId, input.workspaceId)
          : isNull(roles.workspaceId),
      });
    }),

  /**
   * Get a single role by ID
   */
  get: protectedProcedure
    .input(z.object({ id: z.string().uuid() }))
    .query(async ({ input, ctx }) => {
      // scopedDb auto-ANDs the membership predicate — a non-member can't read
      // another workspace's role (incl. its RBAC permission/filter config).
      const role = await scopedDb(AccessContext.from(ctx)).findFirst<
        typeof roles.$inferSelect
      >(roles, { where: eq(roles.id, input.id) });

      if (!role) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "Role not found",
        });
      }

      return role;
    }),

  /**
   * Create a new role
   */
  create: protectedProcedure
    .input(
      z.object({
        name: z.string().min(1).max(100),
        description: z.string().optional(),
        workspaceId: z.string().uuid().optional(),
        permissions: z.record(z.string(), z.any()),
        filters: z.record(z.string(), z.any()).optional(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      const id = randomUUID();

      // 1. Permission check
      const perm = await checkPermissionOrPropose({
        userId: ctx.userId,
        workspaceId: input.workspaceId,
        subjectType: "role",
        action: "create",
        // Widened (gate-payload sufficiency): `{ id, name }` LOST `permissions`
        // — a required, non-defaultable input — so an approved role proposal
        // could never materialize a role that grants anything. Carry the FULL
        // insert shape (exactly what `roleRepo.create` reads below) so the
        // approve-executor can replay this procedure verbatim. `permissions`/
        // `filters` are RBAC CONFIG, not secrets: showing them in the review UI
        // is the point — approving a role IS approving its grants. Only the
        // PROPOSED row's stored data widens; the granted path below is untouched.
        data: {
          id,
          name: input.name,
          description: input.description,
          workspaceId: input.workspaceId,
          permissions: input.permissions,
          filters: input.filters,
        },
      });

      if ("denied" in perm && perm.denied) {
        throw new TRPCError({ code: "FORBIDDEN", message: perm.reason });
      }
      if ("proposalId" in perm) {
        return { status: "proposed" as const, proposalId: perm.proposalId };
      }

      // 2. Direct DB operation
      const database = await getDb();
      // The row and its fact commit together (durable events).
      const echoes = holdEchoes(new EventRepository(sql));
      const { role, owed } = await database.transaction(async (tx) => {
        const created = await new RoleRepository(tx, echoes.repo).create(
          {
            name: input.name,
            description: input.description,
            workspaceId: input.workspaceId,
            permissions: input.permissions,
            filters: input.filters,
            createdBy: ctx.userId,
          },
          ctx.userId
        );
        const owedFact = await oweEvent(tx, {
          subjectType: "role",
          action: "create",
          subjectId: created.id,
          userId: ctx.userId,
          workspaceId: input.workspaceId ?? null,
          data: {},
          delivery: "full",
        });
        return { role: created, owed: owedFact };
      });
      await echoes.flush();

      // 3. The log row takes the owed id, so the delivery adopts it.
      await auditLog({
        subjectType: "role",
        action: "create",
        phase: "completed",
        subjectId: role.id,
        userId: ctx.userId,
        workspaceId: input.workspaceId,
        data: { name: input.name },
        id: owed.id,
        timestamp: owed.at,
      });
      await dispatchOwed(owed);

      return {
        id: role.id,
        status: "created" as const,
      };
    }),

  /**
   * Update a role
   */
  update: protectedProcedure
    .input(
      z.object({
        id: z.string().uuid(),
        name: z.string().min(1).max(100).optional(),
        description: z.string().optional(),
        permissions: z.record(z.string(), z.any()).optional(),
        filters: z.record(z.string(), z.any()).optional(),
        workspaceId: z.string().uuid().optional(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      // 1. Permission check
      const perm = await checkPermissionOrPropose({
        userId: ctx.userId,
        workspaceId: input.workspaceId,
        subjectType: "role",
        action: "update",
        // Widened (gate-payload sufficiency): `{ id }` alone described NO change
        // — an approved update proposal had nothing to apply. Carry the same
        // patch fields `roleRepo.update` reads below. `permissions`/`filters` are
        // RBAC config, not secrets (see `create`). `undefined` keys drop out at
        // JSON-serialization, so an omitted field stays omitted on replay.
        data: {
          id: input.id,
          name: input.name,
          description: input.description,
          permissions: input.permissions,
          filters: input.filters,
          workspaceId: input.workspaceId,
        },
      });

      if ("denied" in perm && perm.denied) {
        throw new TRPCError({ code: "FORBIDDEN", message: perm.reason });
      }
      if ("proposalId" in perm) {
        return { status: "proposed" as const, proposalId: perm.proposalId };
      }

      // 2. Direct DB operation
      const database = await getDb();

      // Gate on the ROLE's real workspace — the permission check above keys off
      // the request workspaceId, which does NOT pin the role row to a workspace
      // the caller belongs to.
      const roleRow = await scopedDb(AccessContext.from(ctx)).findFirst<{
        workspaceId: string | null;
      }>(roles, {
        where: eq(roles.id, input.id),
        columns: { workspaceId: true },
      });
      if (!roleRow) {
        throw new TRPCError({ code: "NOT_FOUND", message: "Role not found" });
      }
      await assertWorkspaceWrite(database, ctx.userId, {
        workspaceId: roleRow.workspaceId,
      });

      // The change and its fact commit together (durable events).
      const echoes = holdEchoes(new EventRepository(sql));
      const owed = await database.transaction(async (tx) => {
        await new RoleRepository(tx, echoes.repo).update(
          input.id,
          {
            name: input.name,
            description: input.description,
            permissions: input.permissions,
            filters: input.filters,
          },
          ctx.userId
        );
        return oweEvent(tx, {
          subjectType: "role",
          action: "update",
          subjectId: input.id,
          userId: ctx.userId,
          workspaceId: input.workspaceId ?? null,
          data: {},
          delivery: "full",
        });
      });
      await echoes.flush();

      // 3. The log row takes the owed id, so the delivery adopts it.
      await auditLog({
        subjectType: "role",
        action: "update",
        phase: "completed",
        subjectId: input.id,
        userId: ctx.userId,
        workspaceId: input.workspaceId,
        data: { name: input.name },
        id: owed.id,
        timestamp: owed.at,
      });
      await dispatchOwed(owed);

      return {
        status: "updated" as const,
      };
    }),

  /**
   * Delete a role
   */
  delete: protectedProcedure
    .meta(
      doorMeta({
        class: "governed",
        act: "record.delete",
        target: { on: "row", table: "roles", field: "id" },
      })
    )
    .input(
      z.object({
        id: z.string().uuid(),
        workspaceId: z.string().uuid().optional(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      // 1. Permission check
      const perm = await checkPermissionOrPropose({
        userId: ctx.userId,
        workspaceId: input.workspaceId,
        subjectType: "role",
        action: "delete",
        data: { id: input.id },
      });

      if ("denied" in perm && perm.denied) {
        throw new TRPCError({ code: "FORBIDDEN", message: perm.reason });
      }
      if ("proposalId" in perm) {
        return { status: "proposed" as const, proposalId: perm.proposalId };
      }

      // 2. Direct DB operation
      const database = await getDb();

      // Gate on the ROLE's real workspace (see update — request workspaceId
      // doesn't pin the row).
      const roleRow = await scopedDb(AccessContext.from(ctx)).findFirst<{
        workspaceId: string | null;
      }>(roles, {
        where: eq(roles.id, input.id),
        columns: { workspaceId: true },
      });
      if (!roleRow) {
        throw new TRPCError({ code: "NOT_FOUND", message: "Role not found" });
      }
      await assertWorkspaceWrite(database, ctx.userId, {
        workspaceId: roleRow.workspaceId,
      });

      // The delete and its fact commit together (durable events).
      const echoes = holdEchoes(new EventRepository(sql));
      const owed = await database.transaction(async (tx) => {
        await new RoleRepository(tx, echoes.repo).delete(input.id, ctx.userId);
        return oweEvent(tx, {
          subjectType: "role",
          action: "delete",
          subjectId: input.id,
          userId: ctx.userId,
          workspaceId: input.workspaceId ?? null,
          data: {},
          delivery: "full",
        });
      });
      await echoes.flush();

      // 3. The log row takes the owed id, so the delivery adopts it.
      await auditLog({
        subjectType: "role",
        action: "delete",
        phase: "completed",
        subjectId: input.id,
        userId: ctx.userId,
        workspaceId: input.workspaceId,
        data: { id: input.id },
        id: owed.id,
        timestamp: owed.at,
      });
      await dispatchOwed(owed);

      return {
        status: "deleted" as const,
      };
    }),
});
