"use client";

/**
 * One record's history (`/history?entity=`, its history line's "Show all N
 * changes"): the line's OWN read, `activity.list({ subject })`, folded by
 * the line's own derivation (`historyActs`), so this page lists exactly the
 * N acts the line counted (one number, one source). Before 14 Dec 2026 it
 * read `proposals.list({ subject })`: every request that read showed is a
 * row of `activity.list` for the subject too (each proposal about it, at any
 * status, with its decision when one was taken), so nothing was lost.
 *
 * A range narrows it (time plan 298c8e20 slice 10): the ONE range chip,
 * "All time" by default (no bound: the subject index keeps the read cheap),
 * else a named range cut in the viewer's zone, passed as `since`/`until`.
 *
 * States, one at a time: loading, failed (Retry), empty (none recorded, or
 * none in the range), a failed refresh above the rows last read, a failed
 * older page beside the rows already shown.
 */

import { Button } from "@heroui/react";
import { useRouter, useSearchParams } from "next/navigation";
import { useMemo, useState } from "react";
import type { TFunction } from "@synap-core/types/i18n";
import {
  activityActorName,
  viewerTimeZone,
  type ActivityActor,
  type ActivityRow,
} from "@synap-core/types/activity";
import {
  isTimeRangePreset,
  resolveRange,
  type TimeRangePreset,
} from "@synap-core/types/time";
import type { WorkEntry } from "@synap-core/types/work-view";
import { useT } from "../../../../lib/i18n/locale-provider";
import { openIn } from "../../../../lib/open-in";
import { trpc } from "../../../../lib/trpc";
import {
  ResourceRowEmpty,
  ResourceRowError,
  ResourceRowSkeleton,
} from "../../components/resource-row";
import { FilterRow } from "../../components/filter-chip";
import { TimelineList } from "../../../_lib/timeline/timeline-list";
import { historyActEntry } from "../../../_lib/timeline/timeline-model";
import {
  historyActs,
  type HistoryAct,
} from "../../../_lib/object/history/history-line-model";
import {
  HISTORY_LINE_CATALOGS,
  type en as lineEn,
} from "../../../_lib/object/history/copy";
import { HAPPENED_CATALOGS } from "../../../_lib/happened/copy";
import { HAPPENED_RANGE_PARAM } from "../../../_lib/happened/happened-model";
import { ObjectRangeChip } from "../../../_lib/happened/range-chip";
import { UndoDecisionButton } from "../../../_lib/receipt/decision-receipt-toast";
import { en, fr } from "./copy";

const CATALOGS = { en, fr };
/** Rows shown before "Show all". */
const FIRST_ROWS = 10;
/** One read of the ledger. */
const PAGE_SIZE = 50;

/** `?range=` on an object's history: a named range, else All time (null). */
export function objectRangeOf(
  raw: string | null | undefined
): TimeRangePreset | null {
  return isTimeRangePreset(raw) ? raw : null;
}

/** The read's bounds for a range, in `tz`; none for All time. */
export function objectRangeBounds(
  range: TimeRangePreset | null,
  tz: string,
  now: Date = new Date()
): { since?: string; until?: string } {
  if (!range) return {};
  const r = resolveRange(range, tz, now);
  return { since: r.from.toISOString(), until: r.to.toISOString() };
}

export function ObjectHistory({
  subject,
}: {
  subject: { kind: "entity" | "document"; id: string };
}) {
  const t = useT(CATALOGS);
  const tl = useT(HISTORY_LINE_CATALOGS);
  const tr = useT(HAPPENED_CATALOGS);
  const router = useRouter();
  const range = objectRangeOf(useSearchParams().get(HAPPENED_RANGE_PARAM));
  const zone = viewerTimeZone();
  // "now" is read when the range is picked, not on every render.
  const bounds = useMemo(() => objectRangeBounds(range, zone), [range, zone]);
  const list = trpc.activity.list.useInfiniteQuery(
    { subject, limit: PAGE_SIZE, ...bounds },
    {
      getNextPageParam: (last) => last.nextCursor ?? undefined,
      staleTime: 30_000,
    }
  );
  const acts = useMemo(
    () =>
      historyActs(
        (list.data?.pages ?? []).flatMap((p) => p.items as ActivityRow[])
      ),
    [list.data]
  );
  const byKey = useMemo(() => new Map(acts.map((a) => [a.key, a])), [acts]);
  const entries = useMemo(() => acts.map(historyActEntry), [acts]);
  // "Show all" is per range: another range folds the list again.
  const [openFor, setOpenFor] = useState<string | null>(null);
  const showAll = openFor === (range ?? "all");
  const setShowAll = () => setOpenFor(range ?? "all");

  const chip = <FilterRow filters={<ObjectRangeChip value={range} />} />;
  let body;
  if (list.isLoading) body = <ResourceRowSkeleton count={4} />;
  else if (list.isError && acts.length === 0)
    body = (
      <ResourceRowError
        message={t("failed")}
        onRetry={() => void list.refetch()}
      />
    );
  else if (acts.length === 0 && !list.hasNextPage)
    body = (
      <ResourceRowEmpty
        message={
          range
            ? tr("empty.record", { range: tr(`range.${range}`) })
            : tl("line.nothing")
        }
      />
    );
  else
    body = (
      <div>
        {list.isRefetchError && (
          <ResourceRowError
            message={t("refreshFailed")}
            onRetry={() => void list.refetch()}
          />
        )}
        <div className="-mx-2">
          <TimelineList
            entries={entries}
            cap={FIRST_ROWS}
            expanded={showAll}
            onExpand={setShowAll}
            showAllLabel={tl("fold.showAll", { n: entries.length })}
            onSelect={(e: WorkEntry) => {
              if (e.door)
                router.push(
                  openIn({
                    kind: "object",
                    objectKind: e.door.kind,
                    id: e.door.id,
                  }).href
                );
            }}
            detail={(e) => decidedWords(byKey.get(e.key), tl)}
            actions={(e) => {
              const act = byKey.get(e.key);
              return act?.undoProposalId ? (
                <UndoDecisionButton
                  proposalId={act.undoProposalId}
                  verb="approve"
                />
              ) : null;
            }}
          />
        </div>
        <div className="flex flex-col items-center gap-2 pt-3">
          {(showAll || entries.length <= FIRST_ROWS) &&
            list.hasNextPage &&
            (list.isFetchNextPageError ? (
              <ResourceRowError
                message={t("olderFailed")}
                onRetry={() => void list.fetchNextPage()}
              />
            ) : (
              <Button
                size="sm"
                variant="light"
                isLoading={list.isFetchingNextPage}
                onPress={() => {
                  setShowAll();
                  void list.fetchNextPage();
                }}
              >
                {t("showOlder")}
              </Button>
            ))}
        </div>
      </div>
    );
  return (
    <div>
      {chip}
      {body}
    </div>
  );
}

/** How it was decided, in the history line's words; null when not decided. */
function decidedWords(
  act: HistoryAct | undefined,
  t: TFunction<typeof lineEn>
): string | null {
  const d = act?.decision;
  if (!d) return null;
  if (d.kind === "failed") return t("decided.failed");
  if (d.kind === "stopped") return t("decided.stopped");
  const you = isViewer(d.by);
  const who = activityActorName(d.by);
  if (d.kind === "approved")
    return you ? t("decided.approvedByYou") : t("decided.approvedBy", { who });
  if (d.kind === "rejected")
    return you ? t("decided.rejectedByYou") : t("decided.rejectedBy", { who });
  return you ? t("decided.revertedByYou") : t("decided.revertedBy", { who });
}

const isViewer = (a: ActivityActor) => a.kind === "human" && a.isViewer;
