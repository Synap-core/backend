/**
 * `documents.versions.*` — a document's versions and releases (versions plan
 * b24e4f1a, Track 2 slice 3). Transport only: the rules live in
 * `services/document-versions/` (`promote-release.ts`, `list-versions.ts`).
 *
 * `promote` is a PERSON's door: an agent is refused (it will propose a
 * release; a person approves it). New fields live here only, never on
 * `documents.get` / `list` / `listVersions`, whose answers synap-app compiles
 * against.
 */

import { z } from "zod";
import { TRPCError } from "@trpc/server";
import { router, protectedProcedure } from "../trpc.js";
import { requireUserId } from "../utils/user-scoped.js";
import {
  DocumentReleaseError,
  RELEASE_LABEL_MAX,
  promoteDocumentVersion,
} from "../services/document-versions/promote-release.js";
import {
  DOCUMENT_VERSION_LIST_KINDS,
  DOCUMENT_VERSION_LIST_MAX_LIMIT,
  listDocumentVersions,
} from "../services/document-versions/list-versions.js";
import { readPagePreview } from "../services/pages/page-preview-read.js";

export const documentVersionsRouter = router({
  /**
   * Every version of a document, newest first, paged (`nextCursor`); with
   * `kind: "release"`, its releases only. No content.
   */
  list: protectedProcedure
    .input(
      z.object({
        documentId: z.string().uuid(),
        kind: z.enum(DOCUMENT_VERSION_LIST_KINDS).default("all"),
        cursor: z.string().uuid().nullish(),
        limit: z
          .number()
          .int()
          .min(1)
          .max(DOCUMENT_VERSION_LIST_MAX_LIMIT)
          .optional(),
      })
    )
    .query(({ ctx, input }) =>
      listDocumentVersions({
        documentId: input.documentId,
        userId: requireUserId(ctx.userId),
        kind: input.kind,
        cursor: input.cursor ?? null,
        limit: input.limit,
      })
    ),

  /**
   * The small picture of an html page, as a `data:` URL (a sandboxed frame
   * loads no pod URL). Without `versionId`: the current content's picture, else
   * the newest one (`current: false`). No picture = `previewId: null`.
   */
  preview: protectedProcedure
    .input(
      z.object({
        documentId: z.string().uuid(),
        versionId: z.string().uuid().optional(),
      })
    )
    .query(({ ctx, input }) =>
      readPagePreview({
        documentId: input.documentId,
        versionId: input.versionId,
        userId: requireUserId(ctx.userId),
      })
    ),

  /**
   * Mark an existing version as the document's next release (1, 2, 3…) and
   * point the document at it. Adds no version, moves no content. Promoting a
   * release again moves the pointer back to it (a rollback). A person who
   * manages the document's space (its owner, for a pod-wide document).
   */
  promote: protectedProcedure
    .input(
      z.object({
        documentId: z.string().uuid(),
        versionId: z.string().uuid(),
        label: z.string().max(RELEASE_LABEL_MAX).nullish(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      try {
        return await promoteDocumentVersion({
          documentId: input.documentId,
          versionId: input.versionId,
          label: input.label ?? null,
          userId: requireUserId(ctx.userId),
          agentUserId: ctx.agentUserId,
        });
      } catch (err) {
        if (err instanceof DocumentReleaseError) {
          throw new TRPCError({ code: err.code, message: err.message });
        }
        throw err;
      }
    }),
});
