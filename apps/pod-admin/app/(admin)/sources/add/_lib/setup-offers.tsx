"use client";

/**
 * What a connected tool could switch on (`connectors.setupOffers`) and the one
 * request that does it (`connectors.applySetupOffers`), drawn for the success
 * step (pod document 3cf15254 §4-§8). Every decision is `setup-offers-model.ts`;
 * this file only draws.
 *
 * Every offer starts ON. The step's primary button becomes "Turn on N" while
 * any is on and unanswered, so the hook is the step's, not the section's. A
 * level that failed to read is said, with a retry, never drawn as empty.
 */

import { Button, Switch } from "@heroui/react";
import { resolveObjectNoun } from "@synap-core/types/vocabulary";
import { Check, ChevronDown, Clock, Lock, X, Zap } from "lucide-react";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useState } from "react";
import { trpc } from "../../../../../lib/trpc";
import { redirectToLoginIfUnauthorized } from "../../../../../lib/auth-redirect";
import {
  useConsoleLocale,
  useT,
} from "../../../../../lib/i18n/locale-provider";
import {
  ResourceRowError,
  ResourceRowSkeleton,
} from "../../../components/resource-row";
import { ADD_SOURCE_CATALOGS } from "./add-source-copy";
import { capRows } from "./add-source-model";
import {
  applyOffersOf,
  canChooseWrites,
  isOn,
  OFFER_CAP,
  offerDoorOf,
  offersViewOf,
  outcomeCounts,
  pendingCount,
  resultsByKey,
  trpcErrorOf,
  type OfferRow,
  type OffersView,
  type RowResult,
} from "./setup-offers-model";

function isNotFound(error: unknown): boolean {
  return (
    (error as { data?: { code?: string } } | null | undefined)?.data?.code ===
    "NOT_FOUND"
  );
}

/**
 * How an offer (or a verb) runs. Plain text when it cannot be changed; where
 * it can, a button whose name starts with what it shows, pressed when the
 * offer runs by itself.
 */
export function ModeChip({
  mode,
  name,
  onPress,
}: {
  mode: "ask" | "auto";
  name?: string;
  onPress?: () => void;
}) {
  const t = useT(ADD_SOURCE_CATALOGS);
  const auto = mode === "auto";
  const shown = t(auto ? "success.offers.runsByItself" : "success.asksFirst");
  const attr = auto ? { "data-runs-by-itself": "" } : { "data-asks-first": "" };
  const cls =
    "inline-flex items-center gap-1 rounded-md bg-foreground/[0.08] px-1.5 py-0.5 type-meta font-medium text-foreground";
  const Icon = auto ? Zap : Lock;
  if (!onPress) {
    return (
      <span {...attr} className={cls}>
        <Icon className="h-3 w-3" aria-hidden />
        {shown}
      </span>
    );
  }
  return (
    <button
      type="button"
      {...attr}
      aria-pressed={auto}
      aria-label={t("success.offers.changeMode", {
        mode: shown,
        name: name ?? "",
      })}
      className={`${cls} min-h-6 cursor-pointer`}
      onClick={onPress}
    >
      <Icon className="h-3 w-3" aria-hidden />
      {shown}
      <ChevronDown className="h-3 w-3 text-foreground/60" aria-hidden />
    </button>
  );
}

type OffersTarget = { provider: string } | { capabilityId: string };

/** A key package is read by its capability id; an account by its provider. */
export function useSetupOffers(
  service: string,
  capabilityId: string | null,
  enabled: boolean
) {
  const target: OffersTarget = useMemo(
    () => (capabilityId ? { capabilityId } : { provider: service }),
    [capabilityId, service]
  );
  const read = trpc.connectors.setupOffers.useQuery(target, {
    enabled,
    retry: false,
    staleTime: 0,
  });
  const apply = trpc.connectors.applySetupOffers.useMutation();
  const [off, setOff] = useState<ReadonlySet<string>>(new Set());
  const [auto, setAuto] = useState<ReadonlySet<string>>(new Set());
  const [results, setResults] = useState<Record<string, RowResult>>({});
  const [requestFailed, setRequestFailed] = useState(false);
  const [all, setAll] = useState(false);
  useEffect(() => {
    if (read.error) redirectToLoginIfUnauthorized(read.error);
  }, [read.error]);

  // A tool the pod has not seen has nothing to offer: a fact, not a failure.
  const view: OffersView | null = useMemo(
    () =>
      read.data && !read.isError
        ? offersViewOf(read.data as Parameters<typeof offersViewOf>[0])
        : null,
    [read.data, read.isError]
  );
  const readFailed = read.isError && !isNotFound(read.error);

  const run = useCallback(
    async (rows: OfferRow[]) => {
      if (rows.length === 0) return;
      setRequestFailed(false);
      try {
        const out = await apply.mutateAsync({
          ...target,
          offers: applyOffersOf(rows, auto),
        });
        setResults((prev) => ({
          ...prev,
          ...resultsByKey(rows, out.results),
        }));
      } catch (error) {
        redirectToLoginIfUnauthorized(trpcErrorOf(error));
        setRequestFailed(true);
      }
    },
    [apply, auto, target]
  );

  const rows = view?.rows ?? [];
  const pending = pendingCount(rows, off, results);
  // What is still on and unanswered, as of NOW: a retry honours the switches.
  const turnOn = () =>
    void run(rows.filter((r) => isOn(off, r.key) && !(r.key in results)));
  return {
    read,
    view,
    readFailed,
    rows,
    off,
    auto,
    results,
    requestFailed,
    all,
    setAll,
    applying: apply.isPending,
    pending,
    toggle: (key: string) =>
      setOff((prev) => {
        const next = new Set(prev);
        if (!next.delete(key)) next.add(key);
        return next;
      }),
    toggleAuto: (key: string) =>
      setAuto((prev) => {
        const next = new Set(prev);
        if (!next.delete(key)) next.add(key);
        return next;
      }),
    turnOn,
    retryRow: (row: OfferRow) => void run([row]),
    retryRequest: turnOn,
  };
}
export type SetupOffers = ReturnType<typeof useSetupOffers>;

function OfferResult({
  result,
  door,
  onRetry,
  busy,
}: {
  result: RowResult;
  door: string | null;
  onRetry: () => void;
  busy: boolean;
}) {
  const t = useT(ADD_SOURCE_CATALOGS);
  const router = useRouter();
  if (result.status === "applied" || result.status === "proposed") {
    const applied = result.status === "applied";
    const label = (
      <>
        {applied ? (
          <Check className="h-3.5 w-3.5" aria-hidden />
        ) : (
          <Clock className="h-3.5 w-3.5" aria-hidden />
        )}
        {t(applied ? "success.offers.applied" : "success.offers.proposed")}
      </>
    );
    return (
      <span className="flex flex-col gap-0.5">
        <span
          data-offer-result={result.status}
          className={`inline-flex items-center gap-1 type-caption ${
            applied ? "text-status-healthy" : "text-status-stale"
          }`}
        >
          {door ? (
            <Button
              size="sm"
              variant="light"
              radius="md"
              className="gap-1 text-current"
              onPress={() => router.push(door)}
            >
              {label}
            </Button>
          ) : (
            label
          )}
        </span>
        {result.modeNotSet && (
          <span
            data-offer-mode-not-set=""
            className="type-caption text-foreground/75"
          >
            {t("success.offers.modeNotSet")}
          </span>
        )}
      </span>
    );
  }
  return (
    <span
      data-offer-result="failed"
      role="alert"
      className="flex flex-wrap items-center gap-2 type-caption text-status-down"
    >
      <X className="h-3.5 w-3.5" aria-hidden />
      <span>{result.reason ?? t("success.offers.failed")}</span>
      <Button
        size="sm"
        variant="light"
        radius="md"
        isDisabled={busy}
        onPress={onRetry}
      >
        {t("success.tryAgain")}
      </Button>
    </span>
  );
}

function OfferItem({ row, offers }: { row: OfferRow; offers: SetupOffers }) {
  const t = useT(ADD_SOURCE_CATALOGS);
  const locale = useConsoleLocale();
  const result = offers.results[row.key];
  // A catalog install is "From the catalog", never the internal noun "Package".
  const noun = row.installable
    ? t("success.offers.fromCatalog")
    : resolveObjectNoun(row.kind, locale);
  const caption = row.description ? `${noun} · ${row.description}` : noun;
  // A catalog install stamps no mode, so it draws none: nothing unbacked.
  const mode = row.installable ? null : row.readOnly ? (
    <ModeChip mode="auto" />
  ) : (
    <ModeChip
      mode={offers.auto.has(row.key) ? "auto" : "ask"}
      name={row.name}
      onPress={() => offers.toggleAuto(row.key)}
    />
  );
  return (
    <li
      data-offer={row.key}
      data-offer-on={isOn(offers.off, row.key) ? "" : undefined}
      className="flex flex-col gap-1"
    >
      {result ? (
        <>
          <span className="type-body text-foreground">{row.name}</span>
          <OfferResult
            result={result}
            door={offerDoorOf(row, result)}
            busy={offers.applying}
            onRetry={() => offers.retryRow(row)}
          />
        </>
      ) : (
        <>
          <Switch
            size="sm"
            isSelected={isOn(offers.off, row.key)}
            onValueChange={() => offers.toggle(row.key)}
            isDisabled={offers.applying}
          >
            {row.name}
          </Switch>
          <p className="line-clamp-1 type-caption text-foreground/75">
            {caption}
          </p>
          {mode && <div>{mode}</div>}
        </>
      )}
    </li>
  );
}

/**
 * What else the tool could switch on: up to three rows, each a switch that
 * starts ON. While the read is out a quiet placeholder holds the room, so the
 * step does not jump. A row that failed stays drawn, past the cap.
 */
export function SetupOffersSection({ offers }: { offers: SetupOffers }) {
  const t = useT(ADD_SOURCE_CATALOGS);
  if (offers.read.isLoading) {
    return (
      <div data-setup-offers-loading="">
        <ResourceRowSkeleton count={2} />
      </div>
    );
  }
  const failures = offers.readFailed
    ? [t("success.offers.readFailed")]
    : [
        ...(offers.view?.inPodFailed ? [t("success.offers.inPodFailed")] : []),
        ...(offers.view?.catalogFailed
          ? [t("success.offers.catalogFailed")]
          : []),
      ];
  if (offers.rows.length === 0 && failures.length === 0) return null;
  const capped = new Set(
    capRows(offers.rows, offers.all, OFFER_CAP).shown.map((r) => r.key)
  );
  const shown = offers.rows.filter(
    (r) => capped.has(r.key) || offers.results[r.key]?.status === "failed"
  );
  const hidden = offers.rows.length - shown.length;
  const choosable = shown.some(
    (r) => canChooseWrites(r) && !(r.key in offers.results)
  );
  return (
    <section
      data-setup-offers={offers.rows.length}
      aria-labelledby="cs-offers"
      className="cs-rise flex flex-col gap-2"
    >
      <h2 id="cs-offers" className="type-caption font-medium text-foreground">
        {t("success.offers.title")}
      </h2>
      {failures.map((message) => (
        <ResourceRowError
          key={message}
          compact
          message={message}
          retrying={offers.read.isFetching}
          onRetry={() => void offers.read.refetch()}
        />
      ))}
      {choosable && (
        <p data-offers-hint="" className="type-caption text-foreground/75">
          {t("success.offers.hint")}
        </p>
      )}
      {offers.rows.length > 0 && (
        <ul className="flex flex-col gap-3">
          {shown.map((row) => (
            <OfferItem key={row.key} row={row} offers={offers} />
          ))}
        </ul>
      )}
      {offers.requestFailed && (
        <ResourceRowError
          compact
          message={t("success.offers.applyFailed")}
          retrying={offers.applying}
          onRetry={offers.retryRequest}
        />
      )}
      {(hidden > 0 || offers.all) && offers.rows.length > OFFER_CAP && (
        <div>
          <Button
            size="sm"
            variant="light"
            radius="md"
            onPress={() => offers.setAll(!offers.all)}
          >
            {offers.all
              ? t("grid.showFewer")
              : t("grid.showAll", { n: offers.rows.length })}
          </Button>
        </div>
      )}
    </section>
  );
}

/** The batch outcome, said once to a screen reader after a request answers. */
export function OffersAnnouncement({
  results,
}: {
  results: Readonly<Record<string, RowResult>>;
}) {
  const t = useT(ADD_SOURCE_CATALOGS);
  const c = outcomeCounts(results);
  const text = [
    c.applied > 0 && t("success.offers.outcome.applied", { n: c.applied }),
    c.proposed > 0 && t("success.offers.outcome.proposed", { n: c.proposed }),
    c.failed > 0 && t("success.offers.outcome.failed", { n: c.failed }),
  ]
    .filter(Boolean)
    .join(". ");
  return (
    <p
      role="status"
      aria-live="polite"
      className="sr-only"
      data-offers-announcement=""
    >
      {text}
    </p>
  );
}
