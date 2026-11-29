"use client";

/**
 * The keys a "Change what it may do" door starts from, for this viewer
 * (`listedKeyFor`): their own read (`apiKeys.list`), and for a pod admin the
 * pod's (`apiKeys.adminListAll`), since the owner and every pod admin may
 * change any key (founder decision 2, 29 Nov 2026). The console role only
 * decides what is OFFERED; `apiKeys.setGrants` re-checks it on the server.
 *
 * Nothing is found until both reads are in (`ready`); `error` is the first
 * read that failed, never folded into "not yours".
 */

import { trpc } from "../../../../lib/trpc";
import { useConsoleRole } from "../../components/side-nav-role";
import { listedKeyFor, type ListedKey } from "./key-edit-model";

export interface ListedKeysRead {
  readonly ready: boolean;
  /** The key to start from, or undefined (not read yet, or not the viewer's). */
  readonly find: (keyId: string) => ListedKey | undefined;
  readonly error: { readonly message: string } | null;
  readonly refetch: () => void;
}

export function useListedKeys(): ListedKeysRead {
  const isAdmin = useConsoleRole() === "admin";
  const own = trpc.apiKeys.list.useQuery(undefined, { staleTime: 30_000 });
  const pod = trpc.apiKeys.adminListAll.useQuery(undefined, {
    staleTime: 30_000,
    enabled: isAdmin,
  });
  const error = own.error ?? (isAdmin ? pod.error : null) ?? null;
  const ownRows = own.data as readonly ListedKey[] | undefined;
  const podRows = isAdmin
    ? ((pod.data as readonly ListedKey[] | undefined) ?? null)
    : null;
  const ready = ownRows !== undefined && (!isAdmin || podRows !== null);
  return {
    ready,
    find: (keyId) =>
      ready && ownRows ? listedKeyFor(keyId, ownRows, podRows) : undefined,
    error,
    refetch: () => {
      void own.refetch();
      if (isAdmin) void pod.refetch();
    },
  };
}

/** One key's read: `useListedKeys`, narrowed to `keyId`. */
export function useListedKey(keyId: string): {
  readonly ready: boolean;
  readonly listed: ListedKey | undefined;
  readonly error: { readonly message: string } | null;
  readonly refetch: () => void;
} {
  const read = useListedKeys();
  return {
    ready: read.ready,
    listed: read.find(keyId),
    error: read.error,
    refetch: read.refetch,
  };
}
