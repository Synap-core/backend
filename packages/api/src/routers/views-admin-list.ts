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
 * `layoutCounts` is the WHOLE pod (no filter applies to it), grouped by
 * layout AND bound renderer, the two inputs of the one renderer resolution:
 * the page derives from it which views the installed renderers cannot draw,
 * and how many, without downloading a single view; and it sends the pairs
 * back as `layouts` to list only the drawn (or undrawn) ones, so the row
 * mark, the filter and the count are ONE function of the same inputs.
 * `typeCounts` (per layout, the Type filter) is summed from the same read.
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
  or,
  drizzleSql,
  views,
  workspaces,
  type SQL,
} from "@synap/database";
import { podAdminProcedure } from "../trpc.js";
import { escapeLikePattern } from "../utils/like-pattern.js";
import { NOT_AN_EMPTY_AUTO_BOARD } from "../utils/view-visibility.js";

export const VIEWS_ADMIN_LIST_MAX_LIMIT = 100;

export const viewsAdminListInput = z.object({
  limit: z.number().int().min(1).max(VIEWS_ADMIN_LIST_MAX_LIMIT).default(50),
  offset: z.number().int().min(0).max(100_000).default(0),
  /** Words in the view's name. */
  search: z.string().trim().max(200).optional(),
  /** Only these layouts (`views.type`). */
  types: z.array(z.string().min(1).max(64)).max(64).optional(),
  /**
   * Only these (layout, bound renderer) pairs, as `layoutCounts` gives them
   * (`render: null` = no bound renderer). `[]` matches nothing.
   */
  layouts: z
    .array(z.object({ type: z.string().min(1).max(64), render: z.unknown() }))
    .max(500)
    .optional(),
  /** One space; `null` = the pod-wide views (no space). Omitted = all. */
  workspaceId: z.string().uuid().nullable().optional(),
  /**
   * Leave out the empty boards the desktop app made by itself and nobody
   * edited (`NOT_AN_EMPTY_AUTO_BOARD`): a list that offers views to CHOOSE
   * (the Home picker) sets it; the admin's tidy-up list keeps every row.
   */
  hideEmptyAutoBoards: z.boolean().optional(),
});

export type ViewsAdminListInput = z.input<typeof viewsAdminListInput>;

/** The view's bound renderer (`config.render`); JSON `null` when it has none. */
const boundRenderer = drizzleSql`coalesce(${views.config} -> 'render', 'null'::jsonb)`;

export const viewsAdminList = podAdminProcedure
  .input(viewsAdminListInput)
  .query(async ({ input }) => {
    const where: SQL[] = [];
    const term = input.search?.trim();
    if (term) where.push(ilike(views.name, `%${escapeLikePattern(term)}%`));
    if (input.types) where.push(inArray(views.type, input.types));
    if (input.layouts)
      where.push(
        input.layouts.length === 0
          ? drizzleSql`false`
          : or(
              ...input.layouts.map(
                (l) =>
                  drizzleSql`(${views.type} = ${l.type} and ${boundRenderer} = ${JSON.stringify(l.render ?? null)}::jsonb)`
              )
            )!
      );
    if (input.workspaceId === null) where.push(isNull(views.workspaceId));
    else if (input.workspaceId)
      where.push(eq(views.workspaceId, input.workspaceId));
    if (input.hideEmptyAutoBoards) where.push(NOT_AN_EMPTY_AUTO_BOARD);
    const filter = where.length > 0 ? and(...where) : undefined;

    const [items, [totalRow], layoutCounts] = await Promise.all([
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
          render: drizzleSql<unknown>`${boundRenderer}`,
          count: drizzleSql<number>`count(*)::int`,
        })
        .from(views)
        .groupBy(views.type, boundRenderer),
    ]);

    const typeCounts = new Map<string, number>();
    for (const c of layoutCounts)
      typeCounts.set(c.type, (typeCounts.get(c.type) ?? 0) + Number(c.count));

    return {
      items: items.map((row) => ({ ...row, render: row.render ?? null })),
      total: Number(totalRow?.count ?? 0),
      typeCounts: [...typeCounts].map(([type, count]) => ({ type, count })),
      layoutCounts: layoutCounts.map((c) => ({
        type: c.type,
        render: c.render ?? null,
        count: Number(c.count),
      })),
    };
  });
