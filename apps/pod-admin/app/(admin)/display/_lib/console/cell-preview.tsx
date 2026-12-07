"use client";

/**
 * A cell drawn in the console's canvas, exactly as its own page draws it
 * (`CellRun`, `/open/cell/<key>`): a module cell in its frame, an HTML page
 * in the page frame. A cell pod admin cannot draw (a built-in, which is host
 * code the app draws; an app's own cell) shows its mark and the door to the
 * app. A failed read says so with Try again, never as "no preview".
 */
import { Box } from "lucide-react";
import { useT } from "../../../../../lib/i18n/locale-provider";
import { trpc } from "../../../../../lib/trpc";
import { OpenInAppLink } from "../../../../_lib/object/open-in-app-link";
import { CellRun, cellRunsHere } from "../../../../open/_views/cell-view";
import { ResourceRowError } from "../../../components/resource-row";
import { CATALOGS } from "../copy";
import { IdentityMark } from "./cell-thumb";

export function CellPreview({
  cellKey,
  title,
}: {
  cellKey: string;
  title: string;
}) {
  const t = useT(CATALOGS);
  const query = trpc.widgetDefinitions.get.useQuery(
    { typeKey: cellKey },
    { retry: false, staleTime: 60_000 }
  );
  const door = <OpenInAppLink type="cell" id={cellKey} />;
  if (query.isLoading) {
    return (
      <div className="h-40 rounded-xl bg-foreground/[0.04] shimmer-pulse" />
    );
  }
  if (query.isError) {
    return (
      <ResourceRowError
        message={t("console.failed")}
        onRetry={() => void query.refetch()}
      />
    );
  }
  if (query.data && cellRunsHere(query.data)) {
    return (
      <CellRun typeKey={cellKey} data={query.data} title={title} door={door} />
    );
  }
  return (
    <div className="flex flex-col items-center gap-3 py-6">
      <div className="h-24">
        <IdentityMark Icon={Box} label={t("preview.none")} />
      </div>
      {door}
    </div>
  );
}
