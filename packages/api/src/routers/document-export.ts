/**
 * A document's EXPORT doors (`documents.exportStatus`, `documents.exportPdf`),
 * what a document page's Export menu reads and starts. Spread into
 * `documentsRouter`; kept in their own module so the document read and edit
 * doors stay as they are.
 *
 *   exportStatus  whether the pod's PDF engine can take work now (`off`: not
 *                 turned on on this pod; `down`: on but not answering). The
 *                 page disables "PDF on the pod" WITH this reason, never
 *                 silently; printing from the browser needs no engine.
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

/** The verb a document's "PDF on the pod" runs. */
export const DOCUMENT_PDF_VERB = "pdf.from_document";

/** What a page shows after "PDF on the pod". */
export type DocumentPdfExportAnswer =
  | { status: "created"; fileEntityId: string; title: string }
  | { status: "proposed"; proposalId: string | null; reviewUrl: string | null }
  | {
      status: "failed";
      /**
       * The refusal's machine code (`PDF_ENGINE_OFF`, `DOCUMENT_NOT_READABLE`,
       * `NOT_A_TEXT_DOCUMENT`, …) for the page's own words; `null` when the
       * failure carried none.
       */
      code: string | null;
      /** The door's own sentence: a detail, never the headline. */
      detail: string;
    };

/**
 * The code a PDF refusal carries in its sentence (`refuse` in
 * `services/pdf/stirling-client.ts` ends every message with `[CODE]`, because
 * the capability result drops `VerbRefusal.code`).
 */
export function refusalCodeOf(message: string): string | null {
  return /\[([A-Z][A-Z0-9_]*)\]\s*$/.exec(message)?.[1] ?? null;
}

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
        code: outcome.reasonCode ?? null,
        detail: outcome.reason ?? "",
      };
    default: {
      const detail = outcome.message ?? "";
      return { status: "failed", code: refusalCodeOf(detail), detail };
    }
  }
}

export const documentExportProcedures = {
  exportStatus: protectedProcedure.query(async () => {
    const { probePdfEngine } =
      await import("../services/pdf/stirling-client.js");
    return { pdfEngine: await probePdfEngine() };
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
