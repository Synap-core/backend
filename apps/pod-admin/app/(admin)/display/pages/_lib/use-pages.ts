"use client";

/**
 * The Pages section's read, ONE hook for the sidebar's tree and the gallery:
 * `documents.adminListPages` (pod admin, every space), with the filters from
 * the address: the search (the frame's box), `?space=` (the page's space, or
 * pod-wide) and `?attached=` (carried by an object or not).
 */
import { keepPreviousData } from "@tanstack/react-query";
import { useEffect } from "react";
import { redirectToLoginIfUnauthorized } from "../../../../../lib/auth-redirect";
import { trpc } from "../../../../../lib/trpc";
import { POD_WIDE_SPACE } from "../../_lib/console/console-filters";
import { useConsoleQuery } from "../../_lib/console/use-console-query";
import { useDisplaySearch } from "../../_lib/display-shell";
import {
  pagesFilterInput,
  type AdminPageRow,
  type AttachedFilter,
} from "./pages-model";

/** The address's name of the Attached filter. */
export const ATTACHED_PARAM = "attached";
export const PAGES_LIMIT = 24;

function attachedOf(raw: string | null): AttachedFilter | null {
  return raw === "yes" || raw === "no" ? raw : null;
}

export function usePages({
  offset = 0,
  enabled = true,
}: { offset?: number; enabled?: boolean } = {}) {
  const search = useDisplaySearch();
  const { space, param } = useConsoleQuery();
  const attached = attachedOf(param(ATTACHED_PARAM));
  const workspaceId =
    space === null ? undefined : space === POD_WIDE_SPACE ? null : space;
  const page = trpc.documents.adminListPages.useQuery(
    {
      limit: PAGES_LIMIT,
      offset,
      ...(search ? { search } : {}),
      ...pagesFilterInput({ type: null, attached }),
      ...(workspaceId !== undefined ? { workspaceId } : {}),
    },
    { placeholderData: keepPreviousData, staleTime: 15_000, enabled }
  );
  useEffect(() => {
    if (page.error) redirectToLoginIfUnauthorized(page.error);
  }, [page.error]);
  return {
    page,
    rows: (page.data?.items ?? []) as AdminPageRow[],
    total: page.data?.total ?? null,
    attached,
    filtered: !!search || space !== null || attached !== null,
  };
}
