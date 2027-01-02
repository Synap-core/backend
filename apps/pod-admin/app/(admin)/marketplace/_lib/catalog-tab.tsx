"use client";

/**
 * Marketplace › Catalog — browse what this pod can install.
 *
 * The catalog is the POD's: `marketplace.list` reads the catalog the pod keeps
 * in sync with its sources (every 10 minutes), so browsing never waits on a
 * source and a source being down shows the last synced copy, not an error —
 * and never a sign-in page. A pod with no source says so plainly. When more
 * than one source lists packages, a chip row filters by source and every card
 * names where it comes from — and how far this pod trusts that (Sources tab).
 *
 * Deliberately absent, and not an oversight:
 *   • No "Verified" badge. `isVerified` is set by domain registration on the
 *     CP, so it certifies a DNS record, not a package — a typosquat has
 *     already earned one. Rendering it here would launder that into trust.
 *   • No ranking or sorting by install count. Popularity is not a quality
 *     signal and it entrenches whatever installed first.
 *
 * Progressive disclosure: this page answers "what exists"; `[slug]` answers
 * "what is it, and what will it do to my pod" before anything is written.
 *
 * The same tab is the Marketplace modal's catalog (`marketplace-modal.tsx`):
 * it opens on the caller's filter (`initialFilter`; an intent is one more
 * chip, cleared like any filter), and a card's plain click opens the package
 * inside the modal (`onOpen`); the card stays a link, so a modified click
 * still opens the package's page.
 */

import { Button, Chip, Input } from "@heroui/react";
import { Search } from "lucide-react";
import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { trpc } from "../../../../lib/trpc";
import { readableDescription } from "../../../../lib/marketplace";
import {
  ResourceRowEmpty,
  ResourceRowError,
} from "../../components/resource-row";
import { FilterChip, FilterRow } from "../../components/filter-chip";
import { kindIcon } from "../../../_lib/object/kind-icon";
import { navHref } from "../../../../lib/console-nav";
import {
  catalogDetailHref,
  catalogFreshness,
  catalogKindLabel,
} from "./catalog-model";
import { marketplaceT } from "./copy";
import { catalogSourceChips } from "./sources-model";
import { TrustChip } from "./sources-tab";
import type { CatalogEntry } from "./types";
import type { MarketFilter } from "./market-address";
import { opensBesideOnClick } from "../../../_lib/beside/beside-door";

const PAGE_SIZE = 60;

export function CatalogTab({
  initialFilter,
  onOpen,
}: {
  /** What the catalog opens narrowed to (the modal's caller); each one a chip the person can clear. */
  initialFilter?: MarketFilter;
  /** A card's plain click opens the package here instead of its page. */
  onOpen?: (entry: CatalogEntry) => void;
} = {}) {
  const tm = marketplaceT();
  const [search, setSearch] = useState("");
  const [debounced, setDebounced] = useState("");
  const [kind, setKind] = useState<CatalogEntry["kind"] | null>(
    initialFilter?.kind ?? null
  );
  const [source, setSource] = useState<string | null>(
    initialFilter?.source ?? null
  );
  const [intent, setIntent] = useState<string | null>(
    initialFilter?.intent ?? null
  );

  // Debounce the search box — each keystroke otherwise re-ranks the catalog.
  useEffect(() => {
    const t = setTimeout(() => setDebounced(search.trim()), 250);
    return () => clearTimeout(t);
  }, [search]);

  const catalog = trpc.marketplace.list.useInfiniteQuery(
    {
      query: debounced || undefined,
      kind: kind ?? undefined,
      source: source ?? undefined,
      intent: intent ?? undefined,
      limit: PAGE_SIZE,
    },
    {
      initialCursor: 0,
      getNextPageParam: (last) => last.nextCursor ?? undefined,
      // Keep the last page on screen while the next filter loads.
      placeholderData: (prev) => prev,
      staleTime: 60_000,
      // A catalog read that fails is shown in place; retrying a pod that just
      // said no only delays that message.
      retry: false,
    }
  );

  // Sources, kinds and the total are the same on every page: read the first.
  const page = catalog.data?.pages[0];
  const entries = useMemo(
    () => catalog.data?.pages.flatMap((p) => p.entries) ?? [],
    [catalog.data]
  );

  // Kind chips carry a count only when the page holds the WHOLE catalog, so a
  // number beside "Space" is a fact rather than a sample of the first page. A
  // tooltip caveat would not fix a wrong number — it is invisible to touch and
  // keyboard — so past one page there is no number at all; the footer's
  // "Showing N of total" carries the scale.
  const countsInPage = useMemo(() => {
    const counts = new Map<string, number>();
    for (const e of entries) counts.set(e.kind, (counts.get(e.kind) ?? 0) + 1);
    return counts;
  }, [entries]);
  const pageIsWholeCatalog = !!page && page.total <= entries.length;

  // "No source" = nothing can list right now (all off, or blocked) — Synap
  // is always in `sources`, switched on or not.
  const noSource =
    !!page && page.sources.every((s) => !s.enabled || !!s.blocked);
  const freshness = page ? catalogFreshness(page.sources) : null;
  const sourceChips = page ? catalogSourceChips(page.sources) : [];

  return (
    <div>
      <FilterRow
        search={
          <Input
            aria-label={tm("search.aria")}
            placeholder={tm("search.placeholder")}
            value={search}
            onValueChange={setSearch}
            size="sm"
            radius="md"
            variant="bordered"
            startContent={<Search size={14} className="text-foreground/40" />}
          />
        }
        filters={
          <>
            {intent && (
              <FilterChip
                label={tm("filter.intent")}
                allLabel={tm("filter.intentAll")}
                value={intent}
                options={[{ id: intent, label: intentWords(intent) }]}
                onChange={setIntent}
              />
            )}
            {/* Shown while a caller's source narrows the list, so it can
                be cleared even when only one source lists packages. */}
            {(sourceChips.length > 1 || source) && (
              <FilterChip
                label={tm("filter.source")}
                allLabel={tm("filter.sourceAll")}
                value={source}
                options={sourceChips.map((s) => ({
                  id: s.key,
                  label: s.label,
                }))}
                onChange={setSource}
              />
            )}
            {page && (
              <FilterChip<CatalogEntry["kind"]>
                label={tm("filter.kind")}
                allLabel={tm("filter.kindAll")}
                value={kind}
                options={page.kinds.map((k) => ({
                  id: k.kind,
                  label: catalogKindLabel(k.objectKind),
                  count:
                    kind === null && !debounced && pageIsWholeCatalog
                      ? (countsInPage.get(k.kind) ?? 0)
                      : null,
                }))}
                onChange={setKind}
              />
            )}
          </>
        }
      />

      {catalog.isLoading && <CatalogSkeleton />}

      {catalog.error && !page && (
        <ResourceRowError
          message={tm("failed")}
          onRetry={() => void catalog.refetch()}
        />
      )}

      {noSource && (
        <ResourceRowEmpty
          message={
            <>
              {tm("noSource.body")}{" "}
              <Link
                href={navHref("marketplace", { tab: "catalogs" })}
                className="rounded-sm text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
              >
                {tm("noSource.link")}
              </Link>
            </>
          }
        />
      )}

      {page && !noSource && entries.length === 0 && (
        <ResourceRowEmpty
          message={
            debounced || kind || source || intent
              ? tm("empty.filtered")
              : (freshness ?? tm("empty.catalog"))
          }
        />
      )}

      {entries.length > 0 && (
        <>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {entries.map((entry) => (
              <EntryCard
                key={`${entry.source}|${entry.kind}|${entry.slug}`}
                entry={entry}
                showSource={sourceChips.length > 1}
                onOpen={onOpen}
              />
            ))}
          </div>
          {page && page.total > entries.length && (
            <div className="mt-4 flex flex-wrap items-center gap-3">
              <p className="type-meta text-foreground/65">
                {tm("showing", { shown: entries.length, total: page.total })}
              </p>
              {catalog.hasNextPage && (
                <Button
                  size="sm"
                  variant="flat"
                  radius="md"
                  isLoading={catalog.isFetchingNextPage}
                  onPress={() => void catalog.fetchNextPage()}
                >
                  {catalog.isFetchingNextPage
                    ? tm("loadingMore")
                    : tm("loadMore")}
                </Button>
              )}
              {catalog.isFetchNextPageError && (
                <p role="alert" className="type-meta text-status-down">
                  {tm("loadMore.failed")}
                </p>
              )}
            </div>
          )}
        </>
      )}

      {freshness && entries.length > 0 && (
        <p className="mt-3 type-meta text-foreground/65">{freshness}</p>
      )}
    </div>
  );
}

/** An intent slug in words (`transcribe_media` → "transcribe media"). */
function intentWords(slug: string): string {
  return slug.replace(/_/g, " ");
}

export function EntryCard({
  entry,
  showSource,
  onOpen,
}: {
  entry: CatalogEntry;
  showSource: boolean;
  /** Open the package in place on a plain click (the modal); else the link. */
  onOpen?: (entry: CatalogEntry) => void;
}) {
  const tm = marketplaceT();
  const Icon = kindIcon(entry.objectKind);
  // Absent is omitted: a placeholder sentence is not a state (ui-composition).
  const description = readableDescription(entry.description);
  return (
    <Link
      href={catalogDetailHref(entry)}
      // Up to PAGE_SIZE cards are on screen at once, and every prefetch is a
      // full gate run in `proxy.ts` (a whoami + a role probe against the pod).
      // Prefetching them all spent ~120 pod calls per visit from ONE
      // rate-limit bucket and tipped the pod into 429s — which then read as
      // "signed out". The detail page loads its data client-side anyway, so
      // prefetch buys nothing here.
      prefetch={false}
      onClick={
        onOpen
          ? (event) => {
              if (!opensBesideOnClick(event)) return;
              event.preventDefault();
              onOpen(entry);
            }
          : undefined
      }
      className="
        group flex flex-col gap-2 rounded-2xl p-4
        bg-foreground/[0.04] ring-1 ring-inset ring-foreground/10
        transition-colors hover:bg-foreground/[0.07]
        focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40
      "
    >
      <div className="flex items-start justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-foreground/[0.06] text-foreground/70">
            <Icon size={14} />
          </span>
          <span className="truncate type-caption font-medium tracking-tight text-foreground">
            {entry.name}
          </span>
        </div>
        <Chip
          size="sm"
          radius="sm"
          variant="flat"
          className="shrink-0 type-label"
        >
          {catalogKindLabel(entry.objectKind)}
        </Chip>
      </div>

      {description && (
        <p className="line-clamp-2 type-meta leading-relaxed text-foreground/65">
          {description}
        </p>
      )}

      <div className="mt-auto flex min-w-0 items-center gap-1.5 pt-1 type-label text-foreground/65">
        {showSource && (
          <span className="shrink-0">
            {tm("from", { source: entry.sourceName })}
          </span>
        )}
        {entry.trust !== "official" && (
          <span className="ml-auto shrink-0">
            <TrustChip trust={entry.trust} />
          </span>
        )}
      </div>
    </Link>
  );
}

/** The grid's shape while the first page loads, so cards land where it stood. */
function CatalogSkeleton() {
  const tm = marketplaceT();
  return (
    <div
      role="status"
      aria-busy="true"
      aria-label={tm("loading")}
      className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3"
    >
      {Array.from({ length: 6 }, (_, i) => (
        <div
          key={i}
          className="flex h-[124px] flex-col gap-3 rounded-2xl bg-foreground/[0.04] p-4 ring-1 ring-inset ring-foreground/10"
        >
          <div className="flex items-center gap-2">
            <div className="h-7 w-7 rounded-lg bg-foreground/10 shimmer-pulse" />
            <div className="h-3.5 w-28 rounded bg-foreground/10 shimmer-pulse" />
          </div>
          <div className="h-3 w-full rounded bg-foreground/[0.07] shimmer-pulse" />
          <div className="h-3 w-2/3 rounded bg-foreground/[0.07] shimmer-pulse" />
        </div>
      ))}
    </div>
  );
}
