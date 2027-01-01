/**
 * Entities Router — pod-admin (Wave 3 router-decomposition).
 *
 * `adminList`, `adminGet`, `adminDelete`, `adminBatchDelete`,
 * `adminListProfiles` — hard-delete + inspection doors, pod-admin only.
 *
 * What a pod admin sees of a record: every record's existence (id, kind,
 * owner, space, stage, dates), and its content (title, preview, properties,
 * system data, body) only when the admin reads it through the normal entity
 * read floor (`readableIds`, the access door). A record that is someone
 * else's, and not shared with the admin, comes back with `contentWithheld:
 * true` and its content fields empty; search matches inside content only on
 * records the admin reads (`entityReadVisibleWhere`, the same floor).
 */

import { doorMeta } from "../../access/door-rule.js";
import { z } from "zod";
import { archiveObjectChannels } from "../../services/comments/object-channel.js";
import { reclaimableDocumentIds } from "../../utils/entity-reclaimable-documents.js";
import { purgeEntityForGood } from "../../services/entities/purge-entity.js";
import { podAdminProcedure } from "../../trpc.js";
import { readableIds, userPrincipal } from "../../access/door.js";
import { entityReadVisibleWhere } from "../../access/entity-read-floor.js";
import {
  db,
  eq,
  and,
  or,
  isNull,
  inArray,
  desc,
  getDb,
  eventRepository,
  EntityBodyService,
  drizzleSql,
} from "@synap/database";
import { entities, workspaces } from "@synap/database/schema";
import { TRPCError } from "@trpc/server";
import { assertRoleMayRemove } from "../../utils/record-delete-answer.js";

export const adminProcs = {
  adminList: podAdminProcedure
    .input(
      z.object({
        workspaceId: z.union([z.string().uuid(), z.null()]).optional(),
        profileSlug: z.string().optional(),
        search: z.string().optional(),
        /** Only records in this lifecycle stage (the kind's declared status key). */
        status: z.string().min(1).optional(),
        /** `updated` (default) or `created`: a kind's "Came in lately" reads newest created. */
        sort: z.enum(["updated", "created"]).default("updated"),
        limit: z.number().int().min(1).max(200).default(50),
        offset: z.number().int().min(0).default(0),
      })
    )
    .query(async ({ ctx, input }) => {
      const conditions: any[] = [isNull(entities.deletedAt)];

      if (input.workspaceId === null) {
        conditions.push(isNull(entities.workspaceId));
      } else if (typeof input.workspaceId === "string") {
        conditions.push(eq(entities.workspaceId, input.workspaceId));
      }

      if (input.profileSlug) {
        conditions.push(eq(entities.type, input.profileSlug));
      }

      if (input.status) {
        conditions.push(eq(entities.status, input.status));
      }

      if (input.search && input.search.trim().length > 0) {
        const term = `%${input.search.trim()}%`;
        // Content is searched only where the admin reads it.
        conditions.push(
          and(
            entityReadVisibleWhere(ctx.userId),
            or(
              drizzleSql`${entities.title} ILIKE ${term}`,
              drizzleSql`${entities.preview} ILIKE ${term}`,
              drizzleSql`${entities.properties}::text ILIKE ${term}`
            )
          )
        );
      }

      const totalRow = await db
        .select({ count: drizzleSql<number>`count(*)::int` })
        .from(entities)
        .where(and(...conditions));
      const total = totalRow[0]?.count ?? 0;

      const rows = await db.query.entities.findMany({
        where: and(...conditions),
        orderBy: [
          input.sort === "created"
            ? desc(entities.createdAt)
            : desc(entities.updatedAt),
        ],
        limit: input.limit,
        offset: input.offset,
        columns: {
          id: true,
          title: true,
          preview: true,
          status: true,
          type: true,
          workspaceId: true,
          userId: true,
          createdAt: true,
          updatedAt: true,
          properties: true,
        },
      });

      // Resolve workspace names for the rows
      const wsIds = Array.from(
        new Set(
          rows.map((r) => r.workspaceId).filter((id): id is string => !!id)
        )
      );
      const wsRows =
        wsIds.length > 0
          ? await db.query.workspaces.findMany({
              where: inArray(workspaces.id, wsIds),
              columns: { id: true, name: true },
            })
          : [];
      const wsNameById = new Map(wsRows.map((w) => [w.id, w.name]));
      const readable = await readableIds(
        userPrincipal(ctx.userId),
        entities,
        rows.map((r) => r.id)
      );

      // Truncate properties to keep payload small
      const items = rows.map((r) => {
        const contentWithheld = !readable.has(r.id);
        const propsString = JSON.stringify(r.properties ?? {});
        const truncated =
          propsString.length > 240
            ? propsString.slice(0, 240) + "…"
            : propsString;
        return {
          id: r.id,
          title: contentWithheld ? null : r.title,
          preview: contentWithheld ? null : r.preview,
          /** The record's lifecycle stage key; null when its kind declares none. */
          status: r.status ?? null,
          profileSlug: r.type,
          workspaceId: r.workspaceId,
          workspaceName: r.workspaceId
            ? (wsNameById.get(r.workspaceId) ?? null)
            : null,
          userId: r.userId,
          createdAt: r.createdAt,
          updatedAt: r.updatedAt,
          propertiesPreview: contentWithheld ? null : truncated,
          /** True when the record is someone else's and not shared with the admin. */
          contentWithheld,
        };
      });

      return { items, total };
    }),
  adminGet: podAdminProcedure
    .input(z.object({ id: z.string().uuid() }))
    .query(async ({ ctx, input }) => {
      const row = await db.query.entities.findFirst({
        where: eq(entities.id, input.id),
      });
      if (!row) {
        throw new TRPCError({ code: "NOT_FOUND", message: "Entity not found" });
      }

      const ws = row.workspaceId
        ? await db.query.workspaces.findFirst({
            where: eq(workspaces.id, row.workspaceId),
            columns: { id: true, name: true },
          })
        : null;

      const readable = await readableIds(userPrincipal(ctx.userId), entities, [
        row.id,
      ]);
      if (!readable.has(row.id)) {
        return {
          ...row,
          title: null,
          preview: null,
          documentId: null,
          properties: {},
          systemData: {},
          workspaceName: ws?.name ?? null,
          contentWithheld: true,
        };
      }

      return {
        ...row,
        properties: row.properties ?? {},
        systemData: row.systemData ?? {},
        workspaceName: ws?.name ?? null,
        contentWithheld: false,
      };
    }),

  /**
   * Admin: hard-delete a single entity by id (no userId filter).
   */
  adminDelete: podAdminProcedure
    .meta(
      doorMeta({
        class: "admin",
        act: "record.delete",
        target: { on: "row", table: "entities", field: "id" },
      })
    )
    .input(z.object({ id: z.string().uuid() }))
    .mutation(async ({ ctx, input }) => {
      // The one permanent-delete body, shared with the `entity/purge`
      // approval (an AI's request to delete for good, founder decision 3).
      const deleted = await purgeEntityForGood(input.id, ctx.userId);
      if (!deleted) {
        throw new TRPCError({ code: "NOT_FOUND", message: "Entity not found" });
      }
      console.log(
        `[pod-admin] adminDelete: entity ${deleted.id} (type=${deleted.type}) permanently deleted`
      );
      return { deleted: true, id: deleted.id, type: deleted.type };
    }),

  /**
   * Admin: hard-delete multiple entities by id list or by profileSlug/workspaceId filter.
   * Requires at least one of: ids or profileSlug.
   */
  adminBatchDelete: podAdminProcedure
    .meta(
      doorMeta({
        class: "admin",
        act: "record.delete",
        target: { on: "row", table: "entities", field: "ids", list: true },
      })
    )
    .input(
      z
        .object({
          ids: z.array(z.string().uuid()).optional(),
          profileSlug: z.string().optional(),
          workspaceId: z.string().uuid().nullable().optional(),
        })
        .refine(
          (v) => (v.ids?.length ?? 0) > 0 || v.profileSlug !== undefined,
          "Provide ids or profileSlug"
        )
    )
    .mutation(async ({ ctx, input }) => {
      const database = await getDb();
      const conditions: any[] = [];
      if (input.ids?.length) {
        conditions.push(inArray(entities.id, input.ids));
      }
      if (input.profileSlug) {
        conditions.push(eq(entities.type, input.profileSlug));
      }
      if (input.workspaceId === null) {
        conditions.push(isNull(entities.workspaceId));
      } else if (input.workspaceId) {
        conditions.push(eq(entities.workspaceId, input.workspaceId));
      }
      // A pod admin is still asked by their role at each record's place.
      const removing = await database
        .select({ entityId: entities.id, workspaceId: entities.workspaceId })
        .from(entities)
        .where(and(...conditions));
      await assertRoleMayRemove(ctx.userId, removing);
      const deleted = await database
        .delete(entities)
        .where(and(...conditions))
        .returning({
          id: entities.id,
          documentId: entities.documentId,
          properties: entities.properties,
          userId: entities.userId,
          systemData: entities.systemData,
        });
      // B1: reclaim EVERY document row each hard-deleted entity owned (body AND
      // source-file provenance) + their storage objects. Reading only
      // `document_id` left the source blob orphaned — see `adminDelete` above.
      // Best-effort per row so one cleanup miss never aborts the batch.
      await archiveObjectChannels(
        "entity",
        deleted.map((row) => row.id)
      );
      const bodyService = new EntityBodyService(database, eventRepository);
      for (const row of deleted) {
        for (const documentId of await reclaimableDocumentIds(database, row)) {
          await bodyService.deleteBody({ documentId }).catch(() => {});
        }
      }
      console.log(
        `[pod-admin] adminBatchDelete: ${deleted.length} entities permanently deleted`
      );
      return { deletedCount: deleted.length };
    }),

  /**
   * Admin: list profile slugs with entity counts (for the profile filter).
   */
  adminListProfiles: podAdminProcedure
    .input(
      z.object({
        workspaceId: z.union([z.string().uuid(), z.null()]).optional(),
      })
    )
    .query(async ({ input }) => {
      const conditions: any[] = [isNull(entities.deletedAt)];
      if (input.workspaceId === null) {
        conditions.push(isNull(entities.workspaceId));
      } else if (typeof input.workspaceId === "string") {
        conditions.push(eq(entities.workspaceId, input.workspaceId));
      }

      const rows = await db
        .select({
          profileSlug: entities.type,
          count: drizzleSql<number>`count(*)::int`,
        })
        .from(entities)
        .where(and(...conditions))
        .groupBy(entities.type)
        .orderBy(desc(drizzleSql`count(*)`));

      return rows.map((r) => ({
        profileSlug: r.profileSlug,
        count: r.count,
      }));
    }),
};
