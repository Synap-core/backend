"use client";

/**
 * Whether a document's page draws a waiting text edit INSIDE its own editor
 * (frame contract 54, plan 8516bc85 slice 2). The document page provides this
 * only when the bundle's editor draws the document (`useDrawsCell`), it is
 * text the editor opens, and no past version is shown; the request body
 * (`ProposalReviewBody`, `place="object"`) reads it and hands the edit to the
 * editor's frame (`ProposedDocumentEditRendered`). Absent (no bundle, an HTML
 * page, a past version), the body draws today's diff page. The frame itself
 * still checks the cell declared `proposed-edit` (`CellByKey`), so an older
 * cell falls back too.
 */

import { createContext, useContext } from "react";
import type { RendererSubject } from "@synap-core/types/renderer-resolution";

export interface InlineDocumentEdit {
  /** The document the page shows (`documentType` picks the cell). */
  subject: Extract<RendererSubject, { kind: "document" }>;
  workspaceId: string | null;
  title: string;
}

const InlineDocumentEditContext = createContext<InlineDocumentEdit | null>(
  null
);

export const InlineDocumentEditProvider = InlineDocumentEditContext.Provider;

export function useInlineDocumentEdit(): InlineDocumentEdit | null {
  return useContext(InlineDocumentEditContext);
}
