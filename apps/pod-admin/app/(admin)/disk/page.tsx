"use client";

/**
 * Pod › Storage — where this pod's disk is heading and what frees room on it
 * (ui-design 2b7e9075, design 427051bd §6). The forecast is the bundle's
 * `forecast` cell (`pod.forecasts`); the actions go through the one host
 * door (`podHealth.requestAction`). Pod admins only, like Pod health.
 */

import { useEffect } from "react";
import { redirectToLoginIfUnauthorized } from "../../../lib/auth-redirect";
import { useT } from "../../../lib/i18n/locale-provider";
import { trpc } from "../../../lib/trpc";
import { bundleCellPlacement } from "../../_lib/bundle-cell/placement";
import { PageHeader, PageShell } from "../components/page-header";
import { parsePodHealth } from "../health/_lib/health-model";
import { useHostActions } from "../health/_lib/use-host-actions";
import { STORAGE_CATALOGS } from "./_lib/copy";
import { DiskUseSection } from "./_lib/disk-use";
import {
  FORECAST_CELL,
  ForecastSection,
  RoomSection,
  type RoomState,
  StorageStateLine,
  storageState,
} from "./_lib/storage-view";

export default function StoragePage() {
  const t = useT(STORAGE_CATALOGS);
  const status = trpc.renderers.status.useQuery(undefined, { retry: false });
  const health = trpc.podHealth.get.useQuery(undefined, {
    refetchInterval: 60_000,
    staleTime: 30_000,
    retry: false,
  });
  useEffect(() => {
    if (health.isError) redirectToLoginIfUnauthorized(health.error);
  }, [health.isError, health.error]);
  const storage = trpc.podHealth.storage.useQuery(undefined, {
    staleTime: 5 * 60_000,
    retry: false,
  });
  const hostActions = useHostActions();

  const view = health.data ? parsePodHealth(health.data) : null;
  const retry = () => void health.refetch();
  const room: RoomState = health.isLoading
    ? { kind: "loading" }
    : health.isError || !health.data
      ? { kind: "failed", onRetry: retry }
      : view
        ? { kind: "ready", view }
        : { kind: "unreadable", onRetry: retry };

  return (
    <PageShell>
      <PageHeader title={t("title")} description={t("description")} />
      <div className="flex flex-col gap-4">
        <StorageStateLine state={storageState(view)} />
        <ForecastSection
          placement={bundleCellPlacement(status, FORECAST_CELL)}
          onRetry={() => void status.refetch()}
        />
        <DiskUseSection
          state={
            storage.isLoading
              ? { kind: "loading" }
              : storage.isError || !storage.data
                ? { kind: "failed", onRetry: () => void storage.refetch() }
                : { kind: "ready", usage: storage.data }
          }
        />
        <RoomSection state={room} handlers={hostActions} />
      </div>
    </PageShell>
  );
}
