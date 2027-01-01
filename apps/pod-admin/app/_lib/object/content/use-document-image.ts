"use client";

import type { DocumentImageAnswer } from "@synap-core/types/cell-bridge";
import { trpc } from "../../../../lib/trpc";

/** One image of a body, as its reader asks for it. */
export interface DocumentImageRead {
  answer: DocumentImageAnswer | undefined;
  /** The read itself failed (the pod did not answer). */
  failed: boolean;
  retry: () => void;
}

export interface DocumentImageAsk {
  /** The stored document the text is of: only its own addresses are fetched. */
  documentId: string | null;
  /** The person asked for another site's image. */
  load: boolean;
  enabled: boolean;
}

/**
 * One image of a markdown body, read by the pod as the viewer
 * (`documents.image`): the page itself loads no address a text names. Kept in
 * memory only (`lib/query-persist.ts`).
 */
export function useDocumentImage(
  src: string,
  { documentId, load, enabled }: DocumentImageAsk
): DocumentImageRead {
  const query = trpc.documents.image.useQuery(
    {
      src,
      ...(documentId ? { documentId } : {}),
      ...(load ? { load: true } : {}),
    },
    { enabled, retry: false, staleTime: 10 * 60_000 }
  );
  return {
    answer: query.data,
    failed: query.isError,
    retry: () => void query.refetch(),
  };
}
