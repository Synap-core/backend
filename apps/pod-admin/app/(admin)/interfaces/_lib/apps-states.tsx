"use client";

/**
 * The states of the app tiles around the list its page lays out (a row or a
 * grid): loading, failed, empty, and one source unread beside the other.
 */
import type { ReactNode } from "react";
import { useT } from "../../../../lib/i18n/locale-provider";
import {
  ResourceRowEmpty,
  ResourceRowError,
  ResourceRowSkeleton,
} from "../../components/resource-row";
import { CATALOGS } from "./copy";
import type { useApps } from "./use-apps";

const BOX =
  "rounded-2xl bg-foreground/[0.04] ring-1 ring-inset ring-foreground/10";

export function AppsStates({
  apps,
  children,
}: {
  apps: ReturnType<typeof useApps>;
  children: ReactNode;
}) {
  const t = useT(CATALOGS);
  if (apps.loading)
    return (
      <div className={BOX}>
        <ResourceRowSkeleton count={2} />
      </div>
    );
  if (apps.failed)
    return (
      <div className={BOX}>
        <ResourceRowError message={t("apps.failed")} onRetry={apps.retry} />
      </div>
    );
  const partial = apps.madeFailed
    ? t("apps.partial.made")
    : apps.connectedFailed
      ? t("apps.partial.connected")
      : null;
  return (
    <>
      {apps.tiles.length > 0
        ? children
        : !partial && (
            <div className={BOX}>
              <ResourceRowEmpty message={t("apps.empty")} />
            </div>
          )}
      {partial && (
        <ResourceRowError compact message={partial} onRetry={apps.retry} />
      )}
    </>
  );
}
