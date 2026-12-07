"use client";

/**
 * A cell drawn in the console's canvas, exactly as its own page draws it
 * (`CellRun`, `/open/cell/<key>`): a module cell in its frame, an HTML page
 * in the page frame. When it is not drawn, ONE of three states says why
 * (`PreviewState`, founder, 7 Dec 2026), never one as another:
 *
 *   - nothing to show: the cell is made for a subject (a record, a view, a
 *     document: `cellSubjectOf`) and the preview has none to give it; the
 *     caller's action gives it one (Real data, Used by);
 *   - couldn't read it: the read failed, with Try again;
 *   - drawn by the app only: a built-in (host code the app draws) or an
 *     app's own cell, with the door to the app.
 */
import { Box } from "lucide-react";
import { useT } from "../../../../../lib/i18n/locale-provider";
import { trpc } from "../../../../../lib/trpc";
import { OpenInAppLink } from "../../../../_lib/object/open-in-app-link";
import { CellRun, cellRunsHere } from "../../../../open/_views/cell-view";
import { CATALOGS } from "../copy";
import { cellSubjectOf } from "./cell-subject";
import { PreviewState } from "./preview-state";

export function CellPreview({
  cellKey,
  title,
  invite,
}: {
  cellKey: string;
  title: string;
  /** Nothing to show: the action that gives the cell a subject. */
  invite?: { label: string; onPress: () => void } | null;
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
      <PreviewState
        kind="failed"
        Icon={Box}
        title={t("preview.failed")}
        body={t("state.failed.body")}
        onRetry={() => void query.refetch()}
      />
    );
  }
  if (query.data && cellRunsHere(query.data)) {
    const subject = cellSubjectOf(
      (query.data as { contentKind?: unknown }).contentKind
    );
    if (subject) {
      return (
        <PreviewState
          kind="empty"
          Icon={Box}
          title={t("state.empty.title")}
          body={t("state.empty.body", { what: subject })}
          action={invite}
        />
      );
    }
    return (
      <CellRun typeKey={cellKey} data={query.data} title={title} door={door} />
    );
  }
  return (
    <PreviewState
      kind="app"
      Icon={Box}
      title={t("state.app.title")}
      body={t("state.app.body")}
      door={door}
    />
  );
}
