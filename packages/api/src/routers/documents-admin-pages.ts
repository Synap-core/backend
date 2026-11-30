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
 * paged (offset, at most 100 rows). The pod-wide read itself is
 * `services/surfaces/admin-pages.ts`.
 */

import { z } from "zod";
import { podAdminProcedure } from "../trpc.js";
import { listAdminPages } from "../services/surfaces/admin-pages.js";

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

export const documentsAdminListPages = podAdminProcedure
  .input(documentsAdminListPagesInput)
  .query(({ input }) => listAdminPages(input));
