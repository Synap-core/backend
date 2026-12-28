"use client";

/**
 * The success step of "Add a source" (pod document 3cf15254): ONE connected
 * source, so the reader sees what it now gives them and can go on. The same
 * step for every account a person connects.
 *
 * States, one at a time, each from what the pod PROVED (`successViewOf`):
 *   arriving   the account read is not back yet: a waiting ring, no check;
 *   success    the account reads connected: the ring closes, the check draws,
 *              the account's name, what it switched on, GitHub's repositories;
 *   needsYes   connected, its install waits on a yes: review it;
 *   failed     the read failed, or no such account: say so, with a way on.
 *
 * Reads that exist today: `connectors.providers` (through the connect hook),
 * `connectors.sources` (the account's own name), `capabilities.registry.sections`
 * (the verbs the tool brings, and which ask first), `preferences.codeHostConnections`
 * (GitHub's installations and repositories). A read that fails is an error row
 * with a retry, never an empty list.
 *
 * Motion is the named tokens (`globals.css`, `.cs-*`); reduced motion shows
 * the final frame.
 */

import { Button, Switch } from "@heroui/react";
import { resolveObjectNoun } from "@synap-core/types/vocabulary";
import { Check, Clock, Lock, X, Zap } from "lucide-react";
import { useRouter } from "next/navigation";
import {
  useCallback,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { trpc } from "../../../../../lib/trpc";
import { redirectToLoginIfUnauthorized } from "../../../../../lib/auth-redirect";
import {
  useConsoleLocale,
  useT,
} from "../../../../../lib/i18n/locale-provider";
import { ResourceRowError } from "../../../components/resource-row";
import { useProviderConnect } from "../../../../_lib/connect/provider-connect";
import { isCodeHostProvider } from "../../../../_lib/connect/provider-connect-model";
import { ADD_SOURCE_CATALOGS } from "./add-source-copy";
import { KEY_USE_CATALOGS, type KeyUseLine } from "./key-use";
import { capRows, flowHref } from "./add-source-model";
import {
  accountLineOf,
  ARRIVING_SLOW_MS,
  githubFacts,
  successViewOf,
  verbsOf,
  type SuccessView,
} from "./connect-success-model";
import {
  applyOffersOf,
  canChooseWrites,
  isOn,
  OFFER_CAP,
  offersViewOf,
  pendingCount,
  resultsByKey,
  trpcErrorOf,
  type OfferRow,
  type OffersView,
  type RowResult,
} from "./setup-offers-model";

/** Verbs drawn before "Show all N". */
export const VERB_CAP = 4;

type MarkState = "arriving" | "success" | "needsYes" | "failed";

/** The ring and its glyph. Colour is the host's status tokens, via currentColor. */
function SuccessMark({ state }: { state: MarkState }) {
  const tone =
    state === "success"
      ? "text-status-healthy"
      : state === "needsYes"
        ? "text-status-stale"
        : state === "failed"
          ? "text-status-down"
          : "text-foreground/45";
  return (
    <span
      className={`cs-mark shrink-0 ${tone}`}
      data-success-mark={state}
      aria-hidden
    >
      <svg viewBox="0 0 48 48" width="56" height="56" fill="none">
        {state === "success" && (
          <circle className="cs-halo" cx="24" cy="24" r="22" />
        )}
        <circle
          className="cs-ring"
          cx="24"
          cy="24"
          r="21"
          pathLength="1"
          stroke="currentColor"
          strokeWidth="2.5"
          strokeLinecap="round"
        />
        {state === "success" && (
          <path
            className="cs-glyph"
            d="M15 25l6.5 6.5L33 17.5"
            pathLength="1"
            stroke="currentColor"
            strokeWidth="3"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        )}
        {state === "needsYes" && (
          <path
            className="cs-glyph"
            d="M24 14v13M24 33.5v.5"
            pathLength="1"
            stroke="currentColor"
            strokeWidth="3"
            strokeLinecap="round"
          />
        )}
        {state === "failed" && (
          <path
            className="cs-glyph"
            d="M17.5 17.5l13 13M30.5 17.5l-13 13"
            pathLength="1"
            stroke="currentColor"
            strokeWidth="3"
            strokeLinecap="round"
          />
        )}
      </svg>
    </span>
  );
}

/**
 * The mark of a verb that files a review first: readable, host tokens only.
 * With `onPress` it is the quiet way to change that for ONE offer (the mark
 * itself is the control, no second control per row at rest).
 */
function AsksFirst({
  onPress,
  label,
}: {
  onPress?: () => void;
  label?: string;
}) {
  const t = useT(ADD_SOURCE_CATALOGS);
  const cls =
    "inline-flex items-center gap-1 rounded-md bg-foreground/[0.08] px-1.5 py-0.5 type-meta font-medium text-foreground";
  const inner = (
    <>
      <Lock className="h-3 w-3" aria-hidden />
      {t("success.asksFirst")}
    </>
  );
  if (!onPress)
    return (
      <span data-asks-first="" className={cls}>
        {inner}
      </span>
    );
  return (
    <button
      type="button"
      data-asks-first=""
      aria-label={label}
      className={`${cls} cursor-pointer`}
      onClick={onPress}
    >
      {inner}
    </button>
  );
}

/** "Runs by itself": plain for a read-only offer, a button where it can go back to asking. */
function RunsByItself({
  onPress,
  label,
}: {
  onPress?: () => void;
  label?: string;
}) {
  const t = useT(ADD_SOURCE_CATALOGS);
  const cls =
    "inline-flex items-center gap-1 rounded-md bg-foreground/[0.08] px-1.5 py-0.5 type-meta font-medium text-foreground";
  const inner = (
    <>
      <Zap className="h-3 w-3" aria-hidden />
      {t("success.offers.runsByItself")}
    </>
  );
  if (!onPress)
    return (
      <span data-runs-by-itself="" className={cls}>
        {inner}
      </span>
    );
  return (
    <button
      type="button"
      data-runs-by-itself=""
      aria-label={label}
      className={`${cls} cursor-pointer`}
      onClick={onPress}
    >
      {inner}
    </button>
  );
}

function isNotFound(error: unknown): boolean {
  return (
    (error as { data?: { code?: string } } | null | undefined)?.data?.code ===
    "NOT_FOUND"
  );
}

/**
 * What the connected tool could switch on (`connectors.setupOffers`) and the
 * one request that does it (`connectors.applySetupOffers`). Every offer starts
 * ON; the step's primary button becomes "Turn on N" while any is on and
 * unanswered. The hook is the step's, because the primary button is.
 */
type OffersTarget = { provider: string } | { capabilityId: string };

function useSetupOffers(target: OffersTarget, enabled: boolean) {
  const read = trpc.connectors.setupOffers.useQuery(target, {
    enabled,
    retry: false,
    staleTime: 0,
  });
  const apply = trpc.connectors.applySetupOffers.useMutation();
  const [off, setOff] = useState<ReadonlySet<string>>(new Set());
  const [auto, setAuto] = useState<ReadonlySet<string>>(new Set());
  const [results, setResults] = useState<Record<string, RowResult>>({});
  const [failedRequest, setFailedRequest] = useState<OfferRow[] | null>(null);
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
      setFailedRequest(null);
      setAll(true);
      try {
        const out = await apply.mutateAsync({
          ...target,
          offers: applyOffersOf(rows, auto),
        });
        setResults((prev) => ({
          ...prev,
          ...resultsByKey(
            rows.map((r) => r.key),
            out.results
          ),
        }));
      } catch (error) {
        redirectToLoginIfUnauthorized(trpcErrorOf(error));
        setFailedRequest(rows);
      }
    },
    [apply, auto, target]
  );

  const rows = view?.rows ?? [];
  const pending = pendingCount(rows, off, results);
  return {
    read,
    view,
    readFailed,
    rows,
    off,
    auto,
    results,
    failedRequest,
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
    turnOn: () =>
      void run(rows.filter((r) => isOn(off, r.key) && !(r.key in results))),
    retryRow: (row: OfferRow) => void run([row]),
    retryRequest: () => failedRequest && void run(failedRequest),
  };
}
type SetupOffers = ReturnType<typeof useSetupOffers>;

function OfferResult({
  result,
  onRetry,
  busy,
}: {
  result: RowResult;
  onRetry: () => void;
  busy: boolean;
}) {
  const t = useT(ADD_SOURCE_CATALOGS);
  if (result.status === "applied" || result.status === "proposed") {
    const applied = result.status === "applied";
    return (
      <span className="flex flex-col gap-0.5">
        <span
          data-offer-result={result.status}
          className={`inline-flex items-center gap-1 type-caption ${
            applied ? "text-status-healthy" : "text-status-stale"
          }`}
        >
          {applied ? (
            <Check className="h-3.5 w-3.5" aria-hidden />
          ) : (
            <Clock className="h-3.5 w-3.5" aria-hidden />
          )}
          {t(applied ? "success.offers.applied" : "success.offers.proposed")}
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
  const noun = resolveObjectNoun(row.kind, locale);
  const caption = row.description ? `${noun} · ${row.description}` : noun;
  const runsAuto = canChooseWrites(row) && offers.auto.has(row.key);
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
          <div>
            {row.readOnly ? (
              <RunsByItself />
            ) : runsAuto ? (
              <RunsByItself
                label={t("success.offers.makeAsk", { name: row.name })}
                onPress={() => offers.toggleAuto(row.key)}
              />
            ) : canChooseWrites(row) ? (
              <AsksFirst
                label={t("success.offers.makeAuto", { name: row.name })}
                onPress={() => offers.toggleAuto(row.key)}
              />
            ) : (
              <AsksFirst />
            )}
          </div>
        </>
      )}
    </li>
  );
}

/**
 * What else the tool could switch on: up to three rows, each a switch that
 * starts ON. A level that failed to read is said, with a retry, and never
 * hides the other level; with nothing to offer the section is omitted.
 */
function SetupOffersSection({ offers }: { offers: SetupOffers }) {
  const t = useT(ADD_SOURCE_CATALOGS);
  if (offers.read.isLoading) return null;
  const failures = offers.readFailed
    ? [t("success.offers.readFailed")]
    : [
        ...(offers.view?.inPodFailed ? [t("success.offers.inPodFailed")] : []),
        ...(offers.view?.catalogFailed
          ? [t("success.offers.catalogFailed")]
          : []),
      ];
  if (offers.rows.length === 0 && failures.length === 0) return null;
  const { shown, hidden } = capRows(offers.rows, offers.all, OFFER_CAP);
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
      {offers.rows.length > 0 && (
        <ul className="flex flex-col gap-3">
          {shown.map((row) => (
            <OfferItem key={row.key} row={row} offers={offers} />
          ))}
        </ul>
      )}
      {offers.failedRequest && (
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

function SwitchedOn({ service }: { service: string }) {
  const t = useT(ADD_SOURCE_CATALOGS);
  const [all, setAll] = useState(false);
  const read = trpc.capabilities.registry.sections.useQuery(undefined, {
    retry: false,
    staleTime: 60_000,
  });
  useEffect(() => {
    if (read.error) redirectToLoginIfUnauthorized(read.error);
  }, [read.error]);
  if (read.isError) {
    return (
      <ResourceRowError
        message={t("success.verbsFailed")}
        retrying={read.isFetching}
        onRetry={() => void read.refetch()}
      />
    );
  }
  if (read.isLoading || !read.data) return null;
  const verbs = verbsOf(read.data.integrations, service);
  // Nothing the tool declares: the section is omitted (a fact, not a failure).
  if (verbs.length === 0) return null;
  const { shown, hidden } = capRows(verbs, all, VERB_CAP);
  return (
    <section
      data-switched-on={verbs.length}
      aria-labelledby="cs-can"
      className="cs-rise flex flex-col gap-2"
    >
      <h2 id="cs-can" className="type-caption font-medium text-foreground">
        {t("success.can")}
      </h2>
      <ul className="flex flex-col gap-1.5">
        {shown.map((v) => (
          <li
            key={v.id}
            className="flex flex-wrap items-center gap-2 type-body text-foreground"
          >
            <Check
              className="h-3.5 w-3.5 shrink-0 text-status-healthy"
              aria-hidden
            />
            <span>{v.label}</span>
            {v.asksFirst && <AsksFirst />}
          </li>
        ))}
      </ul>
      {(hidden > 0 || all) && verbs.length > VERB_CAP && (
        <div>
          <Button
            size="sm"
            variant="light"
            radius="md"
            onPress={() => setAll((a) => !a)}
          >
            {all ? t("grid.showFewer") : t("grid.showAll", { n: verbs.length })}
          </Button>
        </div>
      )}
    </section>
  );
}

/** GitHub's own facts: the account it was verified as, and what it covers. */
function GithubLine() {
  const t = useT(ADD_SOURCE_CATALOGS);
  const read = trpc.preferences.codeHostConnections.useQuery(undefined, {
    retry: false,
    staleTime: 0,
  });
  useEffect(() => {
    if (read.error) redirectToLoginIfUnauthorized(read.error);
  }, [read.error]);
  if (read.isError) {
    return (
      <ResourceRowError
        compact
        message={t("success.githubFailed")}
        retrying={read.isFetching}
        onRetry={() => void read.refetch()}
      />
    );
  }
  if (!read.data) return null;
  const facts = githubFacts(read.data.connections);
  const repos =
    facts.repositories.kind === "counted"
      ? facts.repositories.plus
        ? t("success.github.repos.plus", { n: facts.repositories.count })
        : facts.repositories.count === 1
          ? t("success.github.repos.one")
          : t("success.github.repos.many", { n: facts.repositories.count })
      : facts.repositories.kind === "unreadable"
        ? t("success.github.repos.unreadable")
        : null;
  const parts = [facts.logins.join(", ") || null, repos].filter(
    (p): p is string => Boolean(p)
  );
  if (parts.length === 0) return null;
  return (
    <p className="type-caption text-foreground/75" data-github-facts="">
      {parts.join(" · ")}
    </p>
  );
}

/** The account's own name, from the Sources list. */
function AccountLine({ service }: { service: string }) {
  const t = useT(ADD_SOURCE_CATALOGS);
  const read = trpc.connectors.sources.useQuery(
    { whose: "mine" },
    { retry: false, staleTime: 0 }
  );
  useEffect(() => {
    if (read.error) redirectToLoginIfUnauthorized(read.error);
  }, [read.error]);
  if (read.isError) {
    return (
      <ResourceRowError
        compact
        message={t("success.accountFailed")}
        retrying={read.isFetching}
        onRetry={() => void read.refetch()}
      />
    );
  }
  if (!read.data) return null;
  const line = accountLineOf(read.data.services, service);
  if (!line) return null;
  return (
    <p className="type-caption text-foreground/75" data-account-line="">
      {line.kind === "one" ? line.label : t("success.accounts", { n: line.n })}
    </p>
  );
}

/**
 * A package that connects with a key: the proof is that the key was saved
 * (`capabilities.credentials.add` answered). No test call runs on save, so
 * none is claimed.
 */
export interface KeyProof {
  /** The package's name: the account line (never the key). */
  name: string;
  /** The package's capability id: what its setup offers are read by. */
  capabilityId: string;
  /** What saving did to the tools that use the service, when it did. */
  keyUse: KeyUseLine | null;
}

type SuccessProps = {
  service: string;
  name: string;
  add?: boolean;
  /** The source's own page: where Done and Skip land. */
  href: string;
  /** The step's header, drawn with the title this state gives it. */
  head: (title: string) => ReactNode;
  /** What comes in (the service's declared intakes), when it declares any. */
  comesIn?: ReactNode;
};

/** The one success step. An OAuth service proves itself by its provider row; a key package by its saved key (`proof`). */
export function ConnectSuccess(props: SuccessProps & { proof?: KeyProof }) {
  const { proof, ...rest } = props;
  return proof ? (
    <SuccessFrame
      {...rest}
      view={{ state: "success" }}
      connect={null}
      proof={proof}
    />
  ) : (
    <ProviderSuccess {...rest} />
  );
}

function ProviderSuccess(props: SuccessProps) {
  const connect = useProviderConnect(props.service);
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    const id = setTimeout(() => setSlow(true), ARRIVING_SLOW_MS);
    return () => clearTimeout(id);
  }, []);
  const view: SuccessView = successViewOf(connect?.view ?? null, slow);
  return <SuccessFrame {...props} view={view} connect={connect} />;
}

function KeyUseNote({ line, service }: { line: KeyUseLine; service: string }) {
  const tk = useT(KEY_USE_CATALOGS);
  return (
    <p
      role="status"
      data-key-use={line}
      className="type-caption text-foreground/80"
    >
      {tk(`keyUse.${line}`, { service })}
    </p>
  );
}

function SuccessFrame({
  service,
  name,
  add,
  href,
  head,
  comesIn,
  view,
  connect,
  proof,
}: SuccessProps & {
  view: SuccessView;
  connect: ReturnType<typeof useProviderConnect> | null;
  proof?: KeyProof;
}) {
  const t = useT(ADD_SOURCE_CATALOGS);
  const router = useRouter();
  const offers = useSetupOffers(
    proof ? { capabilityId: proof.capabilityId } : { provider: service },
    view.state === "success"
  );
  const codeHost = !proof && isCodeHostProvider(service);
  const title =
    view.state === "arriving"
      ? t("success.checking", { service: name })
      : view.state === "success"
        ? t(add ? "done.titleAnother" : "done.title", { service: name })
        : view.state === "needsYes"
          ? t("success.needsYes", { service: name })
          : t("success.failed", { service: name });
  return (
    <>
      <div className="flex items-start gap-4" data-success={view.state}>
        <SuccessMark state={view.state} />
        <div className="flex min-w-0 flex-col gap-1">
          {head(title)}
          {view.state === "success" && (
            <>
              {proof ? (
                <p
                  className="type-caption text-foreground/75"
                  data-account-line=""
                >
                  {proof.name}
                </p>
              ) : (
                <AccountLine service={service} />
              )}
              {codeHost && <GithubLine />}
            </>
          )}
        </div>
      </div>
      {/* Announced once, when the proof arrives (a screen reader hears it). */}
      <p role="status" aria-live="polite" className="sr-only">
        {view.state === "success"
          ? t("success.announce", { service: name })
          : ""}
      </p>

      {view.state === "arriving" && (
        <>
          {view.slow && (
            <p
              className="type-caption text-foreground/75"
              data-arriving-slow=""
            >
              {t("success.slow")}
            </p>
          )}
          <div>
            <Button
              size="sm"
              variant="light"
              radius="md"
              onPress={() => router.push(href)}
            >
              {t("success.skip")}
            </Button>
          </div>
        </>
      )}

      {view.state === "success" && (
        <>
          {comesIn}
          {proof && (
            <>
              <p
                className="type-caption text-foreground/75"
                data-nothing-to-wait=""
              >
                {t("success.key.nothingToWait")}
              </p>
              {proof.keyUse && (
                <KeyUseNote line={proof.keyUse} service={name} />
              )}
            </>
          )}
          <SwitchedOn service={proof ? proof.name : service} />
          <SetupOffersSection offers={offers} />
          <div className="flex items-center gap-2">
            <Button
              color="primary"
              radius="md"
              className="min-h-11"
              isLoading={offers.applying}
              onPress={() =>
                offers.pending > 0 ? offers.turnOn() : router.push(href)
              }
            >
              {offers.pending > 0
                ? t("success.offers.turnOn", { n: offers.pending })
                : t("done.button")}
            </Button>
            <Button
              size="sm"
              variant="light"
              radius="md"
              onPress={() => router.push(flowHref({ step: "grid" }))}
            >
              {t("success.another")}
            </Button>
          </div>
        </>
      )}

      {view.state === "needsYes" && (
        <>
          <p className="type-body text-foreground">
            {t("success.needsYesWhy", { service: name })}
          </p>
          <div className="flex items-center gap-2">
            <Button
              color="primary"
              radius="md"
              className="min-h-11"
              onPress={() =>
                router.push(`/proposal/${encodeURIComponent(view.proposalId)}`)
              }
            >
              {t("success.review")}
            </Button>
            <Button
              size="sm"
              variant="light"
              radius="md"
              onPress={() => router.push(href)}
            >
              {t("success.skip")}
            </Button>
          </div>
        </>
      )}

      {view.state === "failed" && view.why === "readFailed" && connect && (
        <>
          <ResourceRowError
            message={t("success.failed.readFailed", { service: name })}
            onRetry={connect.retry}
          />
          <div>
            <Button
              size="sm"
              variant="light"
              radius="md"
              onPress={() => router.push(href)}
            >
              {t("success.skip")}
            </Button>
          </div>
        </>
      )}

      {view.state === "failed" && view.why === "notConnected" && (
        <>
          <p className="type-body text-foreground" role="alert">
            {t("success.failed.notConnected", { service: name })}
          </p>
          <div className="flex items-center gap-2">
            <Button
              color="primary"
              radius="md"
              className="min-h-11"
              onPress={() =>
                router.push(flowHref({ step: "service", service, add }))
              }
            >
              {t("success.tryAgain")}
            </Button>
            <Button
              size="sm"
              variant="light"
              radius="md"
              onPress={() => router.push(flowHref({ step: "grid" }))}
            >
              {t("back")}
            </Button>
          </div>
        </>
      )}
    </>
  );
}

/** The mark alone, for a step that has its own body (a feed's first read). */
export { SuccessMark };
