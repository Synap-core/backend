"use client";

/**
 * The success step of "Add a source" (pod document 3cf15254): ONE connected
 * source, so the reader sees what it now gives them and can go on. The same
 * step for every account a person connects.
 *
 * States, one at a time, each from what the pod PROVED (`successViewOf`):
 *   arriving   the account read is not back yet: a waiting ring, no check;
 *   success    the account reads connected: the ring closes, the check draws,
 *              the account's name, what it switched on, what else it could
 *              switch on (`setup-offers.tsx`), GitHub's repositories;
 *   needsYes   connected, its install waits on a yes: review it;
 *   failed     the read failed, or no such account: say so, with a way on.
 *
 * Three other proofs end on the same step, each earning its own mark: a saved
 * key (its package's declared check, `capabilities.credentials.check`: a
 * ring while it runs, the check once the service answers with the key, a
 * cross and "Try another key" when it does not, "saved" and nothing more
 * when the package declares no check), a followed feed (its first read:
 * check, ring or "!"), an incoming webhook (a ring until the first event).
 *
 * Reads that exist today: `connectors.providers` (through the connect hook),
 * `connectors.sources` (the account's own name, a webhook's arrival),
 * `capabilities.registry.sections` (the verbs the tool brings, and which ask
 * first), `preferences.codeHostConnections` (GitHub's installations and
 * repositories). A read that fails is an error row with a retry, never an
 * empty list.
 *
 * Motion is the named tokens (`globals.css`, `.cs-*`); reduced motion shows
 * the final frame.
 */

import { Button, Spinner } from "@heroui/react";
import { Check, Clock, X } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState, type ReactNode } from "react";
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
import { useProviderConnect } from "../../../../_lib/connect/provider-connect";
import { isCodeHostProvider } from "../../../../_lib/connect/provider-connect-model";
import { ADD_SOURCE_CATALOGS } from "./add-source-copy";
import { KEY_USE_CATALOGS, type KeyUseLine } from "./key-use";
import {
  capRows,
  feedFailureOf,
  flowHref,
  type FirstSyncView,
} from "./add-source-model";
import { readableError } from "../../../../../lib/format";
import {
  accountLineOf,
  ARRIVING_SLOW_MS,
  feedMarkOf,
  firstDeliveryOf,
  FIRST_DELIVERY_POLL_MS,
  FIRST_DELIVERY_STUCK_MS,
  githubFacts,
  keyCheckViewOf,
  landedConnectionOf,
  skipRuleLabelsOf,
  successViewOf,
  verbsOf,
  type KeyCheckView,
  type SuccessView,
} from "./connect-success-model";
import { outcomeCounts } from "./setup-offers-model";
import {
  ModeChip,
  OffersAnnouncement,
  SetupOffersSection,
  useSetupOffers,
} from "./setup-offers";

/** Verbs drawn before "Show all N". */
export const VERB_CAP = 4;

/** `waiting`: a closed ring with no check, for what is ready but not yet proven. */
type MarkState = "arriving" | "waiting" | "success" | "needsYes" | "failed";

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
 * The verbs the tool brings. A key package is matched by its capability id,
 * an account by its provider. The read is the step's (not the section's) so
 * the primary button can wait for it.
 */
function useVerbs(
  service: string,
  containerId: string | undefined,
  enabled: boolean
) {
  const read = trpc.capabilities.registry.sections.useQuery(undefined, {
    enabled,
    retry: false,
    staleTime: 60_000,
  });
  useEffect(() => {
    if (read.error) redirectToLoginIfUnauthorized(read.error);
  }, [read.error]);
  const verbs = read.data
    ? verbsOf(read.data.integrations, service, containerId)
    : null;
  return { read, verbs };
}

function SwitchedOn({ switched }: { switched: ReturnType<typeof useVerbs> }) {
  const t = useT(ADD_SOURCE_CATALOGS);
  const [all, setAll] = useState(false);
  const { read, verbs } = switched;
  if (read.isError) {
    return (
      <ResourceRowError
        message={t("success.verbsFailed")}
        retrying={read.isFetching}
        onRetry={() => void read.refetch()}
      />
    );
  }
  if (read.isLoading) {
    return (
      <div data-switched-on-loading="">
        <ResourceRowSkeleton count={2} />
      </div>
    );
  }
  // Nothing the tool declares: the section is omitted (a fact, not a failure).
  if (!verbs || verbs.length === 0) return null;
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
            {v.asksFirst && <ModeChip mode="ask" />}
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

/**
 * The account a sign-in just added or reconnected: the broker connection its
 * wait saw land (`?connection=`), and whether it replaced one.
 */
export interface LandedAccount {
  connectionId: string;
  reconnected: boolean;
}

/** The account's own name, from the Sources list (the one just added, when known). */
function AccountLine({
  service,
  landed,
}: {
  service: string;
  landed?: LandedAccount;
}) {
  const t = useT(ADD_SOURCE_CATALOGS);
  const read = trpc.connectors.sources.useQuery(
    {
      whose: "mine",
      ...(landed ? { landedConnectionId: landed.connectionId } : {}),
    },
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
 * What the source skips: the rules in force on the connection this sign-in
 * added, read where its source page reads them (`connectors.intakeRules`).
 * Extra, not proof: with no rule, no single connection or a failed read, it
 * draws nothing.
 */
function SkipsLine({
  service,
  landed,
}: {
  service: string;
  landed?: LandedAccount;
}) {
  const t = useT(ADD_SOURCE_CATALOGS);
  const locale = useConsoleLocale();
  const sources = trpc.connectors.sources.useQuery(
    {
      whose: "mine",
      ...(landed ? { landedConnectionId: landed.connectionId } : {}),
    },
    { retry: false, staleTime: 0 }
  );
  const connection = sources.data
    ? landedConnectionOf(sources.data.services, service)
    : null;
  const intake = trpc.connectors.intakeRules.useQuery(
    { connectionId: connection?.id ?? "" },
    { enabled: connection !== null, retry: false, staleTime: 30_000 }
  );
  if (!connection || intake.isError || !intake.data) return null;
  const labels = skipRuleLabelsOf(intake.data.kinds);
  if (labels.length === 0) return null;
  const rules = new Intl.ListFormat(locale, {
    style: "long",
    type: "conjunction",
  }).format(labels);
  return (
    <p className="type-caption text-foreground/75" data-skips="">
      {t("success.skips", { rules })}{" "}
      <Link
        href={connection.href}
        className="font-medium text-foreground underline-offset-2 hover:underline"
      >
        {t("success.skips.change")}
      </Link>
    </p>
  );
}

/**
 * A package that connects with a key: the key was saved
 * (`capabilities.credentials.add` answered), then tested with the package's
 * declared check (`capabilities.credentials.check`, decision 746c54ba).
 * "Connected" only when the service answered with this key; "saved" when the
 * package declares no check.
 */
export interface KeyProof {
  kind: "key";
  /** The package's name: the account line (never the key). */
  name: string;
  /** The package's capability id: what its setup offers are read by. */
  capabilityId: string;
  /** The saved key's credential id: what the check runs with. */
  credentialId: string;
  /** What saving did to the tools that use the service, when it did. */
  keyUse: KeyUseLine | null;
  /** Back to the key step, to give another key in place of this one. */
  onTryAnotherKey: () => void;
}

/**
 * A feed or JSON API that was followed: the proof is the pod's own subscription
 * (`firstSyncView`). A failed first read is a row, never the end of the success.
 */
export interface FeedProof {
  kind: "feed";
  /** The followed source (`source_configs` id): what the setup offers are read for. */
  sourceId: string;
  /** The address WITHOUT credentials (`addressWithoutKeyOf`); null shows no line. */
  address: string | null;
  /** The address could not be read back: a row with a retry. */
  addressFailed: boolean;
  onRetryAddress: () => void;
  sync: FirstSyncView;
  syncRetrying: boolean;
  onRetrySync: () => void;
}

/**
 * An incoming webhook whose secret was shown once: nothing is proven until
 * the first event, so the step waits, and says "First event arrived" when
 * the pod records one (`connectors.sources`, `intakes[].lastArrivalAt`).
 */
export interface HookProof {
  kind: "hook";
  sourceId: string;
}

type Proof = KeyProof | FeedProof | HookProof;

function useFirstDelivery(sourceId: string | null) {
  const read = trpc.connectors.sources.useQuery(
    { whose: "mine" },
    {
      enabled: sourceId !== null,
      retry: false,
      staleTime: 0,
      refetchInterval: (query) =>
        sourceId !== null &&
        firstDeliveryOf(
          {
            isError: query.state.status === "error",
            data: query.state.data,
          },
          sourceId
        ).state === "waiting"
          ? FIRST_DELIVERY_POLL_MS
          : false,
    }
  );
  useEffect(() => {
    if (read.error) redirectToLoginIfUnauthorized(read.error);
  }, [read.error]);
  const view =
    sourceId === null
      ? null
      : firstDeliveryOf({ isError: read.isError, data: read.data }, sourceId);
  return { read, view };
}

/** One quiet row: what has happened to the source since it was made. */
function ArrivalRow({
  state,
  children,
  door,
  busy,
}: {
  state: "waiting" | "arrived" | "failed";
  children: ReactNode;
  door?: ReactNode;
  /** Something is running now: a turning indicator, not the idle clock. */
  busy?: boolean;
}) {
  const failed = state === "failed";
  return (
    <div
      data-first-arrival={state}
      role={failed ? "alert" : "status"}
      className="cs-rise flex flex-wrap items-center gap-2 type-body text-foreground"
    >
      {state === "arrived" ? (
        <Check
          className="h-3.5 w-3.5 shrink-0 text-status-healthy"
          aria-hidden
        />
      ) : failed ? (
        <X className="h-3.5 w-3.5 shrink-0 text-status-down" aria-hidden />
      ) : busy ? (
        <Spinner size="sm" aria-hidden />
      ) : (
        <Clock
          className="h-3.5 w-3.5 shrink-0 text-foreground/55"
          aria-hidden
        />
      )}
      <span>{children}</span>
      {door}
    </div>
  );
}

function FeedArrival({ proof, href }: { proof: FeedProof; href: string }) {
  const t = useT(ADD_SOURCE_CATALOGS);
  const locale = useConsoleLocale();
  const router = useRouter();
  const sync = proof.sync;
  if (sync.state === "readFailed") {
    return (
      <ResourceRowError
        compact
        message={t("synced.readFailed")}
        retrying={proof.syncRetrying}
        onRetry={proof.onRetrySync}
      />
    );
  }
  if (sync.state === "failed") {
    const failure = feedFailureOf(sync.detail);
    const detail = failure
      ? t(`synced.why.${failure}`)
      : readableError(sync.detail ?? undefined);
    return (
      <ArrivalRow
        state="failed"
        door={
          <Button
            size="sm"
            variant="light"
            radius="md"
            onPress={() => router.push(href)}
          >
            {t("synced.open")}
          </Button>
        }
      >
        {t(sync.retrying ? "synced.failedForNow" : "synced.failed")}
        {detail ? ` ${detail}` : ""}
        {sync.retrying ? ` ${t("synced.retries")}` : ""}
      </ArrivalRow>
    );
  }
  if (sync.state === "synced") {
    return (
      <ArrivalRow state="arrived">
        {t("synced.ran", {
          time: sync.at.toLocaleTimeString(locale, {
            hour: "2-digit",
            minute: "2-digit",
          }),
        })}
      </ArrivalRow>
    );
  }
  const reading = sync.state === "loading" || sync.state === "running";
  return (
    <ArrivalRow state="waiting" busy={reading}>
      {t(reading ? "synced.checking" : `synced.${sync.state}`)}
    </ArrivalRow>
  );
}

function HookArrival({
  delivery,
  href,
}: {
  delivery: ReturnType<typeof useFirstDelivery>;
  href: string;
}) {
  const t = useT(ADD_SOURCE_CATALOGS);
  const router = useRouter();
  const view = delivery.view;
  const waiting = view?.state === "waiting";
  const [stuck, setStuck] = useState(false);
  useEffect(() => {
    if (!waiting) {
      setStuck(false);
      return;
    }
    const id = setTimeout(() => setStuck(true), FIRST_DELIVERY_STUCK_MS);
    return () => clearTimeout(id);
  }, [waiting]);
  if (!view) return null;
  if (view.state === "readFailed") {
    return (
      <ResourceRowError
        compact
        message={t("success.hook.readFailed")}
        retrying={delivery.read.isFetching}
        onRetry={() => void delivery.read.refetch()}
      />
    );
  }
  // One height for both states, so the button does not jump on arrival.
  return (
    <div className="flex min-h-14 flex-col gap-1">
      {view.state === "arrived" ? (
        <ArrivalRow state="arrived">{t("success.hook.arrived")}</ArrivalRow>
      ) : (
        <>
          <ArrivalRow
            state="waiting"
            door={
              <Button
                size="sm"
                variant="light"
                radius="md"
                onPress={() => router.push(href)}
              >
                {t("synced.open")}
              </Button>
            }
          >
            {t("success.hook.waiting")}
          </ArrivalRow>
          <p data-hook-hint="" className="type-caption text-foreground/75">
            {t(
              stuck ? "success.hook.waitingStuck" : "success.hook.waitingHint"
            )}
          </p>
        </>
      )}
    </div>
  );
}

type SuccessProps = {
  service: string;
  name: string;
  add?: boolean;
  /** The account this sign-in added or reconnected, when the wait saw it. */
  landed?: LandedAccount;
  /** The source's own page: where Done and Skip land. */
  href: string;
  /** The step's header, drawn with the title this state gives it. */
  head: (title: string) => ReactNode;
  /** What comes in (the service's declared intakes), when it declares any. */
  comesIn?: ReactNode;
};

/** The one success step. An OAuth service proves itself by its provider row; a key package by its checked key (`proof`). */
export function ConnectSuccess(props: SuccessProps & { proof?: Proof }) {
  const { proof, ...rest } = props;
  if (proof?.kind === "key") return <KeySuccess {...rest} proof={proof} />;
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

/**
 * A saved key, tested before the step says it works: connected or saved (no
 * check declared) end on the success frame; checking, failed and a check
 * that could not run are drawn here, with no success mark.
 */
function KeySuccess(props: SuccessProps & { proof: KeyProof }) {
  const { proof, ...rest } = props;
  const t = useT(ADD_SOURCE_CATALOGS);
  const router = useRouter();
  // Never kept: a key given again in place of this one is checked afresh.
  const read = trpc.capabilities.credentials.check.useQuery(
    { capabilityId: proof.capabilityId, credentialId: proof.credentialId },
    {
      retry: false,
      staleTime: Infinity,
      gcTime: 0,
      refetchOnWindowFocus: false,
    }
  );
  useEffect(() => {
    if (read.error) redirectToLoginIfUnauthorized(read.error);
  }, [read.error]);
  const check = keyCheckViewOf({
    isError: read.isError,
    isFetching: read.isFetching,
    data: read.data,
  });
  if (check.state === "connected" || check.state === "saved") {
    return (
      <SuccessFrame
        {...rest}
        view={{ state: "success" }}
        connect={null}
        proof={proof}
        keyConnected={check.state === "connected"}
      />
    );
  }
  const name = proof.name;
  // A service that did not answer is checked again; a key it turned down is replaced.
  const retryable =
    check.state === "failed" &&
    (check.code === "unreachable" ||
      check.code === "timeout" ||
      check.code === "service_error");
  // Why a check failed, in the reader's words: one message per reason.
  const failedLine = (c: Extract<KeyCheckView, { state: "failed" }>) => {
    switch (c.code) {
      case "refused":
        return t("success.key.failed.refused", { name });
      case "rejected":
        return t("success.key.failed.rejected", { name });
      case "service_error":
        return t("success.key.failed.serviceError", { name });
      case "unreachable":
        return t("success.key.failed.unreachable", { name });
      case "timeout":
        return t("success.key.failed.timeout", { name });
    }
  };
  const title =
    check.state === "checking"
      ? t("success.key.checking")
      : check.state === "failed"
        ? t(
            check.code === "refused" || check.code === "rejected"
              ? "success.key.notConnected"
              : "success.key.notChecked",
            { name }
          )
        : t("success.key.saved", { name });
  return (
    <>
      <div className="flex items-start gap-4" data-key-check={check.state}>
        <SuccessMark
          state={
            check.state === "checking"
              ? "arriving"
              : check.state === "failed"
                ? "failed"
                : "waiting"
          }
        />
        <div className="flex min-w-0 flex-col gap-1">
          {rest.head(title)}
          <p className="type-caption text-foreground/75" data-account-line="">
            {name}
          </p>
        </div>
      </div>
      <p role="status" aria-live="polite" className="sr-only">
        {check.state === "checking" ? t("success.key.checking") : ""}
      </p>
      {check.state === "checking" && (
        <div>
          <Button
            color="primary"
            data-primary=""
            radius="md"
            className="min-h-11"
            isDisabled
          >
            {t("done.button")}
          </Button>
        </div>
      )}
      {check.state === "failed" && (
        <>
          <p
            role="alert"
            data-key-failed={check.code}
            className="type-body text-foreground"
          >
            {failedLine(check)}
          </p>
          {check.httpStatus !== undefined && check.httpStatus !== null && (
            <details
              data-key-details=""
              className="type-caption text-foreground/75"
            >
              <summary className="cursor-pointer">
                {t("success.key.details")}
              </summary>
              <p>{t("success.key.status", { status: check.httpStatus })}</p>
            </details>
          )}
          {/* A key the service refused needs another; a service that did not answer needs another look. */}
          <div className="flex flex-wrap items-center gap-2">
            <Button
              color={retryable ? "primary" : undefined}
              data-primary={retryable ? "" : undefined}
              size={retryable ? "md" : "sm"}
              variant={retryable ? "solid" : "light"}
              radius="md"
              className={retryable ? "min-h-11" : undefined}
              onPress={() => void read.refetch()}
              isLoading={retryable && read.isFetching}
            >
              {t("success.key.checkAgain")}
            </Button>
            <Button
              color={retryable ? undefined : "primary"}
              data-primary={retryable ? undefined : ""}
              size={retryable ? "sm" : "md"}
              variant={retryable ? "light" : "solid"}
              radius="md"
              className={retryable ? undefined : "min-h-11"}
              onPress={proof.onTryAnotherKey}
            >
              {t("success.key.tryAnother")}
            </Button>
          </div>
        </>
      )}
      {check.state === "unchecked" && (
        <>
          <ResourceRowError
            compact
            message={t("success.key.unchecked")}
            retrying={read.isFetching}
            onRetry={() => void read.refetch()}
          />
          <div>
            <Button
              color="primary"
              data-primary=""
              radius="md"
              className="min-h-11"
              onPress={() => router.push(rest.href)}
            >
              {t("success.key.goTo", { name })}
            </Button>
          </div>
        </>
      )}
    </>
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
  landed,
  href,
  head,
  comesIn,
  view,
  connect,
  proof,
  keyConnected = false,
}: SuccessProps & {
  view: SuccessView;
  connect: ReturnType<typeof useProviderConnect> | null;
  proof?: Proof;
  /** A key whose check the service answered: connected, not only saved. */
  keyConnected?: boolean;
}) {
  const t = useT(ADD_SOURCE_CATALOGS);
  const router = useRouter();
  const key = proof?.kind === "key" ? proof : null;
  const feed = proof?.kind === "feed" ? proof : null;
  const hook = proof?.kind === "hook" ? proof : null;
  const delivery = useFirstDelivery(hook ? hook.sourceId : null);
  // Verbs are an account's or a package's: a feed and a webhook have none. Their
  // offers are what ARRIVES from them triggers (the same read, by source id).
  const hasVerbs = !feed && !hook;
  const live = view.state === "success";
  // A feed that could not be read has no arrivals to react to yet.
  const firstReadFailed = feed?.sync.state === "failed";
  const offers = useSetupOffers(
    service,
    key ? key.capabilityId : null,
    live && !firstReadFailed,
    feed
      ? { kind: "feed", id: feed.sourceId }
      : hook
        ? { kind: "hook", id: hook.sourceId }
        : null
  );
  const switched = useVerbs(
    key ? key.name : service,
    key?.capabilityId,
    live && hasVerbs
  );
  // The primary waits for both reads: it must not say Done, then Turn on N.
  const settling = live && (offers.read.isLoading || switched.read.isLoading);
  const codeHost = !proof && isCodeHostProvider(service);
  const feedMark = feed ? feedMarkOf(feed.sync) : null;
  const markState: MarkState = hook
    ? delivery.view?.state === "arrived"
      ? "success"
      : "waiting"
    : feedMark
      ? feedMark === "attention"
        ? "needsYes"
        : feedMark
      : view.state;
  const title = hook
    ? t("success.hook.ready", { name })
    : feed
      ? t("synced.title", { name })
      : view.state === "arriving"
        ? t("success.checking", { service: name })
        : view.state === "success"
          ? key
            ? keyConnected
              ? t("success.key.connected", { name })
              : t("success.key.saved", { name })
            : t(
                landed?.reconnected
                  ? "done.titleReconnected"
                  : add
                    ? "done.titleAnother"
                    : "done.title",
                { service: name }
              )
          : view.state === "needsYes"
            ? t("success.needsYes", { service: name })
            : view.why === "readFailed"
              ? t("success.failed.readFailedTitle", { service: name })
              : t("success.failed", { service: name });
  // What the step announces once the proof is in: only what is proven.
  const announcement =
    view.state !== "success"
      ? ""
      : hook
        ? delivery.view?.state === "arrived"
          ? t("success.hook.arrived")
          : delivery.view?.state === "waiting"
            ? t("success.hook.waiting")
            : ""
        : feed
          ? t("synced.title", { name })
          : key
            ? keyConnected
              ? t("success.key.connected", { name })
              : t("success.key.saved", { name })
            : t("success.announce", { service: name });
  const failedRows = outcomeCounts(offers.results).failed;
  return (
    <>
      <div className="flex items-start gap-4" data-success={view.state}>
        <SuccessMark state={markState} />
        <div className="flex min-w-0 flex-col gap-1">
          {head(title)}
          {view.state === "success" && (
            <>
              {key ? (
                <p
                  className="type-caption text-foreground/75"
                  data-account-line=""
                >
                  {key.name}
                </p>
              ) : feed ? (
                feed.addressFailed ? (
                  <ResourceRowError
                    compact
                    message={t("success.feed.addressFailed")}
                    onRetry={feed.onRetryAddress}
                  />
                ) : feed.address ? (
                  <p
                    className="break-all type-caption text-foreground/75"
                    data-account-line=""
                  >
                    {feed.address}
                  </p>
                ) : null
              ) : hook ? null : (
                <AccountLine service={service} landed={landed} />
              )}
              {codeHost && <GithubLine />}
            </>
          )}
        </div>
      </div>
      <p role="status" aria-live="polite" className="sr-only">
        {announcement}
      </p>
      <OffersAnnouncement results={offers.results} />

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
          {comesIn && !proof && <SkipsLine service={service} landed={landed} />}
          {key && (
            <>
              <p
                className="type-caption text-foreground/75"
                data-nothing-to-wait=""
              >
                {t("success.key.nothingToWait")}
              </p>
              {key.keyUse && <KeyUseNote line={key.keyUse} service={name} />}
            </>
          )}
          {feed && <FeedArrival proof={feed} href={href} />}
          {hook && <HookArrival delivery={delivery} href={href} />}
          {hasVerbs && <SwitchedOn switched={switched} />}
          {firstReadFailed ? (
            <p
              className="type-caption text-foreground/75"
              data-offers-after-read=""
            >
              {t("success.offers.afterRead")}
            </p>
          ) : (
            <SetupOffersSection offers={offers} />
          )}
          <div className="flex flex-wrap items-center gap-2">
            <Button
              color="primary"
              data-primary=""
              radius="md"
              className="min-h-11"
              isLoading={offers.applying}
              isDisabled={settling}
              onPress={() =>
                offers.pending > 0 ? offers.turnOn() : router.push(href)
              }
            >
              {settling
                ? t("success.offers.checking")
                : offers.pending > 0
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
            {failedRows > 0 && (
              <p
                data-offers-failed=""
                className="type-caption text-status-down"
              >
                {t(
                  failedRows === 1
                    ? "success.offers.someFailed.one"
                    : "success.offers.someFailed.many",
                  { n: failedRows }
                )}
              </p>
            )}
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
          <p className="type-body text-foreground" role="alert">
            {t("success.failed.readFailed", { service: name })}
          </p>
          <div className="flex items-center gap-2">
            <Button
              color="primary"
              data-primary=""
              radius="md"
              className="min-h-11"
              onPress={connect.retry}
            >
              {t("success.tryAgain")}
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
