"use client";

/**
 * The ONE mutation behind every "Make a page" door (the Page panel, the page's
 * "Regenerate"): `documents.makePage`, then the reads it moves again.
 */

import { trpc } from "../../../lib/trpc";

export function useMakePage() {
  const utils = trpc.useUtils();
  return trpc.documents.makePage.useMutation({
    onSuccess: (made) => {
      // The made page, and the line that says where it came from.
      void utils.documents.get.invalidate({ documentId: made.pageId });
      void utils.documents.getAt.invalidate({ documentId: made.pageId });
      void utils.documents.pageSource.invalidate({ documentId: made.pageId });
      void utils.documents.madePages.invalidate();
      // Whoever has the page now has an older version of it.
      void utils.shares.listPageShares.invalidate({ documentId: made.pageId });
      void utils.shares.pageSending.invalidate({ documentId: made.pageId });
      void utils.documents.list.invalidate();
    },
  });
}
