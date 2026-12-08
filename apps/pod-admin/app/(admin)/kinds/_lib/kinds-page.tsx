"use client";

/**
 * Kinds — every kind the pod holds, how many of each, and what needs tidying.
 * Shaping in `kinds-model.ts` (rows, tidying) and `kind-cards-model.ts` (the
 * cards). Each kind is a CARD (founder, 6-7 Dec 2026, decision 8ec6b558): its
 * mark and count, its declared lifecycle, the kinds it links to and the
 * spaces using it (`profiles.adminKindsOverview`); the card opens the kind's
 * own page, `/kinds/[slug]`.
 *
 * Read-only but for one act: Retire a SPACE kind with no records, which files
 * a `profiles.proposeRetire` proposal in that space (sent with its
 * `X-Workspace-Id`, see `app/providers.tsx`) — the pod answers, and the answer
 * is shown as it came ("Sent to Review", or why not). Everything else —
 * editing a kind, merging twins, removing a field — is the app's Data ›
 * Kinds. `diagnose.global` is read with Home's own key and options, so the
 * three share one cached answer. `?focus=<profileId>` highlights a kind.
 */

import { Button, Input, addToast } from "@heroui/react";
import { ArrowRight, ArrowUpRight, Search } from "lucide-react";
import Link from "next/link";
import { useMutation } from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";
import { useSearchParams } from "next/navigation";
import { trpc } from "../../../../lib/trpc";
import { useReplaceParams } from "../../../../lib/use-replace-params";
import { GraphMap } from "../../../_lib/graph-cell/graph-cell";
import { ViewSwitch } from "../../components/view-switch";
import { redirectToLoginIfUnauthorized } from "../../../../lib/auth-redirect";
import { navHref } from "../../../../lib/console-nav";
import { openIn } from "../../../../lib/open-in";
import {
  ExitFallback,
  ExitLink,
  useAppOpenAttempt,
  usePlacedExit,
} from "../../../../lib/exit-link";
import { objectMark } from "../../../_lib/object/kind-icon";
import { ConfirmModal } from "../../components/confirm-modal";
import { PageHeader, PageShell } from "../../components/page-header";
import {
  ResourceRowEmpty,
  ResourceRowError,
  ResourceRowSkeleton,
} from "../../components/resource-row";
import { SectionCard } from "../../components/section-card";
import { FilterChip, FilterRow } from "../../components/filter-chip";
import { GALLERY_GRID, markChipStyle } from "../../components/gallery-card";
import { PlaceCard } from "../../components/place-card";
import { StatusPill } from "../../components/status-pill";
import { useFocusRow } from "../../components/use-focus-row";
import { DIAGNOSE_QUERY_OPTIONS } from "../../../../lib/diagnose-query";
import {
  KINDS_DESCRIPTION,
  KINDS_TITLE,
  kindRows,
  retireOutcome,
  schemaFindings,
  shownTidyItems,
  tidyItems,
  TIDY_ROW_CAP,
  type TidyItem,
} from "./kinds-model";
import { kindsT } from "./copy";
import {
  filterKindCards,
  kindCards,
  kindHref,
  kindScopeValues,
  lifecycleStepLabel,
  linkedKinds,
  type KindCard,
} from "./kind-cards-model";

/** The desktop app's Data app holds the kind editor (`apps/manifest.ts` "data"). */
const DATA_APP = openIn({ kind: "app", appId: "data" });

/** How the kinds are drawn: their cards, or the bundle's `kinds-map` cell. */
export type KindsView = "gallery" | "map";
export const KINDS_VIEWS: readonly KindsView[] = ["gallery", "map"];
/** `?view=map` opens the map; anything else, the cards. */
export function kindsViewOf(param: string | null): KindsView {
  return param === "map" ? "map" : "gallery";
}

export function KindsPage() {
  const t = kindsT();
  const utils = trpc.useUtils();
  const profiles = trpc.profiles.list.useQuery(undefined, {
    staleTime: 60_000,
  });
  const counts = trpc.entities.adminListProfiles.useQuery(
    {},
    { staleTime: 60_000 }
  );
  const diagnose = trpc.diagnose.global.useQuery(
    undefined,
    DIAGNOSE_QUERY_OPTIONS
  );
  const workspaces = trpc.workspaces.adminListAll.useQuery(undefined, {
    staleTime: 60_000,
  });
  const overview = trpc.profiles.adminKindsOverview.useQuery(undefined, {
    staleTime: 60_000,
  });
  const [search, setSearch] = useState("");
  const [scope, setScope] = useState<string | null>(null);
  const params = useSearchParams();
  const replaceParams = useReplaceParams();
  const view = kindsViewOf(params.get("view"));
  const setView = (next: KindsView) =>
    replaceParams((p) => {
      if (next === "map") p.set("view", "map");
      else p.delete("view");
    });

  useEffect(() => {
    if (profiles.error) redirectToLoginIfUnauthorized(profiles.error);
  }, [profiles.error]);
  useFocusRow({ ready: !profiles.isLoading });

  const findings = useMemo(
    () => schemaFindings(diagnose.data?.sections),
    [diagnose.data]
  );
  const rows = useMemo(
    () =>
      kindRows(
        profiles.data?.profiles ?? [],
        counts.isSuccess ? counts.data : null,
        findings,
        new Map((workspaces.data ?? []).map((w) => [w.id, w.name] as const))
      ),
    [profiles.data, counts.isSuccess, counts.data, findings, workspaces.data]
  );
  const items = useMemo(() => tidyItems(rows, findings), [rows, findings]);
  const cards = useMemo(
    () => kindCards(rows, overview.isSuccess ? overview.data : null),
    [rows, overview.isSuccess, overview.data]
  );
  const scopes = useMemo(() => kindScopeValues(cards), [cards]);
  const shown = useMemo(
    () => filterKindCards(cards, { query: search, scope }),
    [cards, search, scope]
  );

  // ── Retire (the one act) ───────────────────────────────────────────────────
  const [confirming, setConfirming] = useState<TidyItem | null>(null);
  const [outcomes, setOutcomes] = useState<
    Record<string, { message: string; proposalId: string | null }>
  >({});
  const retire = useMutation({
    mutationFn: (a: { profileId: string; workspaceId: string }) =>
      utils.client.profiles.proposeRetire.mutate(
        { id: a.profileId },
        { context: { workspaceId: a.workspaceId } }
      ),
    onSuccess: (res, a) => {
      const key = `zero:${a.profileId}`;
      setOutcomes((o) => ({ ...o, [key]: retireOutcome(res) }));
      setConfirming(null);
      void utils.diagnose.global.invalidate();
      void utils.signals.invalidate();
    },
    onError: (err: { message: string; data?: { code?: string } }) => {
      setConfirming(null);
      if (redirectToLoginIfUnauthorized(err)) return;
      addToast({
        title: "That kind wasn’t sent to Review",
        description: err.message,
        color: "danger",
      });
    },
  });

  return (
    <PageShell>
      <PageHeader
        title={KINDS_TITLE}
        description={KINDS_DESCRIPTION}
        actions={<ExitLink exit={DATA_APP} label={t("exit.edit")} />}
      />

      <div className="flex flex-col gap-4">
        <TidySection
          loading={diagnose.isLoading}
          failed={diagnose.isError}
          onRetry={() => void diagnose.refetch()}
          items={items}
          outcomes={outcomes}
          onRetire={setConfirming}
        />

        <section aria-label="Every kind" className="flex flex-col gap-3">
          <FilterRow
            className="mb-0"
            // The map draws every kind: search and Where narrow the cards only.
            search={
              view === "map" ? undefined : (
                <Input
                  aria-label={t("search.aria")}
                  placeholder={t("search.placeholder")}
                  value={search}
                  onValueChange={setSearch}
                  size="sm"
                  radius="md"
                  variant="bordered"
                  startContent={
                    <Search size={14} className="text-foreground/40" />
                  }
                />
              )
            }
            filters={
              view !== "map" && scopes.length > 1 ? (
                <FilterChip
                  label={t("filter.scope")}
                  allLabel={t("filter.all")}
                  allCount={cards.length}
                  value={scope}
                  onChange={setScope}
                  options={scopes.map((s) => ({
                    id: s.scope,
                    label: s.scope,
                    count: s.count,
                  }))}
                />
              ) : undefined
            }
            // Cards or Map (mockup 1d50c9d5, "Kinds"): the map is the
            // bundle's `kinds-map` cell, kept in the address (`?view=map`).
            tabs={
              <ViewSwitch<KindsView>
                view={view}
                onChange={setView}
                layouts={KINDS_VIEWS}
                labels={{
                  aria: t("view.aria"),
                  gallery: t("view.gallery"),
                  map: t("view.map"),
                }}
              />
            }
          />
          {view === "map" ? (
            <GraphMap map="kinds-map" />
          ) : (
            <>
              {overview.isError && (
                <ResourceRowError
                  message={t("grid.overviewFailed")}
                  onRetry={() => void overview.refetch()}
                />
              )}
              {profiles.isLoading ? (
                <ResourceRowSkeleton count={6} />
              ) : profiles.isError ? (
                <ResourceRowError
                  message={t("grid.failed")}
                  onRetry={() => void profiles.refetch()}
                />
              ) : rows.length === 0 ? (
                <ResourceRowEmpty message={t("grid.none")} />
              ) : shown.length === 0 ? (
                <ResourceRowEmpty message={t("grid.noneHere")} />
              ) : (
                <div className={GALLERY_GRID}>
                  {shown.map((card) => (
                    <KindCardView
                      key={card.row.id}
                      card={card}
                      overviewLoading={overview.isLoading}
                    />
                  ))}
                </div>
              )}
            </>
          )}
        </section>
        {counts.isError && (
          <p className="px-1 text-[12px] text-foreground/65">
            Record counts couldn’t be read; they show as “—”.
          </p>
        )}
      </div>

      <ConfirmModal
        isOpen={confirming !== null}
        onClose={() => setConfirming(null)}
        onConfirm={() =>
          confirming?.action.kind === "retire" &&
          retire.mutate({
            profileId: confirming.action.profileId,
            workspaceId: confirming.action.workspaceId,
          })
        }
        title={`Retire ${confirming?.title ?? "this kind"}?`}
        consequence={
          <>
            This sends a proposal to Review. Once approved, the kind is hidden
            in every space and from agents. Nothing is deleted, and it can be
            brought back.
          </>
        }
        confirmLabel="Send to Review"
        confirmColor="warning"
        isPending={retire.isPending}
      />
    </PageShell>
  );
}

function KindCardView({
  card: { row, overview },
  overviewLoading,
}: {
  card: KindCard;
  overviewLoading: boolean;
}) {
  const t = kindsT();
  const profile = {
    slug: row.slug,
    label: row.name,
    uiHints: row.profile.uiHints as { icon?: string | null } | null,
    profileKind: row.profile.profileKind,
  };
  const mark = objectMark(row.slug, { profile });
  const role = row.profile.profileKind === "role";
  const steps = overview?.lifecycle ?? null;
  return (
    <PlaceCard
      rowId={row.id}
      href={kindHref(row.slug)}
      mark={
        <span
          aria-hidden
          className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl"
          style={markChipStyle(mark.color)}
        >
          <mark.Icon size={18} />
        </span>
      }
      title={row.name}
      pill={
        role
          ? t("card.role")
          : row.records === null
            ? undefined
            : t("card.records", { n: row.records })
      }
      description={
        overview === null ? undefined : steps ? (
          <span className="inline-flex flex-wrap items-center gap-1">
            {steps.map((step, i) => (
              <span key={step.key} className="inline-flex items-center gap-1">
                {i > 0 && (
                  <ArrowRight
                    aria-hidden
                    className="h-3 w-3 text-foreground/40"
                  />
                )}
                <span className="rounded bg-foreground/[0.06] px-1.5 py-px text-[11px] text-foreground/75">
                  {lifecycleStepLabel(step)}
                </span>
              </span>
            ))}
          </span>
        ) : (
          t("card.noLifecycle")
        )
      }
      stats={[
        row.scope,
        ...(overview
          ? [
              t("card.spaces", { n: overview.spaceIds.length }),
              ...(overview.processes.length > 0
                ? [t("card.processes", { n: overview.processes.length })]
                : []),
            ]
          : []),
        ...(row.pill
          ? [
              <StatusPill
                key="pill"
                kind={row.pill.kind}
                label={row.pill.label}
              />,
            ]
          : []),
      ]}
      links={(overview ? linkedKinds(overview) : []).map((k) => ({
        key: k.slug,
        href: kindHref(k.slug),
        label: k.name,
      }))}
      linksEmpty={
        overview === null || overviewLoading ? undefined : t("card.notLinked")
      }
      moreLinks={(n) => t("card.more", { n })}
    />
  );
}

function TidySection({
  loading,
  failed,
  onRetry,
  items,
  outcomes,
  onRetire,
}: {
  loading: boolean;
  failed: boolean;
  onRetry: () => void;
  items: TidyItem[];
  outcomes: Record<string, { message: string; proposalId: string | null }>;
  onRetire: (item: TidyItem) => void;
}) {
  const t = kindsT();
  const [showAll, setShowAll] = useState(false);
  // `null` on a phone: the mobile app cannot open the desktop Data app, so the
  // row offers no dead link and the line beneath the list says why. Every row
  // opens the same Data app, so one attempt covers them: a click that opened
  // nothing offers the download once, beneath the list.
  const appPlaced = usePlacedExit(DATA_APP);
  const appOpen = useAppOpenAttempt(appPlaced);
  const appHref = appPlaced.href;
  if (loading)
    return (
      <SectionCard title={t("tidy.title")}>
        <ResourceRowSkeleton count={2} />
      </SectionCard>
    );
  if (failed)
    return (
      <SectionCard title={t("tidy.title")}>
        <ResourceRowError message={t("tidy.failed")} onRetry={onRetry} />
      </SectionCard>
    );
  if (items.length === 0) return null;
  const anyInApp = items.some((i) => i.action.kind === "app");
  const shown = shownTidyItems(items, showAll);
  return (
    <SectionCard
      title={t("tidy.title")}
      hint={t("tidy.hint", { n: items.length })}
    >
      <ul className="-mx-2 flex flex-col">
        {shown.map((item) => {
          const outcome = outcomes[item.key];
          return (
            <li
              key={item.key}
              className="flex flex-col gap-2 border-b border-foreground/[0.05] px-2 py-3 last:border-b-0 sm:flex-row sm:items-start sm:justify-between"
            >
              <div className="flex min-w-0 flex-col gap-0.5">
                <span className="text-[13px] font-medium text-foreground">
                  {item.focusId ? (
                    <Link
                      href={navHref("kinds", { focus: item.focusId })}
                      className="hover:underline"
                    >
                      {item.title}
                    </Link>
                  ) : (
                    item.title
                  )}
                </span>
                <span className="text-[12.5px] leading-relaxed text-foreground/65">
                  {item.sentence}
                </span>
                {outcome && (
                  <span className="text-[12.5px] text-foreground" role="status">
                    {outcome.message}{" "}
                    {outcome.proposalId && (
                      <Link
                        href={navHref("review", { focus: outcome.proposalId })}
                        className="font-medium text-primary hover:underline"
                      >
                        {t("action.openReview")}
                      </Link>
                    )}
                  </span>
                )}
              </div>
              <div className="shrink-0">
                {item.action.kind === "retire" ? (
                  <Button
                    size="sm"
                    variant="flat"
                    radius="md"
                    isDisabled={outcome !== undefined}
                    onPress={() => onRetire(item)}
                  >
                    {t("action.retire")}
                  </Button>
                ) : appHref === null ? null : (
                  <Button
                    as="a"
                    href={appHref}
                    onPress={appOpen.onOpen}
                    size="sm"
                    variant="flat"
                    radius="md"
                    endContent={
                      <ArrowUpRight
                        className="h-3 w-3"
                        strokeWidth={1.75}
                        aria-hidden
                      />
                    }
                  >
                    {t("action.openApp")}
                  </Button>
                )}
              </div>
            </li>
          );
        })}
      </ul>
      {!showAll && items.length > TIDY_ROW_CAP && (
        <div className="pt-1">
          <Button
            size="sm"
            variant="light"
            radius="md"
            onPress={() => setShowAll(true)}
          >
            {t("tidy.showAll", { n: items.length })}
          </Button>
        </div>
      )}
      {anyInApp && (
        <div className="pt-2 text-[12px] empty:hidden">
          <ExitFallback exit={DATA_APP} />
          {appOpen.offer}
        </div>
      )}
    </SectionCard>
  );
}
