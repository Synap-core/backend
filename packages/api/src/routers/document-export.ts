/**
 * A document's EXPORT doors (`documents.exportStatus`, `documents.exportPdf`),
 * what a document page's Export menu reads and starts. Spread into
 * `documentsRouter`; kept in their own module so the document read and edit
 * doors stay as they are.
 *
 *   exportStatus  whether the pod's PDF engine can take work now (`off`: not
 *                 turned on on this pod; `down`: on but not answering), and,
 *                 given a document, whether its PDF would be KEPT for this
 *                 person (`keep`: `read_only` = they read the document's
 *                 space but may not add to it; the run's own step 3,
 *                 `pdfOfDocumentKeep`). The page disables "PDF on the pod"
 *                 WITH this reason, never silently; printing from the browser
 *                 needs no engine and no write.
 *   exportPdf     runs `pdf.from_document` through the ONE governed capability
 *                 door (`executeCapability`), as the signed-in person: the
 *                 verb reads the document on its own floor, homes the new file
 *                 where the document is read, and links it `derived_from` the
 *                 document's entity. The answer is narrowed to what a page
 *                 shows: the file made (or the proposal filed), or the typed
 *                 reason it was not.
 */
import { z } from "zod";
import { protectedProcedure } from "../trpc.js";
import { requireUserId } from "../utils/user-scoped.js";
import { loadReadableDocument } from "../utils/document-edit-access.js";
import type { PdfEngineState } from "../services/pdf/stirling-client.js";
import {
  isPdfRefusalCode,
  type PdfRefusalCode,
} from "../services/pdf/refusal-codes.js";

/** The verb a document's "PDF on the pod" runs. */
export const DOCUMENT_PDF_VERB = "pdf.from_document";

/** What a page shows after "PDF on the pod". */
export type DocumentPdfExportAnswer =
  | { status: "created"; fileEntityId: string; title: string }
  | { status: "proposed"; proposalId: string | null; reviewUrl: string | null }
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
   * Given a document: would its PDF be kept for this person? `read_only` =
   * they read the document's space but may not add to it, so the run would
   * be refused before the engine (`PDF_RESULT_NOT_KEPT`). Absent when no
   * document was named.
   */
  keep?: "ok" | "read_only";
}

function pdfCodeOf(code: string | undefined): PdfRefusalCode | null {
  return isPdfRefusalCode(code) ? code : null;
}

export const documentExportProcedures = {
  exportStatus: protectedProcedure
    .input(z.object({ documentId: z.string().uuid() }).optional())
    .query(async ({ ctx, input }): Promise<DocumentExportStatus> => {
      const { probePdfEngine } =
        await import("../services/pdf/stirling-client.js");
      if (!input) return { pdfEngine: await probePdfEngine() };
      const userId = requireUserId(ctx.userId);
      const { pdfOfDocumentKeep } =
        await import("../services/pdf/run-pdf-verb.js");
      // Independent reads, together (read-performance).
      const [pdfEngine, keep] = await Promise.all([
        probePdfEngine(),
        pdfOfDocumentKeep(userId, input.documentId),
      ]);
      return { pdfEngine, keep };
    }),

  exportPdf: protectedProcedure
    .input(z.object({ documentId: z.string().uuid() }))
    .mutation(async ({ ctx, input }): Promise<DocumentPdfExportAnswer> => {
      const userId = requireUserId(ctx.userId);
      // The document's own space is the run's lens; the verb re-reads the
      // document on its floor and decides where the PDF lands itself.
      const document = await loadReadableDocument(userId, input.documentId);
      const { executeCapability } =
        await import("../services/capabilities/execute-capability.js");
      const outcome = await executeCapability({
        verbId: DOCUMENT_PDF_VERB,
        parameters: { documentId: input.documentId },
        workspaceId: document.workspaceId ?? null,
        userId,
      });
      return documentPdfAnswer(
        outcome as Parameters<typeof documentPdfAnswer>[0]
      );
    }),
};
