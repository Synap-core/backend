"use client";

/**
 * The two reads behind the app tiles, one hook for Interfaces and its Apps
 * page (`apps-model.ts`). Each read fails on its own: what could be read is
 * drawn and the other is said; both failed is an error, never "no app".
 */
import { useMemo } from "react";
import { trpc } from "../../../../lib/trpc";
import { appTiles } from "./apps-model";

export function useApps() {
  const made = trpc.apps.madeOnPod.useQuery(undefined, { staleTime: 30_000 });
  const yours = trpc.preferences.yourApps.useQuery(undefined, {
    staleTime: 60_000,
  });
  const records = made.data?.records;
  const madeFailed = made.isError || records?.status === "error";
  const connectedFailed = yours.isError;
  const tiles = useMemo(
    () =>
      appTiles({
        made: records?.status === "ok" ? records.rows : [],
        connected: yours.data?.externalApps ?? [],
      }),
    [records, yours.data]
  );
  return {
    tiles,
    loading: made.isLoading || yours.isLoading,
    madeFailed,
    connectedFailed,
    failed: madeFailed && connectedFailed,
    retry: () => {
      void made.refetch();
      void yours.refetch();
    },
  };
}
