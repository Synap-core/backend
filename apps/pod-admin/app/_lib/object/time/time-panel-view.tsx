"use client";

/**
 * A document's time panel, drawn from its model (`time-panel-model.ts`);
 * stateless, so every state renders alone (loading, empty, failed, one
 * source failed, offline). It lives in the beside panel's body: the panel's
 * own head (Time, Open as a page, Close) is the host's.
 *
 * Rows ride the request story's rail (`Item`, `.rq-mark-*`): the one grammar
 * the object's history line draws, so the two never disagree about a mark.
 * A past act is the history line's own `ActBody` (one act, one row; who
 * filed it, who decided it, its Undo). A waiting change is decided on its
 * request page, with the ONE decision bar (`request/decision-bar.tsx`): the
 * row is a door to it, never a second set of verbs.
 *
 * State is a mark: a waiting change leads under "Waiting for you"; a
 * refused act is muted; a failed source is said per source with Try again,
 * beside the rows that did answer (ui-composition §2).
 */

import { useId, useState } from "react";
import { Button } from "@heroui/react";
import {
  ArrowUpRight,
  Clock,
  MessageSquare,
  PenLine,
  RotateCw,
  WifiOff,
} from "lucide-react";
import { viewerTimeZone } from "@synap-core/types/activity";
import type { TFunction } from "@synap-core/types/i18n";
import { formatDate, formatRelative } from "../../../../lib/format";
import { useT } from "../../../../lib/i18n/locale-provider";
import { openIn } from "../../../../lib/open-in";
import { Item, type Mark } from "../../request/request-story-view";
import { HISTORY_LINE_CATALOGS } from "../history/copy";
import { ActBody } from "../history/history-line";
import { TIME_CATALOGS, type en } from "./copy";
import {
  TIME_FILTERS,
  TIME_SHOWN,
  capDays,
  filteredRows,
  timeDays,
  type SourceKey,
  type TimeActor,
  type TimeFilter,
  type TimeModel,
  type TimeRow,
} from "./time-panel-model";

type T = TFunction<typeof en>;

export function TimePanelView({
  model,
  filter,
  onFilter,
  online,
  now,
}: {
  model: TimeModel;
  filter: TimeFilter;
  onFilter: (next: TimeFilter) => void;
  /** False while the browser is offline: what is shown is what was loaded. */
  online: boolean;
  /** The clock the day groups read; a test passes its own. */
  now?: Date;
}) {
  const t = useT(TIME_CATALOGS);
  const [all, setAll] = useState(false);
  const listId = useId();

  const everyFailed = model.failed.length === 4 && model.loading.length === 0;
  const stillLoading = model.rows.length === 0 && model.loading.length > 0;

  if (stillLoading && model.failed.length === 0)
    return (
      <div
        data-time-panel="loading"
        aria-busy="true"
        aria-label={t("loading")}
        className="flex flex-col gap-4"
      >
        {[0, 1, 2].map((i) => (
          <div key={i} className="flex gap-3">
            <span className="mt-1 h-3 w-3 rounded-full bg-foreground/[0.08] motion-safe:animate-pulse" />
            <div className="flex flex-1 flex-col gap-2">
              <span className="h-3 w-3/4 rounded bg-foreground/[0.06] motion-safe:animate-pulse" />
              <span className="h-3 w-2/5 rounded bg-foreground/[0.06] motion-safe:animate-pulse" />
            </div>
          </div>
        ))}
      </div>
    );

  if (everyFailed)
    return (
      <div
        data-time-panel="failed"
        role="alert"
        className="flex flex-col items-start gap-2 text-[13px]"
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
  const capped = !all && total > TIME_SHOWN;
  const drawn = capped ? capDays(days, TIME_SHOWN) : days;
  const nothingAtAll = model.settled && model.rows.length === 0;

  return (
    <div data-time-panel="ok" className="flex flex-col gap-4">
      {!online && (
        <div
          data-time-part="offline"
          role="status"
          className="flex items-center gap-2 rounded-md bg-foreground/[0.05] px-3 py-1.5 text-[12px] text-foreground/70"
        >
          <WifiOff aria-hidden className="h-3.5 w-3.5" />
          {t("offline")}
        </div>
      )}

      {model.failed.map((f) => (
        <SourceFailed key={f.key} source={f.key} retry={f.retry} t={t} />
      ))}

      {model.waitingCount > 0 ? (
        <div
          data-time-part="waiting-count"
          className="inline-flex w-fit items-center gap-1.5 rounded-full border border-dashed border-primary/70 px-2.5 py-0.5 text-[12.5px] rq-ink"
        >
          <PenLine aria-hidden className="h-3.5 w-3.5" />
          {t("head.waiting", { n: model.waitingCount })}
        </div>
      ) : (
        model.settled &&
        model.rows.length > 0 && (
          <p
            data-time-part="clear"
            className="text-[12.5px] text-foreground/70"
          >
            {t("head.clear")}
          </p>
        )
      )}

      <div
        role="group"
        aria-label={t("filter.label")}
        className="flex flex-wrap gap-1.5"
      >
        {TIME_FILTERS.map((f) => (
          <Button
            key={f}
            size="sm"
            radius="full"
            variant={filter === f ? "solid" : "flat"}
            color={filter === f ? "primary" : "default"}
            aria-pressed={filter === f}
            data-time-filter={f}
            onPress={() => {
              onFilter(f);
              setAll(false);
            }}
          >
            {t(`filter.${f}` as keyof typeof en)}
            <span
              data-time-count={model.counts[f]}
              className="ml-1 tabular-nums opacity-70"
            >
              {model.counts[f]}
            </span>
          </Button>
        ))}
      </div>

      {nothingAtAll ? (
        <div data-time-part="empty" className="flex flex-col gap-1 text-[13px]">
          <h3 className="font-medium text-foreground">{t("empty.title")}</h3>
          <p className="text-foreground/70">{t("empty.body")}</p>
        </div>
      ) : total === 0 && model.settled ? (
        <p
          data-time-part="empty-filter"
          className="text-[13px] text-foreground/70"
        >
          {t(
            `empty.${filter === "all" ? "changes" : filter}` as keyof typeof en
          )}
        </p>
      ) : (
        <div id={listId} className="flex flex-col">
          {drawn.map((day) => (
            <section
              key={day.key}
              data-time-day={day.key}
              aria-label={dayLabel(day.day, t)}
            >
              <h3 className="pb-1 pt-2 text-[12px] text-foreground/60">
                {dayLabel(day.day, t)}
              </h3>
              <ol className="flex flex-col">
                {day.rows.map((row, i) => (
                  <Item
                    key={row.key}
                    when={
                      row.kind === "waiting"
                        ? t("when.now")
                        : formatRelative(row.at)
                    }
                    mark={markOf(row)}
                    rail={i < day.rows.length - 1 ? "done" : null}
                    node={row.kind === "waiting" ? "now" : "past"}
                  >
                    <TimeEntry row={row} t={t} />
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
              className="self-start rounded-sm py-2 text-[12.5px] text-primary underline decoration-primary/40 underline-offset-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
            >
              {all ? t("show.fewer") : t("show.all", { n: total })}
            </button>
          )}
        </div>
      )}
    </div>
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
    case "version":
      return "done";
    case "comment":
      return "unread";
  }
}

function actorName(actor: TimeActor, t: T): string {
  if (actor.you) return t("actor.you");
  if (actor.name) return actor.name;
  if (actor.kind === "agent") return t("actor.agent");
  if (actor.kind === "pod") return t("actor.pod");
  return t("actor.person");
}

/** One row of the feed. A past act is the history line's own body. */
function TimeEntry({ row, t }: { row: TimeRow; t: T }) {
  const history = useT(HISTORY_LINE_CATALOGS);
  switch (row.kind) {
    case "act":
      return <ActBody act={row.act} t={history} />;
    case "waiting":
      return (
        <div data-time-row="waiting" className="flex flex-col gap-1.5">
          <div className="flex items-start gap-1.5 text-[13px] text-foreground">
            <PenLine
              aria-hidden
              className="mt-0.5 h-3.5 w-3.5 shrink-0 rq-ink"
            />
            <span>{t("waiting.line", { who: actorName(row.actor, t) })}</span>
          </div>
          <div className="text-[12.5px] text-foreground/70">{row.heading}</div>
          <div>
            <Button
              as="a"
              href={
                openIn({
                  kind: "object",
                  objectKind: "proposal",
                  id: row.proposalId,
                }).href
              }
              size="sm"
              color="primary"
              radius="full"
              endContent={<ArrowUpRight aria-hidden className="h-3.5 w-3.5" />}
            >
              {t("waiting.review")}
            </Button>
          </div>
        </div>
      );
    case "version":
      return (
        <div data-time-row="version" className="flex flex-col gap-1">
          <div className="flex items-start gap-1.5 text-[13px] text-foreground/90">
            <Clock
              aria-hidden
              className="mt-0.5 h-3.5 w-3.5 shrink-0 text-foreground/60"
            />
            <span>
              {row.actor.kind === "pod"
                ? t("version.pod")
                : t("version.line", { who: actorName(row.actor, t) })}
            </span>
          </div>
          <div className="text-[12px] text-foreground/65">
            {row.message ?? t("version.number", { n: row.version })}
          </div>
        </div>
      );
    case "comment":
      return (
        <div data-time-row="comment" className="flex flex-col gap-1">
          <div className="flex items-start gap-1.5 text-[13px] text-foreground/90">
            <MessageSquare
              aria-hidden
              className="mt-0.5 h-3.5 w-3.5 shrink-0 text-foreground/60"
            />
            <span>{t("comment.line", { who: actorName(row.actor, t) })}</span>
          </div>
          <blockquote className="border-l-2 border-foreground/15 pl-2 text-[12.5px] text-foreground/70">
            {row.quote}
          </blockquote>
          {row.replies > 0 && (
            <div className="text-[12px] text-foreground/60">
              {t("comment.replies", { n: row.replies })}
            </div>
          )}
        </div>
      );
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
      className="flex flex-wrap items-center gap-2 text-[12.5px] text-status-stale"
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
