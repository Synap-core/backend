/**
 * `views.adminList` — every saved view of the pod, for a pod admin (pod
 * admin › Display › Views and boards).
 *
 * WHY a pod-admin door: `views.list` is the caller's own floor (the spaces
 * they belong to, their own pod-wide views). A pod admin runs the whole pod
 * and must see every space's views to tidy them, including spaces they hold
 * no seat in. The same rule as `workspaces.adminListAll` and
 * `documents.listGlobal`: `podAdminProcedure`, read-only. Writes stay on
 * `views.update` / `views.delete`, which keep their own access check.
 *
 * Lean by default (`read-performance`): a row carries the fields the page
 * draws and nothing else; of the view's JSONB config only `config.render`
 * (the view's bound renderer, an input of the one renderer resolution).
 * Paged (offset, at most 100 rows). The page, its total and the pod-wide
 * count per layout are three independent reads, run together.
 *
 * `typeCounts` is the WHOLE pod (no filter applies to it): the page derives
 * from it which layouts the installed renderers cannot draw, and how many
 * views that leaves, without downloading a single view.
 */

import { z } from "zod";
import {
  db,
  and,
  eq,
  desc,
  ilike,
  inArray,
  isNull,
  drizzleSql,
  views,
  workspaces,
  type SQL,
} from "@synap/database";
import { podAdminProcedure } from "../trpc.js";
import { escapeLikePattern } from "../utils/like-pattern.js";

export const VIEWS_ADMIN_LIST_MAX_LIMIT = 100;

export const viewsAdminListInput = z.object({
  limit: z.number().int().min(1).max(VIEWS_ADMIN_LIST_MAX_LIMIT).default(50),
  offset: z.number().int().min(0).max(100_000).default(0),
  /** Words in the view's name. */
  search: z.string().trim().max(200).optional(),
  /** Only these layouts (`views.type`). */
  types: z.array(z.string().min(1).max(64)).max(64).optional(),
  /** One space; `null` = the pod-wide views (no space). Omitted = all. */
  workspaceId: z.string().uuid().nullable().optional(),
});

export type ViewsAdminListInput = z.input<typeof viewsAdminListInput>;

export const viewsAdminList = podAdminProcedure
  .input(viewsAdminListInput)
  .query(async ({ input }) => {
    const where: SQL[] = [];
    const term = input.search?.trim();
    if (term) where.push(ilike(views.name, `%${escapeLikePattern(term)}%`));
    if (input.types) where.push(inArray(views.type, input.types));
    if (input.workspaceId === null) where.push(isNull(views.workspaceId));
    else if (input.workspaceId)
      where.push(eq(views.workspaceId, input.workspaceId));
    const filter = where.length > 0 ? and(...where) : undefined;

    const [items, [totalRow], typeCounts] = await Promise.all([
      db
        .select({
          id: views.id,
          name: views.name,
          type: views.type,
          workspaceId: views.workspaceId,
          workspaceName: workspaces.name,
          updatedAt: views.updatedAt,
          render: drizzleSql<unknown>`${views.config} -> 'render'`,
        })
        .from(views)
        .leftJoin(workspaces, eq(workspaces.id, views.workspaceId))
        .where(filter)
        .orderBy(desc(views.updatedAt), desc(views.id))
        .limit(input.limit)
        .offset(input.offset),
      db
        .select({ count: drizzleSql<number>`count(*)::int` })
        .from(views)
        .where(filter),
      db
        .select({
          type: views.type,
          count: drizzleSql<number>`count(*)::int`,
        })
        .from(views)
        .groupBy(views.type),
    ]);

    return {
      items: items.map((row) => ({ ...row, render: row.render ?? null })),
      total: Number(totalRow?.count ?? 0),
      typeCounts: typeCounts.map((c) => ({
        type: c.type,
        count: Number(c.count),
      })),
    };
  });
