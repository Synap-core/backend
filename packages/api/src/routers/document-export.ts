/**
 * A document's EXPORT doors (`documents.exportStatus`, `documents.exportPdf`),
 * what a document page's Export menu reads and starts. Spread into
 * `documentsRouter`; kept in their own module so the document read and edit
 * doors stay as they are.
 *
 *   exportStatus  for one document: whether the engine that prints it (the
 *                 pod's browser for a web page) can take work now (`off`: not turned on on this pod; `down`: on but
 *                 not answering), and whether its PDF would be KEPT for this
 *                 person (`keep`: `read_only` = they read the document but
 *                 may not add to the space it is kept in; `unread` = that
 *                 read failed, which is not a "no"; the run's own step 3,
 *                 `pdfOfDocumentKeep`). The two reads are independent: one
 *                 failing never hides the other. The page disables "PDF on
 *                 the pod" WITH its reason, never silently; printing from the
 *                 browser needs no engine and no write.
 *   exportPdf     runs `pdf.from_document` through the ONE governed capability
 *                 door (`executeCapability`), as the signed-in person: the
 *                 verb reads the document on its own floor, homes the new file
 *                 where the document is read, and links it `derived_from` the
 *                 document's entity. The answer is narrowed to what a page
 *                 shows: the file made (or the proposal filed), or the typed
 *                 reason it was not.
 */
import { z } from "zod";
import { TRPCError } from "@trpc/server";
import { createLogger } from "@synap-core/core";
import { protectedProcedure } from "../trpc.js";
import { requireUserId } from "../utils/user-scoped.js";
import { loadReadableDocument } from "../utils/document-edit-access.js";
import { isVerbRefusal } from "../services/capabilities/verb-refusal.js";
import type { PdfEngineState } from "../services/pdf/stirling-client.js";
import {
  isPdfRefusalCode,
  PDF_REFUSAL_CODES,
  type PdfRefusalCode,
} from "../services/pdf/refusal-codes.js";

const logger = createLogger({ module: "document-export" });

/** The verb a document's "PDF on the pod" runs. */
export const DOCUMENT_PDF_VERB = "pdf.from_document";

/** What a page shows after "PDF on the pod". */
export type DocumentPdfExportAnswer =
  | { status: "created"; fileEntityId: string; title: string }
  | {
      status: "proposed";
      proposalId: string | null;
      reviewUrl: string | null;
      /** Set when the request is another person's own: it waits for them. */
      hint?: string;
    }
  | {
      status: "failed";
      /**
       * The PDF verb's refusal code (`PDF_ENGINE_OFF`, `PDF_RESULT_NOT_KEPT`,
       * …) for the page's own words; `null` when the failure carried none of
       * them. Typed as the one list (`refusal-codes.ts`), so a page's table of
       * words per code is complete or does not compile.
       */
      code: PdfRefusalCode | null;
      /** The door's own sentence: a detail, never the headline. */
      detail: string;
    };

/** Narrow the capability door's answer to what the page shows. */
export function documentPdfAnswer(outcome: {
  kind: string;
  result?: unknown;
  proposalId?: string;
  reviewUrl?: string;
  message?: string;
  reason?: string;
  reasonCode?: string;
  hint?: string;
}): DocumentPdfExportAnswer {
  switch (outcome.kind) {
    case "run": {
      const r = (outcome.result ?? {}) as {
        status?: string;
        fileEntityId?: string;
        proposalId?: string;
        reviewUrl?: string;
        title?: string;
      };
      if (r.status === "created" && r.fileEntityId) {
        return {
          status: "created",
          fileEntityId: r.fileEntityId,
          title: r.title ?? "",
        };
      }
      if (r.status === "proposed") {
        return {
          status: "proposed",
          proposalId: r.proposalId ?? null,
          reviewUrl: r.reviewUrl ?? null,
        };
      }
      return { status: "failed", code: null, detail: "" };
    }
    case "proposed":
      return {
        status: "proposed",
        proposalId: outcome.proposalId ?? null,
        reviewUrl: outcome.reviewUrl ?? null,
        ...(outcome.hint ? { hint: outcome.hint } : {}),
      };
    case "deny":
      return {
        status: "failed",
        code: pdfCodeOf(outcome.reasonCode),
        detail: outcome.reason ?? "",
      };
    default:
      // A verb's refusal carries its code as a field (`reasonCode`, from
      // `VerbRefusal.code`); the sentence is only words.
      return {
        status: "failed",
        code: pdfCodeOf(outcome.reasonCode),
        detail: outcome.message ?? "",
      };
  }
}

/** What a page reads before offering "PDF on the pod". */
export interface DocumentExportStatus {
  pdfEngine: PdfEngineState;
  /**
   * Would this document's PDF be kept for this person? `read_only` = they
   * read the document but may not add to the space it is kept in, so the run
   * would be refused before the engine (`PDF_RESULT_NOT_KEPT`); `unread` =
   * the read failed (a failed read, never a "no").
   */
  keep: "ok" | "read_only" | "unread";
}

function pdfCodeOf(code: string | undefined): PdfRefusalCode | null {
  return isPdfRefusalCode(code) ? code : null;
}

export const documentExportProcedures = {
  exportStatus: protectedProcedure
    .input(z.object({ documentId: z.string().uuid() }))
    .query(async ({ ctx, input }): Promise<DocumentExportStatus> => {
      const userId = requireUserId(ctx.userId);
      const { pdfOfDocumentEngine, pdfOfDocumentKeep } =
        await import("../services/pdf/run-pdf-verb.js");
      // Independent reads, together (read-performance), each failing on its
      // own: a failed keep read never hides the engine's answer.
      const [engine, keep] = await Promise.allSettled([
        pdfOfDocumentEngine(userId, input.documentId),
        pdfOfDocumentKeep(userId, input.documentId),
      ]);
      // The probe answers `down` for a failed probe; a throw here is a fault.
      if (engine.status === "rejected") {
        // Gone, in the trash or not theirs: one answer, as every read.
        if (
          isVerbRefusal(engine.reason) &&
          engine.reason.code === PDF_REFUSAL_CODES.documentNotReadable
        ) {
          throw new TRPCError({
            code: "NOT_FOUND",
            message: "Document not found",
          });
        }
        throw engine.reason;
      }
      if (keep.status === "rejected") {
        logger.warn(
          { err: keep.reason, documentId: input.documentId },
          "documents.exportStatus: the keep read failed"
        );
      }
      return {
        pdfEngine: engine.value,
        keep: keep.status === "fulfilled" ? keep.value : "unread",
      };
    }),

  exportPdf: protectedProcedure
    .input(
      z.object({
        documentId: z.string().uuid(),
        /** A page's paper choices (`PAGE_PAPER`); the verb checks them. */
        paper: z.record(z.string(), z.string()).optional(),
      })
    )
    .mutation(async ({ ctx, input }): Promise<DocumentPdfExportAnswer> => {
      const userId = requireUserId(ctx.userId);
      // The document's own space is the run's lens; the verb re-reads the
      // document on its floor and decides where the PDF lands itself.
      const document = await loadReadableDocument(userId, input.documentId);
      const { executeCapability } =
        await import("../services/capabilities/execute-capability.js");
      const outcome = await executeCapability({
        verbId: DOCUMENT_PDF_VERB,
        parameters: {
          documentId: input.documentId,
          ...(input.paper ? { paper: input.paper } : {}),
        },
        workspaceId: document.workspaceId ?? null,
        userId,
      });
      return documentPdfAnswer(
        outcome as Parameters<typeof documentPdfAnswer>[0]
      );
    }),
};
