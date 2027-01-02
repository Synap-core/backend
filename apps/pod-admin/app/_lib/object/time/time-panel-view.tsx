"use client";

/**
 * A document's time panel, drawn from its model (`time-panel-model.ts`);
 * stateless, so every state renders alone (loading, empty, failed, one
 * source failed, offline). It lives in the beside panel's body: the panel's
 * own head (History, Widen, Open as a page, Close) is the host's.
 *
 * The versions lead, a column (`version-history.tsx`); then the feed on the
 * request story's rail (`Item`, the one grammar history rows draw), one short
 * row per act (`time-feed-row.tsx`), a waiting change on top. What has
 * nothing to say is not drawn: no "nothing waits" line, no filter that would
 * narrow nothing. A failed source is said per source with Try again, beside
 * the rows that did answer (ui-composition §2).
 */

import { useId, useState, type ReactNode } from "react";
import { Button } from "@heroui/react";
import { RotateCw, WifiOff } from "lucide-react";
import { viewerTimeZone } from "@synap-core/types/activity";
import type { TFunction } from "@synap-core/types/i18n";
import { formatDate } from "../../../../lib/format";
import { useT } from "../../../../lib/i18n/locale-provider";
import { FilterChip } from "../../../(admin)/components/filter-chip";
import { Item, type Mark } from "../../request/request-story-view";
import { TIME_CATALOGS, type en } from "./copy";
import { TimeFeedRow } from "./time-feed-row";
import {
  SOURCE_KEYS,
  TIME_FILTERS,
  TIME_SHOWN,
  capDays,
  filteredRows,
  timeDays,
  type SourceKey,
  type TimeFilter,
  type TimeModel,
  type TimeRow,
} from "./time-panel-model";

type T = TFunction<typeof en>;

/** The filter's values; "All" is the chip's own neutral. */
const FILTER_VALUES = TIME_FILTERS.filter(
  (f): f is Exclude<TimeFilter, "all"> => f !== "all"
);

export function TimePanelView({
  model,
  filter,
  onFilter,
  online,
  now,
  versions,
}: {
  model: TimeModel;
  filter: TimeFilter;
  onFilter: (next: TimeFilter) => void;
  /** False while the browser is offline: what is shown is what was loaded. */
  online: boolean;
  /** The clock the day groups read; a test passes its own. */
  now?: Date;
  /** The document's versions, a column (`version-history.tsx`). */
  versions: ReactNode;
}) {
  const t = useT(TIME_CATALOGS);
  const [all, setAll] = useState(false);
  const listId = useId();

  const everyFailed =
    model.failed.length === SOURCE_KEYS.length && model.loading.length === 0;
  const stillLoading = model.rows.length === 0 && model.loading.length > 0;

  // The versions lead in every state: they are their own read.
  const panel = (state: "loading" | "failed" | "ok", body: ReactNode) => (
    <div data-time-panel={state} className="flex flex-col gap-3">
      {versions}
      {body}
    </div>
  );

  if (stillLoading && model.failed.length === 0)
    return panel(
      "loading",
      <div
        aria-busy="true"
        aria-label={t("loading")}
        className="flex flex-col gap-3"
      >
        {[0, 1, 2].map((i) => (
          <div key={i} className="flex gap-2">
            <span className="mt-0.5 h-3.5 w-3.5 rounded-full bg-foreground/[0.08] motion-safe:animate-pulse" />
            <div className="flex flex-1 flex-col gap-2">
              <span className="h-3 w-3/4 rounded bg-foreground/[0.06] motion-safe:animate-pulse" />
              <span className="h-3 w-2/5 rounded bg-foreground/[0.06] motion-safe:animate-pulse" />
            </div>
          </div>
        ))}
      </div>
    );

  if (everyFailed)
    return panel(
      "failed",
      <div
        role="alert"
        className="flex flex-col items-start gap-2 type-caption"
      >
        <h3 className="font-medium text-foreground">{t("failed.title")}</h3>
        <p className="text-foreground/70">{t("failed.body")}</p>
        <Button
          size="sm"
          color="primary"
          radius="full"
          startContent={<RotateCw aria-hidden className="h-3.5 w-3.5" />}
          onPress={() => model.failed.forEach((f) => f.retry())}
        >
          {t("retry")}
        </Button>
      </div>
    );

  const shown = filteredRows(model.rows, filter);
  const days = timeDays(shown, viewerTimeZone(), now);
  const total = shown.length;
  const drawn = !all && total > TIME_SHOWN ? capDays(days, TIME_SHOWN) : days;
  // A filter is offered only when it would narrow something.
  const filters =
    filter !== "all" || (model.counts.comments > 0 && model.counts.changes > 0);

  return panel(
    "ok",
    <>
      {!online && (
        <div
          data-time-part="offline"
          role="status"
          className="flex items-center gap-2 rounded-md bg-foreground/[0.05] px-3 py-1.5 type-meta text-foreground/70"
        >
          <WifiOff aria-hidden className="h-3.5 w-3.5" />
          {t("offline")}
        </div>
      )}

      {model.failed.map((f) => (
        <SourceFailed key={f.key} source={f.key} retry={f.retry} t={t} />
      ))}

      {filters && (
        <div data-time-filter-chip="" className="flex">
          <FilterChip<Exclude<TimeFilter, "all">>
            label={t("filter.label")}
            options={FILTER_VALUES.map((f) => ({
              id: f,
              label: t(`filter.${f}` as keyof typeof en),
              count: model.counts[f],
            }))}
            value={filter === "all" ? null : filter}
            allLabel={t("filter.all")}
            allCount={model.counts.all}
            onChange={(next) => {
              onFilter(next ?? "all");
              setAll(false);
            }}
          />
        </div>
      )}

      {total === 0 && model.settled ? (
        <p data-time-part="empty" className="type-caption text-foreground/70">
          {t(filter === "all" ? "empty.feed" : `empty.${filter}`)}
        </p>
      ) : (
        <div id={listId} className="flex flex-col gap-2">
          {drawn.map((day) => (
            <section
              key={day.key}
              data-time-day={day.key}
              aria-label={dayLabel(day.day, t)}
            >
              <h3 className="pb-1 type-meta text-foreground/60">
                {dayLabel(day.day, t)}
              </h3>
              <ol className="flex flex-col">
                {day.rows.map((row, i) => (
                  <Item
                    key={row.key}
                    dense
                    // The row says when itself, beside who.
                    when=""
                    mark={markOf(row)}
                    rail={i < day.rows.length - 1 ? "done" : null}
                    node={row.kind === "waiting" ? "now" : "past"}
                  >
                    <TimeFeedRow row={row} t={t} />
                  </Item>
                ))}
              </ol>
            </section>
          ))}
          {total > TIME_SHOWN && (
            <button
              type="button"
              aria-controls={listId}
              aria-expanded={all}
              data-time-part="show-all"
              onClick={() => setAll((a) => !a)}
              className="self-start rounded-sm py-1 type-meta text-primary underline decoration-primary/40 underline-offset-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
            >
              {all ? t("show.fewer") : t("show.all", { n: total })}
            </button>
          )}
        </div>
      )}
    </>
  );
}

function dayLabel(
  day: { kind: "waiting" | "today" | "yesterday" | "date"; at: string },
  t: T
): string {
  if (day.kind === "waiting") return t("day.waiting");
  if (day.kind === "today") return t("day.today");
  if (day.kind === "yesterday") return t("day.yesterday");
  return formatDate(day.at);
}

/** The rail's mark: a waiting change is "now", a refused act is muted. */
function markOf(row: TimeRow): Mark {
  switch (row.kind) {
    case "waiting":
      return "now";
    case "act":
      return row.act.off ? "wait" : "done";
    case "comment":
      return "unread";
  }
}

function SourceFailed({
  source,
  retry,
  t,
}: {
  source: SourceKey;
  retry: () => void;
  t: T;
}) {
  return (
    <div
      data-time-part="source-failed"
      data-time-source={source}
      role="alert"
      className="flex flex-wrap items-center gap-2 type-meta text-status-stale"
    >
      <span>{t(`source.${source}` as keyof typeof en)}</span>
      <button
        type="button"
        onClick={retry}
        className="rounded-sm underline decoration-current/40 underline-offset-2 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
      >
        {t("retry")}
      </button>
    </div>
  );
}
