"use client";

/**
 * "What happened" on a space's page (time plan 298c8e20 slice 10; screen
 * proposal approved 14 Dec 2026). Two places, one read and one row:
 *
 *   `HappenedSection`  the Home's LAST section (Hub order: the present and
 *                      the future before the past): a heading, ONE range
 *                      chip, at most 8 rows, "Show all" when more happened.
 *                      No filled button: the page's primary stays the Home's.
 *   `HappenedHistory`  the space's History tab, the "Show all" (Collection):
 *                      the same chip, the range's rows paged older, never
 *                      past the range's start.
 *
 * The read is the Hub's Happened, `signals.list({ lens: "history" })`
 * (`readHappened`: the activity ledger and the space's data events), bounded
 * by the range cut in the viewer's zone (`happened-model.ts`). The rows are
 * the ONE timeline row (`TimelineList`, `happenedLineEntry`). States, one at
 * a time: loading (the rows' shape), failed (Retry; a failed refresh keeps
 * the rows last read; a failed HALF, the ledger or the data events, is
 * named above the rows of the half that answered, `partial`), empty (why,
 * with the chip above as the door to a wider range). "On this day" reads each earlier day's window together; one
 * failed day fails the section, never shows it empty.
 *
 * A project's Happened plugs in here once the founder chooses how a project
 * reads activity (ask "project-activity", session 9c36edea): only the scope
 * changes.
 */

import { useMemo } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Button } from "@heroui/react";
import { viewerTimeZone } from "@synap-core/types/activity";
import type { LensPageSignal } from "@synap-core/types/lens";
import type { WorkEntry } from "@synap-core/types/work-view";
import { trpc } from "../../../lib/trpc";
import { useT } from "../../../lib/i18n/locale-provider";
import { openIn } from "../../../lib/open-in";
import {
  ResourceRowEmpty,
  ResourceRowError,
  ResourceRowSkeleton,
} from "../../(admin)/components/resource-row";
import { FilterRow } from "../../(admin)/components/filter-chip";
import { TimelineList } from "../timeline/timeline-list";
import { HAPPENED_CATALOGS } from "./copy";
import {
  HAPPENED_PAGE_READ,
  HAPPENED_RANGE_PARAM,
  HAPPENED_SECTION_READ,
  HAPPENED_SECTION_ROWS,
  happenedEntries,
  happenedNextCursor,
  happenedRangeOf,
  happenedReadInput,
  happenedUnreadable,
  happenedWindows,
  ON_THIS_DAY_READ,
  ON_THIS_DAY_ROWS,
  type HappenedRange,
} from "./happened-model";
import { HappenedRangeChip } from "./range-chip";

/** Where a Happened reads: a space today; a project once decided. */
export interface HappenedScope {
  workspaceId: string;
}

const signalsOf = (data: unknown): LensPageSignal[] =>
  ((data as { signals?: LensPageSignal[] } | undefined)?.signals ??
    []) as LensPageSignal[];

/** The range the address names (`?range=`), else the default. */
function useRange(): HappenedRange {
  return happenedRangeOf(useSearchParams().get(HAPPENED_RANGE_PARAM));
}

/** A row's door: its object's page, through the ONE route table. */
function useOpenEntry() {
  const router = useRouter();
  return (e: WorkEntry) => {
    if (!e.door) return;
    router.push(
      openIn({ kind: "object", objectKind: e.door.kind, id: e.door.id }).href
    );
  };
}

/** The windows of a range, cut once per range (not per render). */
function useWindows(range: HappenedRange) {
  const zone = viewerTimeZone();
  // "now" is read when the range is picked, not on every render.
  const windows = useMemo(() => happenedWindows(range, zone), [range, zone]);
  return { zone, windows };
}

function Rows({
  entries,
  onSelect,
}: {
  entries: WorkEntry[];
  onSelect: (e: WorkEntry) => void;
}) {
  return (
    <div className="-mx-3">
      <TimelineList
        entries={entries}
        cap={entries.length}
        expanded
        onExpand={() => undefined}
        showAllLabel=""
        onSelect={onSelect}
      />
    </div>
  );
}

/** The space Home's last section. */
export function HappenedSection({
  scope,
  showAllHref,
}: {
  scope: HappenedScope;
  /** The space's History tab, on the same range. */
  showAllHref: (range: HappenedRange) => string;
}) {
  const t = useT(HAPPENED_CATALOGS);
  const range = useRange();
  return (
    <section aria-labelledby="happened-heading" className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2
          id="happened-heading"
          className="text-small font-medium text-foreground"
        >
          {t("heading")}
        </h2>
        <HappenedRangeChip value={range} />
      </div>
      {range === "on-this-day" ? (
        <OnThisDay scope={scope} />
      ) : (
        <RangeAtRest
          scope={scope}
          range={range}
          showAllHref={showAllHref(range)}
        />
      )}
    </section>
  );
}

function RangeAtRest({
  scope,
  range,
  showAllHref,
}: {
  scope: HappenedScope;
  range: Exclude<HappenedRange, "on-this-day">;
  showAllHref: string;
}) {
  const t = useT(HAPPENED_CATALOGS);
  const open = useOpenEntry();
  const { zone, windows } = useWindows(range);
  const read = trpc.signals.list.useQuery(
    happenedReadInput(scope, windows[0]!.range, HAPPENED_SECTION_READ),
    { staleTime: 30_000 }
  );
  const signals = useMemo(() => signalsOf(read.data), [read.data]);
  const entries = useMemo(
    () => happenedEntries(signals, zone),
    [signals, zone]
  );
  const unreadable = happenedUnreadable([read.data]);
  const partly = unreadable.length > 0 && (
    <ResourceRowError
      message={t("partial")}
      onRetry={() => void read.refetch()}
    />
  );
  if (read.isLoading)
    return <ResourceRowSkeleton count={HAPPENED_SECTION_ROWS} />;
  if (read.isError && entries.length === 0)
    return (
      <ResourceRowError
        message={t("failed")}
        onRetry={() => void read.refetch()}
      />
    );
  // Nothing read, but a half failed: never "nothing happened".
  if (entries.length === 0 && partly) return partly;
  if (entries.length === 0)
    return (
      <ResourceRowEmpty
        message={
          <>
            {t("empty", { range: t(`range.${range}`) })}
            <br />
            {t("empty.hint")}
          </>
        }
      />
    );
  const more =
    entries.length > HAPPENED_SECTION_ROWS ||
    signals.length >= HAPPENED_SECTION_READ;
  return (
    <div>
      {read.isRefetchError && (
        <ResourceRowError
          message={t("refreshFailed")}
          onRetry={() => void read.refetch()}
        />
      )}
      {partly}
      <Rows entries={entries.slice(0, HAPPENED_SECTION_ROWS)} onSelect={open} />
      {more && (
        <div className="flex justify-center pt-2">
          <Link
            href={showAllHref}
            className="rounded-sm text-[12.5px] text-foreground underline decoration-foreground/30 underline-offset-2 hover:decoration-foreground/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
          >
            {t("showAll")}
          </Link>
        </div>
      )}
    </div>
  );
}

/** "On this day": each earlier day read together, at most 3 rows each. */
function OnThisDay({ scope }: { scope: HappenedScope }) {
  const t = useT(HAPPENED_CATALOGS);
  const open = useOpenEntry();
  const { zone, windows } = useWindows("on-this-day");
  const reads = trpc.useQueries((q) =>
    windows.map((w) =>
      q.signals.list(happenedReadInput(scope, w.range, ON_THIS_DAY_READ), {
        staleTime: 300_000,
      })
    )
  );
  const loading = reads.some((r) => r.isLoading);
  const failed = reads.filter((r) => r.isError);
  // At most 16 short days: cheap enough to derive on each render.
  const entries = reads.flatMap((r) =>
    happenedEntries(signalsOf(r.data), zone).slice(0, ON_THIS_DAY_ROWS)
  );
  const partial = reads.filter((r) => happenedUnreadable([r.data]).length > 0);
  const partly = partial.length > 0 && (
    <ResourceRowError
      message={t("partial")}
      onRetry={() => partial.forEach((r) => void r.refetch())}
    />
  );
  if (loading) return <ResourceRowSkeleton count={4} />;
  if (failed.length > 0)
    return (
      <ResourceRowError
        message={t("failed")}
        onRetry={() => failed.forEach((r) => void r.refetch())}
      />
    );
  if (entries.length === 0 && partly) return partly;
  if (entries.length === 0)
    return <ResourceRowEmpty message={t("empty.onThisDay")} />;
  return (
    <div>
      {partly}
      <Rows entries={entries} onSelect={open} />
    </div>
  );
}

/** The space's History tab: the range's rows, paged older inside the range. */
export function HappenedHistory({ scope }: { scope: HappenedScope }) {
  const range = useRange();
  return (
    <div>
      <FilterRow filters={<HappenedRangeChip value={range} />} />
      {range === "on-this-day" ? (
        <OnThisDay scope={scope} />
      ) : (
        <RangePages scope={scope} range={range} />
      )}
    </div>
  );
}

function RangePages({
  scope,
  range,
}: {
  scope: HappenedScope;
  range: Exclude<HappenedRange, "on-this-day">;
}) {
  const t = useT(HAPPENED_CATALOGS);
  const open = useOpenEntry();
  const { zone, windows } = useWindows(range);
  const span = windows[0]!.range;
  const { cursor: first, ...input } = happenedReadInput(
    scope,
    span,
    HAPPENED_PAGE_READ
  );
  const list = trpc.signals.list.useInfiniteQuery(input, {
    initialCursor: first,
    getNextPageParam: (last) =>
      happenedNextCursor(signalsOf(last), HAPPENED_PAGE_READ) ?? undefined,
    staleTime: 30_000,
  });
  const entries = useMemo(
    () =>
      happenedEntries(
        (list.data?.pages ?? []).flatMap((p) => signalsOf(p)),
        zone
      ),
    [list.data, zone]
  );
  const unreadable = happenedUnreadable(list.data?.pages ?? []);
  const partly = unreadable.length > 0 && (
    <ResourceRowError
      message={t("partial")}
      onRetry={() => void list.refetch()}
    />
  );
  if (list.isLoading) return <ResourceRowSkeleton count={8} />;
  if (list.isError && entries.length === 0)
    return (
      <ResourceRowError
        message={t("failed")}
        onRetry={() => void list.refetch()}
      />
    );
  if (entries.length === 0 && !list.hasNextPage && partly) return partly;
  if (entries.length === 0 && !list.hasNextPage)
    return (
      <ResourceRowEmpty
        message={
          <>
            {t("empty", { range: t(`range.${range}`) })}
            <br />
            {t("empty.hint")}
          </>
        }
      />
    );
  return (
    <div>
      {list.isRefetchError && (
        <ResourceRowError
          message={t("refreshFailed")}
          onRetry={() => void list.refetch()}
        />
      )}
      {partly}
      <Rows entries={entries} onSelect={open} />
      {list.hasNextPage && (
        <div className="flex flex-col items-center gap-2 pt-3">
          {list.isFetchNextPageError ? (
            <ResourceRowError
              message={t("olderFailed")}
              onRetry={() => void list.fetchNextPage()}
            />
          ) : (
            <Button
              size="sm"
              variant="light"
              isLoading={list.isFetchingNextPage}
              onPress={() => void list.fetchNextPage()}
            >
              {t("showOlder")}
            </Button>
          )}
        </div>
      )}
    </div>
  );
}
