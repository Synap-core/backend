/**
 * Entity Templates Router
 *
 * Handles management of entity templates used for:
 * - Creating new entities (documents, projects, etc.)
 * - Configuring default properties
 * - Managing template scope (user vs workspace)
 */

import { z } from "zod";
import { router, protectedProcedure } from "../trpc.js";
import {
  TemplateConfigSchema,
  TemplateTargetTypeSchema,
} from "@synap-core/types";
import {
  db,
  eq,
  and,
  desc,
  or,
  isNotNull,
  type SQL,
  entityTemplates,
  verifyPermission,
} from "@synap/database";
import { TRPCError } from "@trpc/server";
import { auditLog } from "../utils/audit-log.js";
import { userVisibleWhere } from "../utils/user-visible-where.js";
import { assertWorkspaceWrite } from "../utils/workspace-write-access.js";
import { dispatchOwed, oweEvent } from "@synap/events";

export const templatesRouter = router({
  // List templates (user's + workspace's)
  list: protectedProcedure
    .input(
      z.object({
        targetType: TemplateTargetTypeSchema.optional(),
        entityType: z.string().optional(),
        inboxItemType: z.string().optional(),
        workspaceId: z.string().uuid().optional(),
        includePublic: z.boolean().default(false),
      })
    )
    .query(async ({ ctx, input }) => {
      // Build conditions for visibility (User's OR Workspace's OR Public)
      const visibilityConditions = [
        eq(entityTemplates.userId, ctx.userId),
        // Membership-gate the workspace branch — without userVisibleWhere a
        // caller could pass ANY workspaceId and read its private templates.
        input.workspaceId
          ? and(
              eq(entityTemplates.workspaceId, input.workspaceId),
              userVisibleWhere(entityTemplates.workspaceId, ctx.userId)
            )
          : undefined,
        input.includePublic ? eq(entityTemplates.isPublic, true) : undefined,
      ].filter((c): c is NonNullable<typeof c> => c !== undefined);

      const conditions = [
        or(...visibilityConditions),
        input.targetType
          ? eq(entityTemplates.targetType, input.targetType as string)
          : undefined,
        input.entityType
          ? eq(entityTemplates.entityType, input.entityType)
          : undefined,
        input.inboxItemType
          ? eq(entityTemplates.inboxItemType, input.inboxItemType)
          : undefined,
      ].filter((c): c is NonNullable<typeof c> => c !== undefined);

      const templates = await db
        .select()
        .from(entityTemplates)
        .where(and(...conditions))
        .orderBy(
          desc(entityTemplates.isDefault),
          desc(entityTemplates.createdAt)
        );

      return templates;
    }),

  // Get default template (with resolution: user > workspace > default)
  getDefault: protectedProcedure
    .input(
      z.object({
        targetType: TemplateTargetTypeSchema,
        entityType: z.string().optional(),
        inboxItemType: z.string().optional(),
        workspaceId: z.string().uuid().optional(),
      })
    )
    .query(async ({ ctx, input }) => {
      // 1. Try user template
      const userTemplate = await db.query.entityTemplates.findFirst({
        where: and(
          eq(entityTemplates.userId, ctx.userId),
          eq(entityTemplates.targetType, input.targetType as string),
          input.entityType
            ? eq(entityTemplates.entityType, input.entityType)
            : undefined,
          input.inboxItemType
            ? eq(entityTemplates.inboxItemType, input.inboxItemType)
            : undefined,
          eq(entityTemplates.isDefault, true)
        ),
      });

      if (userTemplate) return userTemplate.config;

      // 2. Try workspace template
      if (input.workspaceId) {
        const workspaceTemplate = await db.query.entityTemplates.findFirst({
          where: and(
            eq(entityTemplates.workspaceId, input.workspaceId),
            // Membership-gate the workspace branch — same predicate `list`/
            // `duplicate` use. Without it any user could read another
            // workspace's default-template config by passing its id.
            userVisibleWhere(entityTemplates.workspaceId, ctx.userId),
            eq(entityTemplates.targetType, input.targetType as string),
            input.entityType
              ? eq(entityTemplates.entityType, input.entityType)
              : undefined,
            input.inboxItemType
              ? eq(entityTemplates.inboxItemType, input.inboxItemType)
              : undefined,
            eq(entityTemplates.isDefault, true)
          ),
        });

        if (workspaceTemplate) return workspaceTemplate.config;
      }

      // 3. Return empty config (system default)
      return {};
    }),

  // Create template
  create: protectedProcedure
    .input(
      z
        .object({
          name: z.string(),
          description: z.string().optional(),
          workspaceId: z.string().uuid().optional(),
          isDefault: z.boolean().optional(),
          isPublic: z.boolean().optional(),
          targetType: TemplateTargetTypeSchema,
          entityType: z.string().optional(),
          inboxItemType: z.string().optional(),
          config: TemplateConfigSchema,
        })
        .extend({
          name: z.string().min(1),
          targetType: TemplateTargetTypeSchema,
          config: TemplateConfigSchema,
          isDefault: z.boolean().default(false),
          isPublic: z.boolean().default(false),
          schema: z.record(z.string(), z.any()).optional(), // Zod schema definition
        })
    )
    .mutation(async ({ ctx, input }) => {
      const { randomUUID } = await import("crypto");
      const templateId = randomUUID();
      const effectiveWorkspaceId =
        input.workspaceId || ctx.workspaceId || undefined;
      // A protectedProcedure: neither the input nor the header workspace was
      // vetted. A workspace template (and with isDefault, the config every new
      // entity of that type starts from) needs editor+ there (audit F11).
      if (effectiveWorkspaceId) {
        await assertWorkspaceWrite(db, ctx.userId, {
          workspaceId: effectiveWorkspaceId,
        });
      }

      // The row and its fact commit together (durable events W-d2).
      // NEGCTL: the write commits on its own, before the owe.
      await db
        .insert(entityTemplates)
        .values({
          id: templateId,
          userId: effectiveWorkspaceId ? undefined : ctx.userId,
          workspaceId: effectiveWorkspaceId,
          name: input.name,
          description: input.description || undefined,
          targetType: input.targetType as string,
          entityType: input.entityType || undefined,
          inboxItemType: input.inboxItemType || undefined,
          config: input.config,
          schema: input.schema || undefined,
          isDefault: input.isDefault,
          isPublic: input.isPublic,
          version: 1,
        })
        .returning();
      const owed = await db.transaction(async (tx) => {
        return oweEvent(tx, {
          subjectType: "template",
          action: "create",
          subjectId: templateId,
          userId: ctx.userId,
          workspaceId: input.workspaceId ?? null,
          data: {},
          delivery: "full",
        });
      });

      // The audit row IS the fact's one events row (same type, the owed id).
      await auditLog({
        subjectType: "template",
        action: "create",
        phase: "completed",
        subjectId: templateId,
        userId: ctx.userId,
        workspaceId: input.workspaceId,
        id: owed.id,
        timestamp: owed.at,
      });
      await dispatchOwed(owed);

      return { status: "created", templateId };
    }),

  // Update template
  update: protectedProcedure
    .input(
      z.object({
        id: z.string().uuid(),
        name: z.string().min(1).optional(),
        description: z.string().optional(),
        config: TemplateConfigSchema.optional(),
        schema: z.record(z.string(), z.any()).optional(),
        isDefault: z.boolean().optional(),
        isPublic: z.boolean().optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const { id, ...updates } = input;

      // Verify ownership
      const existing = await db.query.entityTemplates.findFirst({
        where: eq(entityTemplates.id, id as string),
      });

      if (!existing)
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "Template not found",
        });

      // Check permissions - workspace templates require editor, personal require ownership
      if (existing.workspaceId) {
        const permResult = await verifyPermission({
          db,
          userId: ctx.userId,
          workspace: { id: existing.workspaceId },
          requiredPermission: "write",
        });
        if (!permResult.allowed)
          throw new TRPCError({
            code: "FORBIDDEN",
            message: permResult.reason || "Insufficient permissions",
          });
      } else if (existing.userId) {
        if (existing.userId !== ctx.userId) {
          throw new TRPCError({ code: "FORBIDDEN", message: "Unauthorized" });
        }
      }

      // The write and its fact commit together (durable events W-d2).
      // NEGCTL: the write commits on its own, before the owe.
      await db
        .update(entityTemplates)
        .set({
          ...updates,
          updatedAt: new Date(),
        })
        .where(eq(entityTemplates.id, id as string));
      const owed = await db.transaction(async (tx) => {
        return oweEvent(tx, {
          subjectType: "template",
          action: "update",
          subjectId: id,
          userId: ctx.userId,
          workspaceId: existing.workspaceId ?? null,
          data: {},
          delivery: "full",
        });
      });

      await auditLog({
        subjectType: "template",
        action: "update",
        phase: "completed",
        subjectId: id,
        userId: ctx.userId,
        workspaceId: existing.workspaceId || undefined,
        id: owed.id,
        timestamp: owed.at,
      });
      await dispatchOwed(owed);

      return { status: "updated" };
    }),

  // Delete template
  delete: protectedProcedure
    .input(z.object({ id: z.string().uuid() }))
    .mutation(async ({ ctx, input }) => {
      // Check ownership before delete
      const template = await db.query.entityTemplates.findFirst({
        where: eq(entityTemplates.id, input.id as string),
      });

      if (!template)
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "Template not found",
        });

      // Workspace templates require editor role, personal require ownership
      if (template.workspaceId) {
        const permResult = await verifyPermission({
          db,
          userId: ctx.userId,
          workspace: { id: template.workspaceId },
          requiredPermission: "write",
        });
        if (!permResult.allowed)
          throw new TRPCError({
            code: "FORBIDDEN",
            message: permResult.reason || "Insufficient permissions",
          });
      } else if (template.userId && template.userId !== ctx.userId) {
        throw new TRPCError({ code: "FORBIDDEN", message: "Unauthorized" });
      }

      // The write and its fact commit together (durable events W-d2).
      // NEGCTL: the write commits on its own, before the owe.
      await db
        .delete(entityTemplates)
        .where(eq(entityTemplates.id, input.id as string));
      const owed = await db.transaction(async (tx) => {
        return oweEvent(tx, {
          subjectType: "template",
          action: "delete",
          subjectId: input.id,
          userId: ctx.userId,
          workspaceId: template.workspaceId ?? null,
          data: {},
          delivery: "full",
        });
      });

      await auditLog({
        subjectType: "template",
        action: "delete",
        phase: "completed",
        subjectId: input.id,
        userId: ctx.userId,
        workspaceId: template.workspaceId || undefined,
        id: owed.id,
        timestamp: owed.at,
      });
      await dispatchOwed(owed);

      return { status: "deleted" };
    }),

  // Duplicate template
  duplicate: protectedProcedure
    .input(z.object({ id: z.string().uuid() }))
    .mutation(async ({ ctx, input }) => {
      // Floor the READ to what the caller may see — the SAME visibility model as
      // templates.list: own (userId) OR a member workspace OR public. A public
      // template can still be duplicated (that's the intended flow); a private
      // template belonging to another user/workspace no longer leaks its schema
      // + config on an id guess.
      const original = await db.query.entityTemplates.findFirst({
        where: and(
          eq(entityTemplates.id, input.id as string),
          or(
            eq(entityTemplates.userId, ctx.userId),
            and(
              isNotNull(entityTemplates.workspaceId),
              userVisibleWhere(entityTemplates.workspaceId, ctx.userId)
            ),
            eq(entityTemplates.isPublic, true)
          )
        ),
      });

      if (!original)
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "Template not found",
        });

      const [template] = await db
        .insert(entityTemplates)
        .values({
          userId: ctx.userId,
          workspaceId: null, // Always duplicate to personal scope initially
          name: `${original.name} (Copy)`,
          description: original.description,
          targetType: original.targetType,
          entityType: original.entityType,
          inboxItemType: original.inboxItemType,
          config: original.config,
          schema: original.schema,
          isDefault: false,
          isPublic: false,
          version: 1,
        })
        .returning();

      return template;
    }),

  // Set as default
  setDefault: protectedProcedure
    .input(z.object({ id: z.string().uuid() }))
    .mutation(async ({ ctx, input }) => {
      const template = await db.query.entityTemplates.findFirst({
        where: eq(entityTemplates.id, input.id as string),
      });

      if (!template)
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "Template not found",
        });

      // Check permissions
      if (template.workspaceId) {
        const permResult = await verifyPermission({
          db,
          userId: ctx.userId,
          workspace: { id: template.workspaceId },
          requiredPermission: "write",
        });
        if (!permResult.allowed)
          throw new TRPCError({
            code: "FORBIDDEN",
            message: permResult.reason || "Insufficient permissions",
          });
      } else if (template.userId && template.userId !== ctx.userId) {
        throw new TRPCError({ code: "FORBIDDEN", message: "Unauthorized" });
      }

      // Unset previous default
      const conditions: (SQL | undefined)[] = [
        template.workspaceId
          ? eq(entityTemplates.workspaceId, template.workspaceId)
          : eq(entityTemplates.userId, ctx.userId),
        eq(entityTemplates.targetType, template.targetType),
        template.entityType
          ? eq(entityTemplates.entityType, template.entityType)
          : undefined,
        template.inboxItemType
          ? eq(entityTemplates.inboxItemType, template.inboxItemType)
          : undefined,
        eq(entityTemplates.isDefault, true),
      ];

      const validConditions = conditions.filter(
        (c): c is SQL => c !== undefined
      );

      await db
        .update(entityTemplates)
        .set({ isDefault: false })
        .where(and(...validConditions));

      // Set new default
      await db
        .update(entityTemplates)
        .set({ isDefault: true })
        .where(eq(entityTemplates.id, input.id as string));

      return { success: true };
    }),
});
