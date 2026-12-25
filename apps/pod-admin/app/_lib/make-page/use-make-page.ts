"use client";

/**
 * The ONE mutation behind every "Make a page" door (the sheet, the page's
 * "Regenerate"): `documents.makePage`, then the reads it moves again.
 */

import { trpc } from "../../../lib/trpc";

export type PageLook = "page" | "slides" | "report";
export const PAGE_LOOKS: readonly PageLook[] = ["page", "slides", "report"];

export function useMakePage() {
  const utils = trpc.useUtils();
  return trpc.documents.makePage.useMutation({
    onSuccess: (made) => {
      // The made page, and the line that says where it came from.
      void utils.documents.get.invalidate({ documentId: made.pageId });
      void utils.documents.pageSource.invalidate({ documentId: made.pageId });
      void utils.documents.list.invalidate();
    },
  });
}
