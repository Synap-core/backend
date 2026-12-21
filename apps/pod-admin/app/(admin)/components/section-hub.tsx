"use client";

/**
 * A section's own page (decision 8ec6b558): its dashboard, the present
 * first. Data, Engine, Know-how, Status and Safety have one;
 * a section that lands on a page of the table (Spaces, Apps…) does not.
 *
 *   1. Needs you now — Home's rows (`buildNeedsYou`) for this section's pages,
 *                      drawn by Home's row (`NeedsYouRowView`).
 *   2. Now           — one card per page, as `navFor` gives them to this
 *                      viewer (the sidebar's list, in its order): a live
 *                      number, a one-line caption and a tone mark, or the
 *                      page's description line when no cheap read exists.
 *   3. Coming up     — what is set to happen, only when something is.
 *   4. Earlier       — one quiet link to the Audit log.
 *
 * Data and Engine are drawn around their map instead (decision 573c6a88,
 * `map-section/map-section-page.tsx`): their panel reads this same
 * dashboard (`useSectionDashboard`) and draws its parts (`NeedsRows`,
 * `SummaryCard` — THE card, which `NowCardView` draws too —, `EarlierLink`).
 *
 * What each part says is decided by the pure `buildSectionDashboard`
 * (`section-dashboard-model.ts`); this file only reads and draws. Every read
 * is one pod admin already makes, enabled only when a card of this section
 * uses it, and React Query asks them side by side. A failed read is "Couldn't
 * read" with Retry on the card that needs it, never a 0.
 */

import { Button } from "@heroui/react";
import { ChevronRight, CircleCheck, type LucideIcon } from "lucide-react";
import Link from "next/link";
import type { ReactNode } from "react";
import { formatNumber, formatRelative } from "@synap-core/types/value-format";
import { resolveObjectNounPlural } from "@synap-core/types/vocabulary";

import {
  navSection,
  sectionFor,
  type NavItem,
  type NavSectionId,
} from "../../../lib/console-nav";
import { DIAGNOSE_QUERY_OPTIONS } from "../../../lib/diagnose-query";
import { useConsoleLocale, useT } from "../../../lib/i18n/locale-provider";
import { trpc } from "../../../lib/trpc";
import { NeedsYouRowView } from "../home/_lib/needs-you-row";
import {
  PodUpdatesError,
  usePodUpdates,
} from "../updates/_lib/use-pod-updates";
import { en as shellEn, fr as shellFr } from "./copy";
import { GALLERY_GRID } from "./gallery-card";
import { NAV_ICONS } from "./nav-icons";
import { PageHeader, PageShell } from "./page-header";
import { ResourceRowError, ResourceRowSkeleton } from "./resource-row";
import {
  buildSectionDashboard,
  readsFor,
  type CardTone,
  type NowCard,
  type ReadKey,
  type ReadState,
  type SectionDashboard,
  type SectionReads,
} from "./section-dashboard-model";
import type { NeedsYouRow } from "../home/_lib/needs-you";
import { en, fr } from "./section-hub-copy";
import { type StatusKind } from "./status-pill";
import { useConsoleGate, useConsoleRole } from "./side-nav-role";

const CATALOGS = { en, fr };
const SHELL_CATALOGS = { en: shellEn, fr: shellFr };

/** The sections that have a page of their own (no `landing`). */
export type HubSectionId = Extract<
  NavSectionId,
  "data" | "engine" | "knowhow" | "status" | "safety"
>;

const TONE_KIND: Record<CardTone, StatusKind> = {
  ok: "healthy",
  attention: "stale",
  degraded: "down",
  neutral: "unknown",
};

/** A query as the model reads it: kept rows stay shown after a failed refresh. */
function readOf<T, V>(
  q: { data: T | undefined; isError: boolean },
  value: (data: T) => V
): ReadState<V> {
  if (q.data !== undefined) return { state: "ready", value: value(q.data) };
  return q.isError ? { state: "failed" } : { state: "loading" };
}

/** Every read a card may use, each enabled only when this section needs it. */
function useSectionReads(want: ReadonlySet<ReadKey>): {
  reads: SectionReads;
  retry: (keys: readonly ReadKey[]) => void;
} {
  const diagnose = trpc.diagnose.global.useQuery(undefined, {
    ...DIAGNOSE_QUERY_OPTIONS,
    enabled: want.has("diagnose"),
  });
  // Home's glance reads the same three counts with the same freshness.
  const stats = trpc.system.getDataPodStats.useQuery(undefined, {
    staleTime: 30_000,
    enabled: want.has("stats"),
  });
  const backups = trpc.system.getBackupStatus.useQuery(undefined, {
    staleTime: 60_000,
    enabled: want.has("backups"),
  });
  const updates = usePodUpdates({ enabled: want.has("updates") });
  const intelligence = trpc.synapAi.status.useQuery(undefined, {
    staleTime: 30_000,
    enabled: want.has("intelligence"),
  });
  // The newest fault only: its time is the card's whole answer.
  const latestError = trpc.system.listServerFaults.useQuery(
    { limit: 1 },
    { staleTime: 30_000, retry: false, enabled: want.has("latestError") }
  );
  // One automation in error is enough to say "some are": never the list.
  const automationsInError = trpc.automations.listPage.useQuery(
    { status: "error", limit: 1 },
    { staleTime: 30_000, enabled: want.has("automationsInError") }
  );

  // An older pod has no updates door (404): nothing to measure, not a failure.
  const updatesAbsent =
    updates.error instanceof PodUpdatesError && updates.error.status === 404;

  const reads: SectionReads = {
    diagnose: readOf(diagnose, (d) => d.sections),
    stats: readOf(stats, (s) => s),
    backups: readOf(backups, (b) => b),
    updates: updatesAbsent
      ? { state: "ready", value: null }
      : readOf(updates, (u) => u),
    intelligence: readOf(intelligence, (ai) => ai),
    latestError: readOf(latestError, (faults) => faults[0] ?? null),
    automationsInError: readOf(
      automationsInError,
      (page) => page.automations.length > 0
    ),
  };
  const refetch: Record<ReadKey, () => unknown> = {
    diagnose: diagnose.refetch,
    stats: stats.refetch,
    backups: backups.refetch,
    updates: updates.refetch,
    intelligence: intelligence.refetch,
    latestError: latestError.refetch,
    automationsInError: automationsInError.refetch,
  };
  return {
    reads,
    retry: (keys) => {
      for (const k of keys) void refetch[k]();
    },
  };
}

/** A section's dashboard as this viewer sees it: its reads, words and model. */
export function useSectionDashboard(id: HubSectionId) {
  const role = useConsoleRole();
  // The pages this viewer may open, as the side nav lists them (an owner
  // who keeps operations off opens them all).
  const opens = useConsoleGate();
  const locale = useConsoleLocale();
  const t = useT(CATALOGS);
  const ts = useT(SHELL_CATALOGS);
  const pages = sectionFor(navSection(id), role, opens)?.pages ?? [];
  const title = ts(`nav.section.${id}`);
  const { reads, retry } = useSectionReads(readsFor(pages));
  const dashboard = buildSectionDashboard({
    pages,
    reads,
    audience: role,
    now: Date.now(),
  });
  const pageName = (item: NavItem) =>
    item.kind
      ? resolveObjectNounPlural(item.kind, locale)
      : ts(`nav.page.${item.id}` as keyof typeof shellEn);
  return {
    role,
    pages,
    title,
    about: t(`about.${id}`),
    dashboard,
    retry,
    pageName,
  };
}

export function SectionHub({
  id,
  before,
  after,
}: {
  id: HubSectionId;
  /** Drawn above the dashboard (what cannot wait: a security ask). */
  before?: ReactNode;
  /** Drawn under the dashboard (this section's own longer read-outs). */
  after?: ReactNode;
}) {
  const t = useT(CATALOGS);
  const { pages, title, about, dashboard, retry, pageName } =
    useSectionDashboard(id);

  return (
    <PageShell>
      <PageHeader title={title} description={about} />
      {pages.length === 0 ? (
        // Only reachable in an admin's member preview: the proxy refuses a
        // member this page. Say so rather than draw an empty dashboard.
        <p className="text-[13px] text-foreground/65">
          {t("empty.member", { section: title })}
        </p>
      ) : (
        <div className="flex flex-col gap-8">
          {before}
          <section className="flex flex-col gap-2">
            <h2 className="text-[14px] font-medium tracking-tight text-foreground">
              {t("needs.title")}
            </h2>
            <NeedsRows
              dashboard={dashboard}
              rows={dashboard.needs}
              title={title}
              onRetry={retry}
            />
          </section>

          <section className="flex flex-col gap-2">
            <h2 className="text-[14px] font-medium tracking-tight text-foreground">
              {t("now.title")}
            </h2>
            <ul className={GALLERY_GRID}>
              {dashboard.cards.map((card) => (
                <li key={card.page.id} className="flex flex-col">
                  <NowCardView
                    card={card}
                    name={pageName(card.page)}
                    onRetry={retry}
                  />
                </li>
              ))}
            </ul>
          </section>

          {dashboard.next.length > 0 && (
            <section className="flex flex-col gap-2">
              <h2 className="text-[14px] font-medium tracking-tight text-foreground">
                {t("next.title")}
              </h2>
              <ul className="flex flex-col gap-1">
                {dashboard.next.map((item) => (
                  <li key={item.key}>
                    <Link
                      href={item.page.href}
                      prefetch={false}
                      className="inline-flex min-h-8 items-center gap-1.5 rounded-md text-[12.5px] text-foreground hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
                    >
                      {t(item.key, { channel: item.channel })}
                    </Link>
                  </li>
                ))}
              </ul>
            </section>
          )}

          {dashboard.earlier && <EarlierLink href={dashboard.earlier.href} />}
          {after}
        </div>
      )}
    </PageShell>
  );
}

/**
 * Needs you now's rows: a skeleton while the health checks run, the rows,
 * "nothing needs you" once answered with none, and the failure with Retry
 * (any row already built still shows above it).
 */
export function NeedsRows({
  dashboard,
  rows,
  title,
  onRetry,
}: {
  dashboard: SectionDashboard;
  /** The rows to draw (the panel's are capped). */
  rows: readonly NeedsYouRow[];
  title: string;
  onRetry: (keys: readonly ReadKey[]) => void;
}) {
  const t = useT(CATALOGS);
  return (
    <>
      {dashboard.needsRead === "loading" ? (
        <ResourceRowSkeleton count={2} />
      ) : rows.length > 0 ? (
        <div className="-mx-2 divide-y divide-foreground/[0.05]">
          {rows.map((row) => (
            <NeedsYouRowView key={row.key} row={row} />
          ))}
        </div>
      ) : dashboard.needsRead === "failed" ? null : (
        <p className="flex items-center gap-2 text-[12.5px] text-foreground/65">
          <CircleCheck
            className="h-4 w-4 text-status-healthy"
            strokeWidth={2}
            aria-hidden
          />
          {t("needs.none", { section: title })}
        </p>
      )}
      {dashboard.needsRead === "failed" && (
        <ResourceRowError
          message={t("needs.failed")}
          onRetry={() => onRetry(["diagnose"])}
        />
      )}
    </>
  );
}

/** The past, one quiet link (the Audit log). */
export function EarlierLink({ href }: { href: string }) {
  const t = useT(CATALOGS);
  return (
    <Link
      href={href}
      prefetch={false}
      className="inline-flex min-h-8 items-center gap-1 self-start rounded-md text-[12.5px] text-foreground/65 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
    >
      {t("earlier.link")}
      <ChevronRight className="h-3 w-3" aria-hidden />
    </Link>
  );
}

/** A card's state mark: a tone, said in words (never colour alone). */
export interface CardState {
  /** `error`: the red "!" circle; `warning`: the amber triangle; else a dot in the tone. */
  mark: StatusKind | "error" | "warning";
  words: string;
  /** Healthy: draw the mark only; the words stay for assistive tech. */
  quiet?: boolean;
}

/**
 * THE card of a section and of a map's panel (round 2, decision 5e8b28d8:
 * "the cards for entities and kinds are different … consolidate"): one size
 * (6.75rem, 5.75rem on a phone), concentric radius, the surface film and a
 * hairline, no shadow. Top: a mark tile (its glyph on its colour at 32%, or
 * neutral) and its state mark with words; then its number (or, when nothing
 * is counted, its one line); then its name. The whole card is ONE door when
 * it has one (its name, stretched); Retry sits above the stretched link.
 */
export function SummaryCard({
  icon: Icon,
  tint,
  name,
  value,
  line,
  state,
  href,
  loading = false,
  failed,
}: {
  icon: LucideIcon;
  /** The mark tile's colour (a CSS colour); null = neutral. */
  tint: string | null;
  name: string;
  /** The number, formatted; null when nothing is counted. */
  value: string | null;
  /** Said in the number's place when nothing is counted. */
  line?: string | null;
  state?: CardState | null;
  href?: string | null;
  loading?: boolean;
  /** The card's read failed: its words and Retry. */
  failed?: { words: string; retry: string; onRetry: () => void } | null;
}) {
  return (
    <div
      className={`group relative grid h-[5.75rem] min-w-0 grid-rows-[auto_1fr_auto] rounded-2xl bg-content1 p-3 ring-1 ring-inset ring-foreground/10 transition-colors has-[a:focus-visible]:ring-2 has-[a:focus-visible]:ring-primary/40 sm:h-[6.75rem] ${href ? "hover:ring-foreground/20" : ""}`}
      data-summary-card
    >
      <div className="flex min-w-0 items-center justify-between gap-1.5">
        <span
          className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-lg text-foreground ${tint ? "" : "bg-foreground/[0.07]"}`}
          style={
            tint
              ? {
                  background: `color-mix(in oklch, ${tint} 32%, var(--synap-paper))`,
                }
              : undefined
          }
          aria-hidden
        >
          <Icon size={13} />
        </span>
        {state && <StateMark state={state} />}
      </div>
      {loading ? (
        <div className="self-end" aria-hidden>
          <div className="h-6 w-12 rounded bg-foreground/10 shimmer-pulse" />
        </div>
      ) : failed ? (
        <div className="flex items-end justify-between gap-2 self-end">
          <p className="text-[12px] text-status-down">{failed.words}</p>
          <Button
            size="sm"
            variant="flat"
            radius="md"
            className="relative z-10 h-7"
            onPress={failed.onRetry}
          >
            {failed.retry}
          </Button>
        </div>
      ) : value !== null ? (
        <p className="self-end text-[20px] font-semibold leading-tight tabular-nums text-foreground sm:text-[22px]">
          {value}
        </p>
      ) : (
        <p className="line-clamp-2 self-end text-[12px] leading-snug text-foreground/65">
          {line}
        </p>
      )}
      {href ? (
        <Link
          href={href}
          prefetch={false}
          className="truncate pt-0.5 text-[12px] text-foreground/70 after:absolute after:inset-0 after:rounded-2xl focus-visible:outline-none"
        >
          {name}
        </Link>
      ) : (
        <span className="truncate pt-0.5 text-[12px] text-foreground/70">
          {name}
        </span>
      )}
    </div>
  );
}

const DOT: Record<StatusKind, string> = {
  healthy: "bg-status-healthy",
  stale: "bg-status-stale",
  down: "bg-status-down",
  unknown: "bg-status-unknown",
};

const MARK_TEXT: Record<CardState["mark"], string> = {
  healthy: "text-status-healthy",
  stale: "text-status-stale",
  down: "text-status-down",
  unknown: "text-foreground/60",
  error: "text-status-down",
  warning: "text-status-stale",
};

/** A state, said: a dot, the red "!" circle or the amber triangle, then its words. */
export function StateMark({ state }: { state: CardState }) {
  return (
    <span
      className={`inline-flex min-w-0 items-center gap-1 text-[11.5px] leading-snug ${MARK_TEXT[state.mark]}`}
    >
      {state.mark === "error" ? (
        <span
          className="flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded-full bg-status-down text-[9px] font-bold text-background"
          aria-hidden
        >
          !
        </span>
      ) : state.mark === "warning" ? (
        <svg
          viewBox="0 0 12 11"
          className="h-3 w-3 shrink-0 fill-current"
          aria-hidden
        >
          <path d="M6 0l6 11H0z" />
        </svg>
      ) : (
        <span
          className={`inline-block h-1.5 w-1.5 shrink-0 rounded-full ${DOT[state.mark]}`}
          aria-hidden
        />
      )}
      <span className={state.quiet ? "sr-only" : "truncate"}>
        {state.words}
      </span>
    </span>
  );
}

/**
 * One page of the section, now, as THE card (`SummaryCard`): the page's
 * icon, its tone said in words, its live number (or its one line), its name.
 */
export function NowCardView({
  card,
  name,
  onRetry,
}: {
  card: NowCard;
  name: string;
  onRetry: (keys: readonly ReadKey[]) => void;
}) {
  const t = useT(CATALOGS);
  const locale = useConsoleLocale();
  const { page, body } = card;
  const Icon = NAV_ICONS[page.icon];
  const common = { icon: Icon, tint: null, name, href: page.href };
  switch (body.kind) {
    case "loading":
      return <SummaryCard {...common} value={null} loading />;
    case "failed":
      return (
        <SummaryCard
          {...common}
          value={null}
          failed={{
            words: t("card.failed"),
            retry: t("card.retry"),
            onRetry: () => onRetry(body.retry),
          }}
        />
      );
    case "about":
      return (
        <SummaryCard
          {...common}
          value={null}
          line={t(`page.${page.id}` as keyof typeof en)}
        />
      );
    case "live": {
      const caption =
        "at" in body.caption
          ? t(body.caption.key, {
              when: formatRelative(body.caption.at, Date.now(), { locale }),
            })
          : t(body.caption.key);
      // A count: the caption is the state's words (when the card has a
      // tone), else the number alone. No count: the caption is its line.
      const toned = body.tone !== "neutral";
      return (
        <SummaryCard
          {...common}
          value={
            body.count !== null ? formatNumber(body.count, { locale }) : null
          }
          line={caption}
          state={
            toned
              ? {
                  mark: TONE_KIND[body.tone],
                  words: body.count !== null ? caption : t(`tone.${body.tone}`),
                  // Healthy with nothing to count: the dot says it.
                  quiet: body.count === null && body.tone === "ok",
                }
              : null
          }
        />
      );
    }
  }
}
