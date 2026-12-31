"use client";

/**
 * The Sources list: ONE list of connections, so the reader can see what
 * brings data in and fix what is broken (plan 49858f11 §2, slice U1).
 * A Collection page, column layout:
 *
 *   header   title, one line ("12 sources bring data in · 1 needs you"),
 *            ONE filled button, "Add a source"
 *   filters  ONE row: search · what comes in · state · space · Show (admins)
 *   rows     needs-you first; ONE per service (Google once, however many
 *            connections it holds), each a door to its service page; an
 *            address that names no service is its own row
 *
 * It reads `connectors.sources` (one list over the five stores, both lenses;
 * slices U2, R2a), `workspaces.list` (space names). It draws `services[]`, never `sources[]`.
 * A failed read says so with Retry, never an empty list; a store that could
 * not be read is named above the list.
 */

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Button } from "@heroui/react";
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  PauseCircle,
  XCircle,
} from "lucide-react";
import {
  useEffect,
  useMemo,
  useState,
  type ComponentType,
  type ReactNode,
} from "react";
import {
  resolveObjectIdentity,
  resolveObjectNoun,
} from "@synap-core/types/vocabulary";
import { trpc } from "../../../../lib/trpc";
import { formatRelative } from "../../../../lib/format";
import { useT } from "../../../../lib/i18n/locale-provider";
import { useReplaceParams } from "../../../../lib/use-replace-params";
import { useReauthOnUnauthorized } from "../../../_lib/object/use-reauth";
import { PageHeader, PageShell } from "../../components/page-header";
import { FilterChip, FilterRow } from "../../components/filter-chip";
import type {
  FilterOption,
  FilterTone,
} from "../../components/filter-chip-model";
import { kindOption } from "../../components/filter-options";
import {
  ListSearch,
  useDebouncedQuery,
} from "../../components/list-search-box";
import {
  ResourceRowError,
  ResourceRowSkeleton,
} from "../../components/resource-row";
import { useFocusRow } from "../../components/use-focus-row";
import { StatusPill } from "../../components/status-pill";
import { useConsoleRole } from "../../components/side-nav-role";
import { ServiceMark } from "../../../_lib/object/service-mark";
import { SOURCE_LIST_CATALOGS } from "./source-list-copy";
import {
  CARD_STATES,
  RAW_KIND,
  LIST_CAP,
  buildServiceCards,
  capCards,
  ownerMark,
  filterCards,
  filterValues,
  needsYou,
  pickParam,
  type CardState,
  type ServiceCard,
  type ServiceInput,
  type Whose,
} from "./source-list-model";
import { serviceKeyOfConnection } from "./service-page-model";
import { useSettingsTitle } from "../../components/use-settings-title";

/** The Add a source step flow. */
export const ADD_A_SOURCE_HREF = "/sources/add";

const STATE_MARK: Record<
  CardState,
  { icon: ComponentType<{ className?: string }>; tone: FilterTone }
> = {
  needs_you: { icon: AlertTriangle, tone: "stale" },
  failing: { icon: XCircle, tone: "down" },
  needs_moving: { icon: Clock, tone: "stale" },
  live: { icon: CheckCircle2, tone: "healthy" },
  paused: { icon: PauseCircle, tone: "unknown" },
};

export function SourcesList({ footer }: { footer?: ReactNode }) {
  const settingsTitle = useSettingsTitle("sources");
  const t = useT(SOURCE_LIST_CATALOGS);
  const params = useSearchParams();
  const replaceParams = useReplaceParams();
  const isAdmin = useConsoleRole() === "admin";
  const whose: Whose =
    isAdmin && params.get("whose") === "everyone" ? "everyone" : "mine";

  // ONE read, two lenses: `mine` always (it also marks which of "Everyone"
  // the caller owns), `everyone` for an admin who asked for it.
  const mine = trpc.connectors.sources.useQuery(
    { whose: "mine" },
    { staleTime: 30_000, retry: false }
  );
  const all = trpc.connectors.sources.useQuery(
    { whose: "everyone" },
    {
      staleTime: 60_000,
      retry: false,
      enabled: isAdmin && whose === "everyone",
    }
  );
  const read = whose === "everyone" ? all : mine;
  const spaces = trpc.workspaces.list.useQuery(undefined, {
    staleTime: 60_000,
    retry: false,
  });
  useReauthOnUnauthorized(mine.error, all.error);

  const search = useDebouncedQuery();

  const spaceNames = useMemo(
    () => new Map((spaces.data ?? []).map((s) => [s.id, s.name] as const)),
    [spaces.data]
  );
  const cards = useMemo(
    () =>
      buildServiceCards({
        services: (read.data?.services ?? []) as ServiceInput[],
        mineIds: new Set(
          (mine.data?.services ?? []).flatMap((e) =>
            e.connections.map((c) => c.id)
          )
        ),
        spaceNames,
      }),
    [read.data, mine.data, spaceNames]
  );
  const unavailable = read.data?.unavailable ?? [];
  const unavailableLine = t("unavailable", {
    stores: unavailable.map((u) => t(`store.${u}`)).join(", "),
  });

  const values = useMemo(
    () => filterValues(cards, spaceNames),
    [cards, spaceNames]
  );
  const kind = pickParam(
    params.get("kind"),
    values.kinds.map(([k]) => k)
  );
  const state = pickParam(params.get("state"), CARD_STATES);
  // A space link (`/sources?space=<id>`, the space page's door) is honoured
  // even when that space holds no source yet: it then reads "no match", with
  // Clear filters, never the unfiltered list.
  const space = params.get("space") || null;
  const shown = useMemo(
    () => filterCards(cards, { query: search.query, kind, state, space }),
    [cards, search.query, kind, state, space]
  );

  const failed = mine.isError || (whose === "everyone" && all.isError);
  const loading = read.isLoading;
  const ready = !failed && !loading;
  // `?focus=<id>` (from ⌘K or a rule that names a connection): the row of the
  // SERVICE that holds it is scrolled to and ringed, so a connection id is
  // first turned into its service's key.
  const focus = params.get("focus");
  const focusKey =
    ready && focus
      ? serviceKeyOfConnection(
          read.data?.services ?? [],
          read.data?.sources ?? [],
          focus
        )
      : null;
  useEffect(() => {
    if (focus && focusKey && focusKey !== focus) {
      replaceParams((q) => q.set("focus", focusKey));
    }
  }, [focus, focusKey, replaceParams]);
  useFocusRow({ ready, attribute: "data-source-card" });
  const attention = cards.filter(needsYou).length;
  const [showAll, setShowAll] = useState(false);
  const retry = () => {
    if (mine.isError) void mine.refetch();
    if (whose === "everyone" && all.isError) void all.refetch();
  };

  const kindOptions = values.kinds.map(([k, n]) =>
    k === RAW_KIND
      ? ({ id: k, label: t("kind.raw"), count: n } as FilterOption)
      : { ...kindOption(k, { count: n }), label: resolveObjectNoun(k) }
  );
  const stateOptions: FilterOption<CardState>[] = values.states.map(
    ([s, n]) => ({
      id: s,
      label: t(`state.${s}`),
      count: n,
      icon: STATE_MARK[s].icon as FilterOption["icon"],
      tone: STATE_MARK[s].tone,
    })
  );
  const spaceOptions: FilterOption[] = values.spaces.map(([id, name, n]) => ({
    id,
    label: name,
    count: n,
  }));

  return (
    <PageShell>
      <PageHeader
        title={settingsTitle}
        description={
          ready && cards.length > 0 ? (
            <span data-sources-summary="">
              {t("page.summary", { n: cards.length })}
              {attention > 0 && (
                <>
                  <span aria-hidden> · </span>
                  {t("page.needs", { m: attention })}
                </>
              )}
            </span>
          ) : undefined
        }
        actions={
          <Button
            as={Link}
            href={ADD_A_SOURCE_HREF}
            color="primary"
            radius="md"
            data-add-source=""
          >
            {t("page.add")}
          </Button>
        }
      />

      {ready && (cards.length > 0 || isAdmin) && (
        <FilterRow
          search={
            cards.length > 0 ? (
              <ListSearch
                value={search.input}
                onChange={search.setInput}
                label={t("search.label")}
                className=""
              />
            ) : undefined
          }
          filters={
            <>
              {isAdmin && (
                // ONE chip, a menu of two values (decision afab5911): members
                // only ever see their own, so only an admin is asked.
                <FilterChip<Whose>
                  label={t("filter.whose")}
                  allLabel={null}
                  param="whose"
                  value={whose}
                  defaultValue="mine"
                  clearable={false}
                  showCount={false}
                  options={[
                    { id: "mine", label: t("filter.whoseMine") },
                    { id: "everyone", label: t("filter.whoseEveryone") },
                  ]}
                />
              )}
              {cards.length > 0 && kindOptions.length > 0 && (
                <FilterChip
                  label={t("filter.kind")}
                  allLabel={t("filter.kindAll")}
                  param="kind"
                  value={kind}
                  options={kindOptions}
                />
              )}
              {cards.length > 0 && (
                <FilterChip
                  label={t("filter.state")}
                  allLabel={t("filter.stateAll")}
                  param="state"
                  value={state}
                  options={stateOptions}
                />
              )}
              {cards.length > 0 && spaceOptions.length > 0 && (
                <FilterChip
                  label={t("filter.space")}
                  allLabel={t("filter.spaceAll")}
                  param="space"
                  value={space}
                  options={spaceOptions}
                />
              )}
            </>
          }
        />
      )}

      {ready && unavailable.length > 0 && cards.length > 0 && (
        <div data-sources-unavailable="" className="mb-3">
          <ResourceRowError
            compact
            message={unavailableLine}
            onRetry={() => void read.refetch()}
          />
        </div>
      )}

      {loading ? (
        <ResourceRowSkeleton count={4} />
      ) : failed ? (
        <ResourceRowError
          message={t(mine.isError ? "failed" : "failedEveryone")}
          onRetry={retry}
        />
      ) : cards.length === 0 && unavailable.length > 0 ? (
        // A store that could not be read is not "no sources": say so, never
        // invite to add one.
        <ResourceRowError
          message={unavailableLine}
          onRetry={() => void read.refetch()}
        />
      ) : cards.length === 0 ? (
        <Invitation whose={whose} />
      ) : shown.length === 0 ? (
        <div className="flex flex-col items-center gap-2 px-3 py-8 text-center">
          <p className="type-meta text-foreground/65">{t("emptyFiltered")}</p>
          <Button
            size="sm"
            variant="flat"
            radius="md"
            data-clear-filters=""
            onPress={() => {
              search.setInput("");
              replaceParams((q) => {
                q.delete("kind");
                q.delete("state");
                q.delete("space");
              });
            }}
          >
            {t("clearFilters")}
          </Button>
        </div>
      ) : (
        <>
          <ul aria-label={t("list.label")} className="flex flex-col gap-2">
            {capCards(shown, showAll || !!focus).map((card) => (
              <li key={card.key}>
                <ServiceRow card={card} whose={whose} />
              </li>
            ))}
          </ul>
          {!showAll && !focus && shown.length > LIST_CAP && (
            <Button
              size="sm"
              variant="flat"
              radius="md"
              className="mt-3"
              data-show-all=""
              onPress={() => setShowAll(true)}
            >
              {t("showAll", { n: shown.length })}
            </Button>
          )}
        </>
      )}

      {footer && <div className="mt-8">{footer}</div>}
    </PageShell>
  );
}

/** The empty list: an invitation; the filled button is the header's. */
function Invitation({ whose }: { whose: Whose }) {
  const t = useT(SOURCE_LIST_CATALOGS);
  const own = whose === "mine";
  return (
    <div
      data-sources-empty=""
      className="flex flex-col items-center gap-2 px-3 py-10 text-center"
    >
      <p className="type-row-title font-medium text-foreground">
        {t(own ? "empty.mine.title" : "empty.title")}
      </p>
      <p className="max-w-md type-meta text-foreground/65">
        {t(own ? "empty.mine.body" : "empty.body")}
      </p>
      <Button
        as={Link}
        href={ADD_A_SOURCE_HREF}
        variant="flat"
        radius="md"
        className="mt-2"
      >
        {t("page.add")}
      </Button>
    </div>
  );
}

/**
 * One service: its mark, name, what comes in, the worst state of its
 * connections, how many there are and the last arrival. Its connections are
 * on its page, never here.
 */
function ServiceRow({ card, whose }: { card: ServiceCard; whose: Whose }) {
  const t = useT(SOURCE_LIST_CATALOGS);
  const owner = ownerMark(card, whose);
  const arrival = card.lastArrival
    ? t("card.lastArrival", { when: formatRelative(card.lastArrival) })
    : t("card.noArrival");
  return (
    <Link
      href={card.href}
      data-source-card={card.key}
      className="flex w-full items-center gap-3 rounded-medium p-3 text-left ring-1 ring-inset ring-foreground/10 bg-foreground/[0.02] transition-colors hover:bg-content2/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
    >
      <ServiceMark service={card.service} size={24} decorative />
      <span className="flex min-w-0 flex-1 flex-col gap-1">
        <span className="flex min-w-0 items-baseline gap-2">
          <span className="truncate type-caption font-medium text-foreground">
            {card.name}
          </span>
          {card.kind === "service" && card.connectionCount > 1 && (
            <span className="truncate type-meta text-foreground/65">
              {t("card.connections", { n: card.connectionCount })}
            </span>
          )}
          {owner && (
            <span className="shrink-0 type-meta text-foreground/65">
              {owner.key === "card.members"
                ? t(owner.key, { n: owner.n })
                : t(owner.key)}
            </span>
          )}
        </span>
        {card.kinds.length > 0 && (
          <span className="flex flex-wrap gap-1">
            {card.kinds.map((k) => (
              <IntakeChip key={k} kind={k} />
            ))}
          </span>
        )}
      </span>
      <span className="flex shrink-0 flex-col items-end gap-1">
        <StatusPill
          kind={card.tone}
          label={t(`state.${card.state}`)}
          quiet={card.state === "live"}
        />
        <span className="type-meta text-foreground/65">{arrival}</span>
      </span>
    </Link>
  );
}

/** What comes in: the kind's name, one colour per kind from the tokens. */
export function IntakeChip({ kind }: { kind: string }) {
  const t = useT(SOURCE_LIST_CATALOGS);
  const identity =
    kind === RAW_KIND
      ? { label: t("kind.raw"), color: "currentColor" }
      : {
          label: resolveObjectNoun(kind),
          color: resolveObjectIdentity(kind).color,
        };
  return (
    <span className="inline-flex items-center gap-1.5 rounded bg-foreground/[0.06] px-1.5 py-0.5 type-label text-foreground/85">
      <span
        aria-hidden
        className="h-1.5 w-1.5 rounded-full"
        style={{ backgroundColor: identity.color }}
      />
      {identity.label}
    </span>
  );
}
