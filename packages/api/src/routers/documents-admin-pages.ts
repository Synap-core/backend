/**
 * `documents.adminListPages` — every page of the pod, for a pod admin (pod
 * admin › Display › Pages): the HTML artifacts (`documents.type = 'html'`)
 * and every document attached to an object as a surface (a `links` edge
 * `<anchor> --attaches--> document`, `services/surfaces/attach.ts`).
 *
 * WHY a pod-admin door: `documents.list` is the caller's own floor, and
 * `documents.listGlobal` (pod admin) is the markdown file browser: no type
 * filter, no surface use, no paging. Same rule as `views.adminList`:
 * `podAdminProcedure`, read-only, lean rows (no content, no storage keys),
 * paged (offset, at most 100 rows); the page and its total run together, then
 * ONE grouped read counts the objects each page of rows is attached to
 * (bounded by the page, never one query per row).
 *
 * "Attached" is a correlated EXISTS cast on the VALUE side
 * (`documents.id = uuidFromTextSql(to_id)`), so `documents.id` keeps its
 * primary key index. Never `NOT IN (<subquery>)`: `links.to_id` is plain text
 * and a non-canonical one casts to NULL, and one NULL in a NOT IN list makes
 * the predicate NULL for every row (an empty "not attached" answer).
 */

import { z } from "zod";
import {
  db,
  and,
  or,
  eq,
  desc,
  exists,
  ilike,
  inArray,
  isNull,
  not,
  drizzleSql,
  documents,
  links,
  workspaces,
  uuidFromTextSql,
  type SQL,
} from "@synap/database";
import { podAdminProcedure } from "../trpc.js";
import { escapeLikePattern } from "../utils/like-pattern.js";

export const DOCUMENTS_ADMIN_PAGES_MAX_LIMIT = 100;

/** A page's type: an HTML artifact, or any other document (attached). */
export const ADMIN_PAGE_TYPES = ["html", "document"] as const;

export const documentsAdminListPagesInput = z.object({
  limit: z
    .number()
    .int()
    .min(1)
    .max(DOCUMENTS_ADMIN_PAGES_MAX_LIMIT)
    .default(50),
  offset: z.number().int().min(0).max(100_000).default(0),
  /** Words in the document's title. */
  search: z.string().trim().max(200).optional(),
  /** `html` = HTML artifacts; `document` = any other (attached) document. */
  type: z.enum(ADMIN_PAGE_TYPES).optional(),
  /** `true` = attached to at least one object; `false` = attached to none. */
  attached: z.boolean().optional(),
  /** One space; `null` = pod-wide documents (no space). Omitted = all. */
  workspaceId: z.string().uuid().nullable().optional(),
});

export type DocumentsAdminListPagesInput = z.input<
  typeof documentsAdminListPagesInput
>;

/** The document of the outer row is attached to at least one object. */
const isAttachedDocument = () =>
  exists(
    db
      .select({ one: drizzleSql`1` })
      .from(links)
      .where(
        and(
          eq(links.linkType, "attaches"),
          eq(links.toType, "document"),
          eq(documents.id, uuidFromTextSql(drizzleSql`${links.toId}`))
        )
      )
  );

export const documentsAdminListPages = podAdminProcedure
  .input(documentsAdminListPagesInput)
  .query(async ({ input }) => {
    const isHtml = eq(documents.type, "html");
    const isAttached = isAttachedDocument();
    // A page is an HTML artifact OR an attached document; the filters narrow.
    const where: SQL[] = [isNull(documents.deletedAt), or(isHtml, isAttached)!];
    if (input.type === "html") where.push(isHtml);
    else if (input.type === "document") where.push(not(isHtml));
    if (input.attached === true) where.push(isAttached);
    else if (input.attached === false) where.push(not(isAttached));
    const term = input.search?.trim();
    if (term)
      where.push(ilike(documents.title, `%${escapeLikePattern(term)}%`));
    if (input.workspaceId === null) where.push(isNull(documents.workspaceId));
    else if (input.workspaceId)
      where.push(eq(documents.workspaceId, input.workspaceId));
    const filter = and(...where);

    const [rows, [totalRow]] = await Promise.all([
      db
        .select({
          id: documents.id,
          title: documents.title,
          type: documents.type,
          workspaceId: documents.workspaceId,
          workspaceName: workspaces.name,
          updatedAt: documents.updatedAt,
        })
        .from(documents)
        .leftJoin(workspaces, eq(workspaces.id, documents.workspaceId))
        .where(filter)
        .orderBy(desc(documents.updatedAt), desc(documents.id))
        .limit(input.limit)
        .offset(input.offset),
      db
        .select({ count: drizzleSql<number>`count(*)::int` })
        .from(documents)
        .where(filter),
    ]);

    const counts =
      rows.length === 0
        ? []
        : await db
            .select({
              id: links.toId,
              count: drizzleSql<number>`count(*)::int`,
            })
            .from(links)
            .where(
              and(
                eq(links.linkType, "attaches"),
                eq(links.toType, "document"),
                inArray(
                  links.toId,
                  rows.map((r) => r.id)
                )
              )
            )
            .groupBy(links.toId);
    const attachedTo = new Map(counts.map((c) => [c.id, Number(c.count)]));

    return {
      items: rows.map((row) => ({
        ...row,
        /** How many objects carry this document as a surface. */
        attachedCount: attachedTo.get(row.id) ?? 0,
      })),
      total: Number(totalRow?.count ?? 0),
    };
  });
