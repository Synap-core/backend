"use client";

/**
 * The Sources list: ONE list of connections, so the reader can see what
 * brings data in and fix what is broken (plan 49858f11 §2, slice U1).
 * A Collection page, column layout:
 *
 *   header   title, one line ("12 sources bring data in · 1 needs you"),
 *            ONE filled button, "Add a source"
 *   filters  ONE row: search · what comes in · state · space · whose (admins)
 *   cards    needs-you first; each a door to the connection's page
 *
 * It reads `connectors.sources` (one list over the five stores, both lenses;
 * slice U2), `sourceConfigs.list` (only for the older pollers' drawer),
 * `workspaces.list` (space names) and, when a GitHub account is listed,
 * `preferences.codeHostConnections` (its repositories, for its card). A failed read says so with Retry, never an
 * empty list; a store that could not be read is named above the list.
 */

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Button } from "@heroui/react";
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  PauseCircle,
  XCircle,
} from "lucide-react";
import { useMemo, useState, type ComponentType, type ReactNode } from "react";
import {
  resolveObjectIdentity,
  resolveObjectNoun,
} from "@synap-core/types/vocabulary";
import { trpc } from "../../../../lib/trpc";
import { formatRelative } from "../../../../lib/format";
import { useT } from "../../../../lib/i18n/locale-provider";
import { useReplaceParams } from "../../../../lib/use-replace-params";
import { useReauthOnUnauthorized } from "../../../_lib/object/use-reauth";
import { navLabel } from "../../../../lib/console-nav";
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
import { SegmentedChoice } from "../../components/segmented-choice";
import { useFocusRow } from "../../components/use-focus-row";
import { StatusPill } from "../../components/status-pill";
import { useConsoleRole } from "../../components/side-nav-role";
import { ServiceMark } from "../../../_lib/object/service-mark";
import { SourceConfigDrawer } from "./source-config-drawer";
import type { SourceConfigRow } from "./source-config-model";
import { SOURCE_LIST_CATALOGS } from "./source-list-copy";
import {
  codeHostBindingMessage,
  repositoryCount,
} from "./github-account-model";
import {
  CARD_STATES,
  RAW_KIND,
  buildCards,
  filterCards,
  filterValues,
  needsYou,
  pickParam,
  type CardState,
  type SourceCard,
  type SourceRowInput,
  type Whose,
} from "./source-list-model";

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
  const t = useT(SOURCE_LIST_CATALOGS);
  const router = useRouter();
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
  const configs = trpc.sourceConfigs.list.useQuery(undefined, {
    staleTime: 60_000,
    retry: false,
    enabled: isAdmin,
  });
  const spaces = trpc.workspaces.list.useQuery(undefined, {
    staleTime: 60_000,
    retry: false,
  });
  useReauthOnUnauthorized(mine.error, all.error);

  const search = useDebouncedQuery();
  const [openConfig, setOpenConfig] = useState<string | null>(null);

  const spaceNames = useMemo(
    () => new Map((spaces.data ?? []).map((s) => [s.id, s.name] as const)),
    [spaces.data]
  );
  const cards = useMemo(
    () =>
      buildCards({
        sources: (read.data?.sources ?? []) as SourceRowInput[],
        mineIds: new Set((mine.data?.sources ?? []).map((r) => r.id)),
        spaceNames,
      }),
    [read.data, mine.data, spaceNames]
  );
  // A GitHub account's card counts its repositories: the person's own
  // installations (the same read and cache as its page and Settings ›
  // Review), read only when such a card exists. Not read or failed: the
  // card says "GitHub account" and no number.
  const hasCodeHost = cards.some((c) => c.store === "code_host");
  const codeHost = trpc.preferences.codeHostConnections.useQuery(undefined, {
    staleTime: 30_000,
    retry: false,
    enabled: hasCodeHost,
  });
  const repoCounts = useMemo(
    () =>
      new Map<string, ReturnType<typeof repositoryCount>>(
        (codeHost.data?.connections ?? []).map(
          (c) =>
            [
              `code_host:${c.installationId}`,
              repositoryCount(c.repositories),
            ] as const
        )
      ),
    [codeHost.data]
  );
  const unavailable = read.data?.unavailable ?? [];
  const unavailableLine = t("unavailable", {
    stores: unavailable.map((u) => t(`store.${u}`)).join(", "),
  });

  const values = useMemo(() => filterValues(cards), [cards]);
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
  // `?focus=<connectionId>` (from ⌘K or a rule that names a connection): its card is scrolled to and ringed.
  useFocusRow({ ready, attribute: "data-source-card" });
  const attention = cards.filter(needsYou).length;
  const moving = cards.filter((c) => c.state === "needs_moving").length;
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
        title={navLabel("sources")}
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
              {moving > 0 && (
                <>
                  <span aria-hidden> · </span>
                  {t("page.moving", { k: moving })}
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

      {ready && cards.length > 0 && (
        <FilterRow
          search={
            <ListSearch
              value={search.input}
              onChange={search.setInput}
              label={t("search.label")}
              className=""
            />
          }
          tabs={
            isAdmin ? (
              <SegmentedChoice<Whose>
                radio
                ariaLabel={t("filter.whose")}
                options={[
                  { key: "mine", label: t("filter.whoseMine") },
                  { key: "everyone", label: t("filter.whoseEveryone") },
                ]}
                active={whose}
                onSelect={(next) =>
                  replaceParams((q) => {
                    if (next === "mine") q.delete("whose");
                    else q.set("whose", next);
                  })
                }
              />
            ) : undefined
          }
          filters={
            <>
              {kindOptions.length > 0 && (
                <FilterChip
                  label={t("filter.kind")}
                  allLabel={t("filter.kindAll")}
                  param="kind"
                  value={kind}
                  options={kindOptions}
                />
              )}
              <FilterChip
                label={t("filter.state")}
                allLabel={t("filter.stateAll")}
                param="state"
                value={state}
                options={stateOptions}
              />
              {spaceOptions.length > 0 && (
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
        <Invitation />
      ) : shown.length === 0 ? (
        <div className="flex flex-col items-center gap-2 px-3 py-8 text-center">
          <p className="text-[12.5px] text-foreground/65">
            {t("emptyFiltered")}
          </p>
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
        <ul aria-label={t("list.label")} className="flex flex-col gap-2">
          {shown.map((card) => (
            <li key={card.id}>
              <SourceCardView
                card={card}
                repositories={repoCounts.get(card.id) ?? null}
                onOpen={
                  card.href
                    ? () => router.push(card.href!)
                    : () => setOpenConfig(card.id.replace(/^config:/, ""))
                }
              />
            </li>
          ))}
        </ul>
      )}

      {isAdmin && configs.isError && (
        <div className="mt-3">
          <ResourceRowError
            message={t("failedPollers")}
            onRetry={() => void configs.refetch()}
          />
        </div>
      )}
      <SourceConfigDrawer
        row={
          ((configs.data ?? []) as SourceConfigRow[]).find(
            (c) => c.id === openConfig
          ) ?? null
        }
        onClose={() => setOpenConfig(null)}
      />
      {footer && <div className="mt-8">{footer}</div>}
    </PageShell>
  );
}

/** The empty list: an invitation; the filled button is the header's. */
function Invitation() {
  const t = useT(SOURCE_LIST_CATALOGS);
  return (
    <div
      data-sources-empty=""
      className="flex flex-col items-center gap-2 px-3 py-10 text-center"
    >
      <p className="text-[14px] font-medium text-foreground">
        {t("empty.title")}
      </p>
      <p className="max-w-md text-[12.5px] text-foreground/65">
        {t("empty.body")}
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

/** One connection: its mark, name and binding, what comes in, ONE state, its last arrival. */
function SourceCardView({
  card,
  repositories,
  onOpen,
}: {
  card: SourceCard;
  /** A GitHub account's repositories (`repositoryCount`); null = not known. */
  repositories: number | "all" | null;
  onOpen: () => void;
}) {
  const t = useT(SOURCE_LIST_CATALOGS);
  const codeHostBinding =
    card.store === "code_host" ? codeHostBindingMessage(repositories) : null;
  const binding = codeHostBinding
    ? codeHostBinding.key === "card.codeHostRepos"
      ? t(codeHostBinding.key, { n: codeHostBinding.n })
      : t(codeHostBinding.key)
    : card.state === "needs_moving"
      ? t("card.poller")
      : (card.workspaceName ?? (card.mine ? null : t("card.notMine")));
  const arrival = card.lastArrival
    ? t("card.lastArrival", { when: formatRelative(card.lastArrival) })
    : t("card.noArrival");
  const body = (
    <>
      <ServiceMark service={card.service} size={24} decorative />
      <span className="flex min-w-0 flex-1 flex-col gap-1">
        <span className="flex min-w-0 items-baseline gap-2">
          <span className="truncate text-[13.5px] font-medium text-foreground">
            {card.name}
          </span>
          {binding && (
            <span className="truncate text-[12px] text-foreground/65">
              {binding}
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
        <span className="text-[11.5px] text-foreground/65">{arrival}</span>
      </span>
    </>
  );
  const className =
    "flex w-full items-center gap-3 rounded-medium p-3 text-left ring-1 ring-inset ring-foreground/10 bg-foreground/[0.02] transition-colors hover:bg-content2/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40";
  return card.href ? (
    <Link href={card.href} className={className} data-source-card={card.id}>
      {body}
    </Link>
  ) : (
    <button
      type="button"
      onClick={onOpen}
      className={className}
      data-source-card={card.id}
    >
      {body}
    </button>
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
    <span className="inline-flex items-center gap-1.5 rounded bg-foreground/[0.06] px-1.5 py-0.5 text-[11px] text-foreground/85">
      <span
        aria-hidden
        className="h-1.5 w-1.5 rounded-full"
        style={{ backgroundColor: identity.color }}
      />
      {identity.label}
    </span>
  );
}
