"use client";

/**
 * The reads behind a document's versions (`versions-model.ts`): its releases
 * and every row, through the ONE list door (`documents.versions.list`). The
 * page's release mark and the time panel call this with the same inputs, so
 * one cache answers both. No content is read here: a version's text is read
 * only when someone opens it (`documents.getAt`).
 */

import { useMemo } from "react";
import { trpc } from "../../../../lib/trpc";
import {
  versionsModel,
  type VersionListPage,
  type VersionsModel,
  type VersionsRead,
} from "./versions-model";

/** Rows one page of revisions asks for. */
export const VERSIONS_PAGE = 50;
/** Releases one read asks for (the door's maximum). */
export const RELEASES_READ = 100;

interface ReadLike {
  isError: boolean;
  refetch: () => unknown;
}

function readOf(
  query: ReadLike,
  pages: VersionListPage[] | undefined
): VersionsRead {
  if (query.isError)
    return {
      status: "failed",
      retry: () => void query.refetch(),
      pages: pages ?? null,
    };
  return pages ? { status: "ok", pages } : { status: "loading" };
}

export interface DocumentVersions {
  model: VersionsModel;
  /** Read the next page of older revisions (no-op while one is read). */
  loadMore: () => void;
  loadingMore: boolean;
  /** The pod says this reader may make a release (false until it has said). */
  canRelease: boolean;
}

/**
 * May this reader make a release of the document? The pod's answer
 * (`canRelease` on the release read: the same input as the panel's, so one
 * cache answers both). Not `known` until it has said (or when the read failed).
 */
export function useCanRelease(documentId: string | null): {
  known: boolean;
  can: boolean;
} {
  const releases = trpc.documents.versions.list.useQuery(
    { documentId: documentId ?? "", kind: "release", limit: RELEASES_READ },
    { staleTime: 30_000, enabled: !!documentId }
  );
  const said = releases.data?.canRelease;
  return { known: typeof said === "boolean", can: said === true };
}

export function useDocumentVersions(
  documentId: string,
  viewerId: string | null
): DocumentVersions {
  const releases = trpc.documents.versions.list.useQuery(
    { documentId, kind: "release", limit: RELEASES_READ },
    { staleTime: 30_000 }
  );
  const all = trpc.documents.versions.list.useInfiniteQuery(
    { documentId, kind: "all", limit: VERSIONS_PAGE },
    { staleTime: 30_000, getNextPageParam: (last) => last.nextCursor }
  );
  const model = useMemo(
    () =>
      versionsModel(
        {
          releases: readOf(
            releases,
            releases.data
              ? [releases.data as unknown as VersionListPage]
              : undefined
          ),
          all: readOf(
            all,
            all.data
              ? (all.data.pages as unknown as VersionListPage[])
              : undefined
          ),
        },
        viewerId
      ),
    // The query objects change identity every render; their data is the key.
    [releases.data, releases.isError, all.data, all.isError, viewerId]
  );
  return {
    model,
    loadMore: () => {
      if (all.hasNextPage && !all.isFetchingNextPage) void all.fetchNextPage();
    },
    loadingMore: all.isFetchingNextPage,
    canRelease: releases.data?.canRelease === true,
  };
}
