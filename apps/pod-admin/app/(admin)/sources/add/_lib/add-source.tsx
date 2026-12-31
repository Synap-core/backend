"use client";

/**
 * "Add a source": ONE grid with two halves, then the step of the way chosen
 * (Sources redesign, pod document 71c39d04). The step lives in the address
 * (`?intent=&step=&service=`), so Back works and a reload lands where the
 * person was; every decision is `add-source-model.ts`, this file only draws.
 *
 *   grid  From a tool: `connectors.intakeOffers` (every intake type, one
 *         read) as tiles with their logos, searchable, with ONE "What comes
 *         in" filter chip (`?intent=`). A connected tool opens its page, an
 *         installed one goes on to connect it, an installable one opens the
 *         Marketplace modal on its package and goes on once the pod installed
 *         it. From an address: a feed, a JSON address, an address that
 *         receives (a pod admin's; a member sees them refused, with why).
 *   then  Connect it: the one connect widget (`ProviderConnectSection`); for
 *         a package that connects with a key, its own steps for getting one
 *         and ONE masked field (`capabilities.credentials.add`: the key goes
 *         to the vault, tied to the package, then tested with the
 *         package's declared check, `capabilities.credentials.check`; a key
 *         that fails it is given again in place, `credentials.update`); for
 *         a feed or a JSON API, its
 *         address (and the API's key, if any) and a space
 *         (`sourceConfigs.createAndFollow`, the key sent inline so the pod
 *         keeps it in the vault), tested (`sourceConfigs.testConnection`)
 *         before it is done, removed again (`sourceConfigs.delete`) when the
 *         test fails; for a webhook, a name and a space, then the minted
 *         address shown once.
 *   done  What comes in, and Done (the connection's page). A key, a feed or
 *         an API lands on the new source's page.
 *
 * The sign-in opens in another tab and this page waits (the widget's own
 * return path: `onChange` runs when the account reads connected), so the
 * flow moves on by itself. Reads: `connectors.intakeOffers`,
 * `connectors.providers`, `capabilities.catalog` (a package's key words),
 * `workspaces.list`, `capabilities.credentials.check`; writes:
 * `capabilities.credentials.add` / `update`,
 * `sourceConfigs.create` / `testConnection` / `delete` and
 * `integrations.adminCreateInboundSource` (the last three pod admin only).
 */

import { Button, Input, Select, SelectItem } from "@heroui/react";
import { getQueryKey } from "@trpc/react-query";
import {
  KeyRound,
  Lock,
  Plus,
  Rss,
  Sparkles,
  Webhook,
  type LucideIcon,
} from "lucide-react";
import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  INTAKE_TYPES,
  recordKindOfIntakeKey,
} from "@synap-core/types/capability-intents";
import { aiAvailabilityCopy } from "@synap-core/types/ai-availability";
import {
  resolveServiceFamily,
  resolveServiceName,
} from "@synap-core/types/service-marks";
import {
  resolveObjectNounPlural,
  sentenceCasePlural,
} from "@synap-core/types/vocabulary";
import { trpc } from "../../../../../lib/trpc";
import { openPath } from "../../../../open/open-shell";
import { noteTitle } from "../../../../_lib/command-bar/routes-model";
import { isCodeHostProvider } from "../../../../_lib/connect/provider-connect-model";
import {
  useConsoleLocale,
  useT,
} from "../../../../../lib/i18n/locale-provider";
import { redirectToLoginIfUnauthorized } from "../../../../../lib/auth-redirect";
import { readableError } from "../../../../../lib/format";
import { navHref } from "../../../../../lib/console-nav";
import { PageShell } from "../../../components/page-header";
import { FilterChip, FilterRow } from "../../../components/filter-chip";

import {
  ListSearch,
  useDebouncedQuery,
} from "../../../components/list-search-box";
import {
  ResourceRowError,
  ResourceRowSkeleton,
} from "../../../components/resource-row";
import type { StatusKind } from "../../../components/status-pill";
import { useConsoleRole } from "../../../components/side-nav-role";
import { useMarketplaceModal } from "../../../marketplace/_lib/marketplace-modal";
import { ServiceMark } from "../../../../_lib/object/service-mark";
import { CopyButton } from "../../../../_lib/copy-button";
import { NewSecretInput } from "../../../../_lib/secret/new-secret-field";
import { ObtainSteps } from "../../../../_lib/secret/obtain-steps";
import { CATALOG_INPUT } from "../../../tools/_lib/tools-model";
import {
  ProviderConnectSection,
  useProviderConnect,
} from "../../../../_lib/connect/provider-connect";
import {
  ProposalReviewBody,
  reviewStatus,
  useProposalReview,
} from "../../../../proposal/[id]/ProposalReviewCard";
import { requestReadFailure } from "../../../../proposal/[id]/request-read-failure";
import { RequestUnreadable } from "../../../../proposal/[id]/RequestUnreadable";
import { DECISION_BAR_PIN } from "../../../../_lib/request/decision-footer";
import { serviceHref } from "../../_lib/source-list-model";
import { ADD_SOURCE_CATALOGS } from "./add-source-copy";
import { ConnectSuccess, type LandedAccount } from "./connect-success";
import { addressWithoutKeyOf } from "./connect-success-model";
import {
  clearCodeHostPressed,
  codeHostPressed,
  codeHostRefusalKey,
  connectAdvance,
  readCodeHostResult,
} from "./connect-success-model";
import { keyUseLine, type KeyUseLine } from "./key-use";
import {
  afterConnectHref,
  connectStepView,
  connectTargetOf,
  installProposalOf,
  readConnectParams,
  withReturn,
  type InstallRead,
  backHref,
  capRows,
  createRefusalOf,
  doneHref,
  flowHref,
  gridTools,
  INTAKE_FILTERS,
  keyParamOf,
  offerDoor,
  offerOpenDoor,
  offerSetupNote,
  offersView,
  onlySpace,
  followAnswer,
  followServiceOf,
  readFlow,
  ROW_CAP,
  scratchAnswers,
  scratchCall,
  scratchProblems,
  serviceEntries,
  sourcesOfIntake,
  stepPosition,
  firstSyncPollMs,
  firstSyncView,
  followOutcomeOf,
  vaultKeyCall,
  vaultView,
  webhookFormReady,
  type CreateRefusal,
  type FollowService,
  type InstallParamInput,
  type FlowState,
  type FlowStep,
  type OfferDoor,
  type OfferInput,
  type ScratchWay,
  type ServiceEntry,
  type ServiceRowInput,
  type VaultOffer,
} from "./add-source-model";

interface Minted {
  id: string;
  name: string;
  url: string;
  secret: string;
  /** Set when it was made to follow a service's events. */
  service?: FollowService;
}

export function AddSource() {
  const params = useSearchParams();
  const flow = readFlow(params, {
    isPodAdmin: useConsoleRole() === "admin",
  });
  // The secret is held here, never in the address.
  const [minted, setMinted] = useState<Minted | null>(null);
  const router = useRouter();
  const step = minted ? "minted" : flow.step;
  const back = () => router.push(backHref(flow));
  return (
    <PageShell width="personal">
      <div
        data-add-source={step}
        className={`mx-auto flex flex-col gap-5 ${
          step === "grid" ? "max-w-3xl" : "max-w-xl"
        }`}
      >
        {step === "grid" && <GridStep flow={flow} />}
        {step === "service" && flow.service && (
          <ServiceStep flow={flow} service={flow.service} />
        )}
        {step === "vault" && flow.service && (
          <VaultStep flow={flow} offerKey={flow.service} />
        )}
        {(step === "feed" || step === "api") && (
          <ScratchFormStep key={step} flow={flow} way={step} />
        )}
        {step === "webhook" && (
          <WebhookStep onMinted={setMinted} onBack={back} />
        )}
        {step === "follow" && followServiceOf(flow.service) && (
          <WebhookStep
            service={followServiceOf(flow.service)!}
            onMinted={setMinted}
            onBack={back}
          />
        )}
        {step === "minted" && minted && <MintedStep minted={minted} />}
        {step === "synced" && flow.service && (
          <SyncedStep sourceId={flow.service} />
        )}
        {step === "done" && flow.service && (
          <DoneStep
            service={flow.service}
            add={flow.add}
            landed={
              flow.connection
                ? {
                    connectionId: flow.connection,
                    reconnected: flow.reconnected === true,
                  }
                : undefined
            }
          />
        )}
      </div>
    </PageShell>
  );
}

function StepHead({
  step,
  title,
}: {
  step: FlowStep | "minted";
  title: string;
}) {
  const t = useT(ADD_SOURCE_CATALOGS);
  const { n, total } = stepPosition(step);
  return (
    <header className="flex flex-col gap-1">
      <p className="type-meta text-foreground/65">
        {t("title")} · {t("step", { n, total })}
      </p>
      <h1 className="font-heading type-title font-medium tracking-tight text-foreground">
        {title}
      </h1>
    </header>
  );
}

/** The quiet escape under a step: Back to the question before. */
function BackButton({ flow, cancel }: { flow: FlowState; cancel?: boolean }) {
  const t = useT(ADD_SOURCE_CATALOGS);
  const router = useRouter();
  return (
    <div>
      <Button
        size="sm"
        variant="light"
        radius="md"
        onPress={() => router.push(backHref(flow))}
      >
        {cancel ? t("cancel") : t("back")}
      </Button>
    </div>
  );
}

/**
 * What comes in, in the words the rest of the product uses for the same kind
 * (the vocabulary door: an unknown key humanizes, never prints raw).
 */
function useIntakeNames(): Record<string, string> {
  const locale = useConsoleLocale();
  return useMemo(
    () =>
      Object.fromEntries(
        INTAKE_TYPES.map((i) => [i.key, resolveObjectNounPlural(i.key, locale)])
      ),
    [locale]
  );
}

/**
 * A kind's name as its profile says it (plural first). `null` with no kind or
 * while the read is in flight; a failed read or an unlisted kind goes through
 * the vocabulary door.
 */
function useKindName(kind: string | undefined): string | null {
  const q = trpc.profiles.list.useQuery(undefined, {
    enabled: !!kind,
    retry: false,
    staleTime: 30_000,
  });
  if (!kind || q.isLoading) return null;
  const row = q.data?.profiles.find((p) => p.slug === kind);
  if (row?.plural) return sentenceCasePlural(row.plural);
  return row?.displayName ?? resolveObjectNounPlural(kind);
}

/** The services this pod can connect (`connectors.providers`), one read. */
function useServices() {
  const q = trpc.connectors.providers.useQuery(undefined, {
    retry: false,
    staleTime: 30_000,
  });
  useEffect(() => {
    if (q.error) redirectToLoginIfUnauthorized(q.error);
  }, [q.error]);
  const entries = useMemo(
    () => serviceEntries((q.data?.providers ?? []) as ServiceRowInput[]),
    [q.data]
  );
  return { q, entries };
}

function IntakeChips({
  intakes,
  names,
}: {
  intakes: readonly string[];
  names: Record<string, string>;
}) {
  if (intakes.length === 0) return null;
  return (
    <span className="flex flex-wrap gap-1">
      {intakes.map((k) => (
        <span
          key={k}
          className="rounded-md bg-foreground/[0.06] px-1.5 py-0.5 type-meta text-foreground/75"
        >
          {names[k] ?? resolveObjectNounPlural(k)}
        </span>
      ))}
    </span>
  );
}

// ─── The grid ───────────────────────────────────────────────────────

/** Follow an offer's door; the Marketplace modal for a package. */
function useFollowDoor() {
  const router = useRouter();
  const { returnTo, appReturn } = readConnectParams(useSearchParams());
  const market = useMarketplaceModal();
  const offersKey = getQueryKey(trpc.connectors.intakeOffers, {});
  const follow = (door: OfferDoor): void => {
    if (door.kind !== "market") {
      router.push(
        door.kind === "step"
          ? withReturn(door.href, returnTo, appReturn)
          : door.href
      );
      return;
    }
    // No modal (signed out): the Marketplace page keeps the way in.
    if (!market) {
      router.push(navHref("marketplace"));
      return;
    }
    market.open({
      ...(door.entry
        ? { entry: door.entry }
        : { filter: { kind: "capability" } }),
      invalidate: [offersKey],
      // Leaving the page closes the modal (its state is in the address).
      onInstalled: () => follow(door.then),
    });
  };
  return { follow, market };
}

/** An offer's state as the tile's mark; installed with nothing to connect: none. */
function useOfferStatus(): (
  offer: OfferInput
) => { kind: StatusKind; label: string } | undefined {
  const t = useT(ADD_SOURCE_CATALOGS);
  return (offer) => {
    if (offer.state === "connected") {
      return { kind: "healthy", label: t("chip.connected") };
    }
    if (offer.state === "installable") {
      return { kind: "unknown", label: t("chip.installable") };
    }
    if (offer.state === "not_offered") {
      return { kind: "unknown", label: t("chip.notOffered") };
    }
    return offer.connect === "none"
      ? undefined
      : { kind: "unknown", label: t("chip.toConnect") };
  };
}

/** A tile: pressable, except one the pod cannot connect yet (no button). */
function TileFrame({
  notOffered,
  onPress,
  children,
}: {
  notOffered: boolean;
  onPress: () => void;
  children: ReactNode;
}) {
  return notOffered ? (
    <div className={`${TILE_CLASS} cursor-default hover:bg-transparent`}>
      {children}
    </div>
  ) : (
    <button type="button" className={TILE_CLASS} onClick={onPress}>
      {children}
    </button>
  );
}

const TILE_CLASS =
  "flex w-full flex-1 flex-col items-start gap-1.5 rounded-lg p-3 text-left ring-1 ring-inset ring-foreground/10 transition-colors hover:bg-content2/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40";

/** The session's goal holds the words whole: kept under the pod's 2000. */
const AI_WORDS_MAX = 1500;

/**
 * "Implement with AI": the person's words become a focus session owing one
 * source (`focusSessions.create`), that output is handed to the pod's AI
 * (`focusSessions.delegateOutput`, which starts its turn), then the session's
 * page opens. A pod whose AI is blocked says why instead (`aiAvailability.get`;
 * a failed read blocks nothing: the hand-over answers for itself).
 */
function AiStart() {
  const t = useT(ADD_SOURCE_CATALOGS);
  const router = useRouter();
  const [words, setWords] = useState("");
  const ai = trpc.aiAvailability.get.useQuery(undefined, {
    retry: false,
    staleTime: 30_000,
  });
  const create = trpc.focusSessions.create.useMutation();
  const delegate = trpc.focusSessions.delegateOutput.useMutation();
  /** The session exists and the AI did not start on it. */
  const [stuck, setStuck] = useState<{
    sessionId: string;
    detail: string | null;
  } | null>(null);
  const [leaving, setLeaving] = useState(false);
  // Set in the act's own tick: two submits in one frame send once.
  const taking = useRef(false);
  const typed = words.trim();
  const busy = create.isPending || delegate.isPending || leaving;
  const availability = ai.isError ? null : ai.data?.availability;
  const blocked = availability?.blocksComposer
    ? aiAvailabilityCopy(availability)
    : null;
  const payHref = blocked?.cta ? ai.data?.actionUrl : null;

  function open(sessionId: string) {
    setLeaving(true);
    router.push(openPath("session", sessionId));
  }

  function handOver(sessionId: string) {
    taking.current = true;
    const failed = (detail: string | null) => {
      taking.current = false;
      setStuck({ sessionId, detail });
    };
    delegate.mutate(
      {
        sessionId,
        expectedLabel: t("ai.output"),
        agentType: "orchestrator",
      },
      {
        onSuccess: (answer) =>
          answer.triggered ? open(sessionId) : failed(null),
        onError: (err) => {
          redirectToLoginIfUnauthorized(err);
          failed(readableError(err.message) ?? null);
        },
      }
    );
  }

  function start() {
    if (!typed || taking.current) return;
    taking.current = true;
    setStuck(null);
    const label = t("ai.output");
    create.mutate(
      {
        title: t("ai.sessionTitle", { words: noteTitle(typed, typed) }),
        goal: t("ai.sessionGoal", { words: typed }),
        expectedOutputs: [{ kind: "source", label }],
      },
      {
        onSuccess: (session) => {
          // An open session of the same goal answered: its source is handed
          // over only if nobody was asked for it yet.
          const slot = (
            session.expectedOutputs as
              | Array<{ label: string; delegatedTo?: string; status?: string }>
              | null
              | undefined
          )?.find((o) => o.label === label);
          if (
            "deduped" in session &&
            (!slot || slot.delegatedTo || slot.status === "done")
          ) {
            open(session.id);
          } else {
            handOver(session.id);
          }
        },
        onError: (err) => {
          taking.current = false;
          redirectToLoginIfUnauthorized(err);
        },
      }
    );
  }

  return (
    <section
      data-add-ai=""
      aria-labelledby="add-with-ai"
      className="flex flex-col gap-3 rounded-lg bg-primary/[0.04] p-4 ring-1 ring-inset ring-primary/40"
    >
      <div className="flex flex-col gap-1">
        <h2
          id="add-with-ai"
          className="flex items-center gap-2 type-section text-foreground"
        >
          <Sparkles aria-hidden className="h-4 w-4 text-[var(--synap-ai)]" />
          {t("ai.title")}
        </h2>
        <p className="type-caption text-foreground/70">{t("ai.line")}</p>
      </div>
      {blocked ? (
        <div data-add-ai-blocked="" className="flex flex-col items-start gap-1">
          <p className="type-body text-foreground">{blocked.detail}</p>
          {payHref && (
            <a
              href={payHref}
              target="_blank"
              rel="noopener noreferrer"
              className="type-meta font-medium text-primary underline underline-offset-2"
            >
              {blocked.cta}
            </a>
          )}
        </div>
      ) : (
        <form
          className="flex flex-col gap-2 sm:flex-row sm:items-center"
          onSubmit={(e) => {
            e.preventDefault();
            start();
          }}
        >
          <Input
            aria-label={t("ai.field")}
            placeholder={t("ai.placeholder")}
            value={words}
            onValueChange={setWords}
            maxLength={AI_WORDS_MAX}
            variant="bordered"
            radius="md"
            className="flex-1"
          />
          <Button
            type="submit"
            color="primary"
            radius="md"
            isDisabled={!typed || ai.isLoading}
            isLoading={busy}
          >
            {t("ai.start")}
          </Button>
        </form>
      )}
      {create.isError && (
        <p role="alert" className="type-meta text-status-down">
          {t("ai.failed")} {readableError(create.error.message)}
        </p>
      )}
      {stuck && (
        <div data-add-ai-stuck="" className="flex flex-col items-start gap-1.5">
          <p role="alert" className="type-meta text-status-down">
            {t("ai.notStarted")} {stuck.detail}
          </p>
          <div className="flex flex-wrap items-center gap-3">
            <Button
              size="sm"
              variant="flat"
              radius="md"
              isLoading={delegate.isPending}
              onPress={() => handOver(stuck.sessionId)}
            >
              {t("ai.retry")}
            </Button>
            <button
              type="button"
              className="type-meta font-medium text-primary underline-offset-2 hover:underline"
              onClick={() => open(stuck.sessionId)}
            >
              {t("ai.open")}
            </button>
          </div>
        </div>
      )}
    </section>
  );
}

/**
 * Add a source: ONE grid, two halves. From a tool: the services of
 * `connectors.intakeOffers` (every intake type, one read), searchable, with
 * "What comes in" as ONE filter chip (the address's `?intent=`). From an
 * address: a feed, a JSON address, an address that receives.
 */
function GridStep({ flow }: { flow: FlowState }) {
  const t = useT(ADD_SOURCE_CATALOGS);
  const router = useRouter();
  const names = useIntakeNames();
  const isAdmin = useConsoleRole() === "admin";
  const search = useDebouncedQuery();
  // One record kind: the pod answers with its bringers only.
  const recordKind = flow.intent
    ? recordKindOfIntakeKey(flow.intent)
    : undefined;
  const kindName = useKindName(recordKind);
  const read = trpc.connectors.intakeOffers.useQuery(
    recordKind ? { intake: flow.intent! } : {},
    { retry: false, staleTime: 30_000 }
  );
  useEffect(() => {
    if (read.error) redirectToLoginIfUnauthorized(read.error);
  }, [read.error]);
  const view = offersView({
    isLoading: read.isLoading,
    isError: read.isError,
    data: read.data,
  });
  const { follow, market } = useFollowDoor();
  const statusOf = useOfferStatus();
  const [all, setAll] = useState(false);
  const answers = scratchAnswers(isAdmin, flow.intent);
  const follows = followAnswer(flow.service, isAdmin, flow.intent);
  const tools =
    view.state === "rows"
      ? gridTools(view.rows, {
          intake: flow.intent,
          query: search.query,
          service: flow.service,
        })
      : [];
  const { shown, hidden } = capRows(tools, all);
  return (
    <>
      <StepHead step="grid" title={t("grid.title")} />
      <p className="type-caption text-foreground/70">{t("grid.sub")}</p>
      <AiStart />
      <section
        data-add-half="tools"
        aria-labelledby="add-from-tool"
        className="flex flex-col gap-3"
      >
        <h2 id="add-from-tool" className="type-section text-foreground">
          {t("grid.tools")}
        </h2>
        <FilterRow
          className=""
          search={
            <ListSearch
              value={search.input}
              onChange={search.setInput}
              label={t("grid.search")}
              className=""
            />
          }
          filters={
            recordKind ? null : (
              <FilterChip
                label={t("grid.chips")}
                allLabel={t("grid.chips")}
                param="intent"
                value={flow.intent}
                options={INTAKE_FILTERS.map((k) => ({
                  id: k,
                  label: names[k] ?? resolveObjectNounPlural(k),
                }))}
              />
            )
          }
        />
        {recordKind && kindName && (
          <p className="type-meta text-foreground/70" data-grid-kind="">
            {t("grid.kind", { kind: kindName })}{" "}
            <button
              type="button"
              className="font-medium text-primary underline-offset-2 hover:underline"
              onClick={() => router.replace(flowHref({ step: "grid" }))}
            >
              {t("grid.allTools")}
            </button>
          </p>
        )}
        {flow.service && (
          <p className="type-meta text-foreground/70" data-grid-service="">
            {t("grid.service", { service: resolveServiceName(flow.service) })}{" "}
            <button
              type="button"
              className="font-medium text-primary underline-offset-2 hover:underline"
              onClick={() =>
                router.replace(flowHref({ step: "grid", intent: flow.intent }))
              }
            >
              {t("grid.allTools")}
            </button>
          </p>
        )}
        {follows && (
          <div
            data-grid-follow={follows.refused ? "refused" : "admin"}
            className="flex flex-col items-start gap-1.5 rounded-lg p-3 ring-1 ring-inset ring-foreground/10"
          >
            <span className="type-body font-medium text-foreground">
              {t("follow.title")}
            </span>
            <span className="type-meta text-foreground/65">
              {follows.refused
                ? t("follow.member", {
                    service: resolveServiceName(follows.service),
                  })
                : t("follow.why", {
                    service: resolveServiceName(follows.service),
                  })}
            </span>
            {!follows.refused && (
              <Button
                size="sm"
                variant="flat"
                radius="md"
                onPress={() => router.push(follows.href)}
              >
                {t("follow.action")}
              </Button>
            )}
          </div>
        )}
        {view.state === "loading" && <ResourceRowSkeleton />}
        {view.state === "failed" && (
          <ResourceRowError
            message={t("grid.failed")}
            retrying={read.isFetching}
            onRetry={() => void read.refetch()}
          />
        )}
        {view.state === "empty" && (
          <>
            <p className="type-caption text-foreground/70">
              {recordKind && kindName
                ? t("grid.emptyKind", { kind: kindName })
                : t("grid.empty")}
            </p>
            <div>
              <Button
                size="sm"
                variant="flat"
                radius="md"
                onPress={() =>
                  market
                    ? market.open({ filter: { kind: "capability" } })
                    : router.push(navHref("marketplace"))
                }
              >
                {t("grid.browse")}
              </Button>
            </div>
          </>
        )}
        {view.state === "rows" && (
          <>
            {view.unavailable.length > 0 && (
              <p
                role="status"
                data-offers-unavailable=""
                className="type-meta text-status-down"
              >
                {t("grid.unavailable", {
                  places: view.unavailable
                    .map((u) => t(`grid.place.${u}`))
                    .join(", "),
                })}
              </p>
            )}
            {tools.length === 0 ? (
              <p className="type-caption text-foreground/70">
                {t("grid.none")}
              </p>
            ) : (
              <ul className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
                {shown.map((offer) => {
                  const status = statusOf(offer);
                  const openDoor = offerOpenDoor(offer, flow.intent);
                  const setup = offerSetupNote(offer, isAdmin);
                  return (
                    <li
                      key={offer.key}
                      data-add-offer={offer.key}
                      data-offer-state={offer.state}
                      className="flex flex-col"
                    >
                      <TileFrame
                        notOffered={setup !== null}
                        onPress={() => follow(offerDoor(offer, flow.intent))}
                      >
                        <ServiceMark
                          service={offer.providerId ?? offer.key}
                          size={24}
                          decorative
                        />
                        <span className="type-body font-medium text-foreground">
                          {offer.name}
                        </span>
                        <span className="type-meta text-foreground/65">
                          {offer.intakes
                            .map((k) => names[k] ?? resolveObjectNounPlural(k))
                            .join(", ")}
                        </span>
                        {status && (
                          <span
                            className={`type-meta ${
                              status.kind === "healthy"
                                ? "text-status-healthy"
                                : "text-foreground/65"
                            }`}
                          >
                            {status.label}
                          </span>
                        )}
                        {openDoor && (
                          <span className="type-meta font-medium text-primary">
                            {t("tile.addAnother")}
                          </span>
                        )}
                        {setup && (
                          <span
                            data-offer-setup={setup}
                            className="type-meta text-foreground/70"
                          >
                            {setup === "admin"
                              ? t("tile.setup.admin", { service: offer.name })
                              : t("tile.setup.member")}
                          </span>
                        )}
                      </TileFrame>
                      {openDoor && (
                        <button
                          type="button"
                          className="mt-1 self-start type-meta text-foreground/70 underline-offset-2 hover:underline"
                          onClick={() => follow(openDoor)}
                        >
                          {t("tile.open")} {offer.name}
                        </button>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
            {(hidden > 0 || (all && tools.length > ROW_CAP)) && (
              <div>
                <Button
                  size="sm"
                  variant="light"
                  radius="md"
                  onPress={() => setAll(!all)}
                >
                  {all
                    ? t("grid.showFewer")
                    : t("grid.showAll", { n: tools.length })}
                </Button>
              </div>
            )}
            {tools.length === 0 && (flow.intent || search.query) && (
              <div>
                <Button
                  size="sm"
                  variant="light"
                  radius="md"
                  onPress={() => {
                    search.setInput("");
                    if (flow.intent) router.replace(flowHref({ step: "grid" }));
                  }}
                >
                  {t("grid.clear")}
                </Button>
              </div>
            )}
          </>
        )}
      </section>
      <section
        data-add-half="address"
        aria-labelledby="add-from-address"
        className="flex flex-col gap-3"
      >
        <h2 id="add-from-address" className="type-section text-foreground">
          {t("grid.address")}
        </h2>
        {answers.every((a) => a.refused) ? (
          <p
            className="type-caption text-foreground/70"
            data-address-refused=""
          >
            {t("address.adminOnly")}
          </p>
        ) : (
          <ul className="grid grid-cols-1 gap-2 sm:grid-cols-3">
            {answers.map((a) => (
              <li key={a.way} data-add-way={a.way} className="flex flex-col">
                {/* Refused: the lock is the mark, the reason the subline, and
                    the tile has no door. */}
                <button
                  type="button"
                  disabled={a.refused}
                  aria-disabled={a.refused}
                  className={`${TILE_CLASS} ${a.refused ? "opacity-60" : ""}`}
                  onClick={a.refused ? undefined : () => router.push(a.href)}
                >
                  {(() => {
                    const Icon = a.refused ? Lock : SCRATCH_ICON[a.way];
                    return (
                      <Icon
                        aria-hidden
                        className="h-6 w-6 text-foreground/55"
                      />
                    );
                  })()}
                  <span className="type-body font-medium text-foreground">
                    {t(`scratch.${a.way}`)}
                  </span>
                  <span className="type-meta text-foreground/65">
                    {t(`scratch.${a.way}Why`)}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>
      <BackButton flow={flow} cancel />
    </>
  );
}

const SCRATCH_ICON: Record<ScratchWay, LucideIcon> = {
  webhook: Webhook,
  feed: Rss,
  api: KeyRound,
};

// ─── Step 3: a package that connects with a key ────────────────────

/** The refusal's words, typed by the pod's code (never its English). */
function useRefusalWords(): (
  refusal: CreateRefusal,
  fallback: string
) => string {
  const t = useT(ADD_SOURCE_CATALOGS);
  return (refusal, fallback) =>
    refusal === "forbidden"
      ? t("webhook.failed.forbidden")
      : refusal === "noVault"
        ? t("noVault")
        : fallback;
}

/** A refusal on the form still on screen: our title, the pod's sentence as detail. */
function Refusal({ title, detail }: { title: string; detail?: string }) {
  return (
    <div className="flex flex-col gap-0.5" role="alert">
      <p className="type-meta text-status-down">{title}</p>
      {detail && <p className="type-meta text-foreground/65">{detail}</p>}
    </div>
  );
}

/**
 * "Connect {service}" for an installed package that connects with a key:
 * the offer is read again from the pod's list (the address holds its
 * key, never its capability id), the package's own steps for getting a key
 * and its own word for it come from its catalog card, and ONE masked field
 * saves it through `capabilities.credentials.add`, tied to the package.
 * The key is held in the field until that call, never in the address.
 */
export function VaultStep({
  flow,
  offerKey,
}: {
  flow: FlowState;
  offerKey: string;
}) {
  const t = useT(ADD_SOURCE_CATALOGS);
  const router = useRouter();
  // Set once the key is saved: the step then ends on the success step.
  const [saved, setSaved] = useState<SavedKey | null>(null);
  // A saved key whose check failed, given again in its place ("Try another
  // key"): the same credential takes the new key, so whatever reads it now
  // reads the new one.
  const [replacing, setReplacing] = useState<{
    offer: VaultOffer;
    credentialId: string;
  } | null>(null);
  const read = trpc.connectors.intakeOffers.useQuery(
    {},
    { retry: false, staleTime: 30_000 }
  );
  useEffect(() => {
    if (read.error) redirectToLoginIfUnauthorized(read.error);
  }, [read.error]);
  const view = vaultView(
    { isLoading: read.isLoading, isError: read.isError, data: read.data },
    offerKey
  );
  const name =
    view.state === "ready" ? view.offer.name : resolveServiceName(offerKey);
  if (saved) {
    return (
      <ConnectSuccess
        service={offerKey}
        name={saved.name}
        href={saved.href}
        head={(title) => <StepHead step="done" title={title} />}
        proof={{
          kind: "key",
          name: saved.name,
          capabilityId: saved.capabilityId,
          credentialId: saved.credentialId,
          keyUse: saved.line,
          onTryAnotherKey: () => {
            setReplacing({
              offer: { capabilityId: saved.capabilityId, name: saved.name },
              credentialId: saved.credentialId,
            });
            setSaved(null);
          },
        }}
      />
    );
  }
  if (replacing) {
    return (
      <>
        <StepHead
          step="vault"
          title={t("connect.title", { service: replacing.offer.name })}
        />
        <VaultKeyForm
          offer={replacing.offer}
          replaceId={replacing.credentialId}
          onSaved={(next) => {
            setReplacing(null);
            setSaved(next);
          }}
          onBack={() => router.push(backHref(flow))}
        />
      </>
    );
  }
  return (
    <>
      <StepHead step="vault" title={t("connect.title", { service: name })} />
      {view.state === "loading" && <ResourceRowSkeleton />}
      {view.state === "failed" && (
        <ResourceRowError
          message={t("vault.readFailed", { service: name })}
          retrying={read.isFetching}
          onRetry={() => void read.refetch()}
        />
      )}
      {view.state === "connected" && (
        <>
          <p className="type-caption text-foreground/70">
            {t("vault.connected", { service: name })}
          </p>
          <div>
            <Button
              color="primary"
              radius="md"
              className="min-h-11"
              onPress={() => router.push(sourcesOfIntake(flow.intent))}
            >
              {t("done.button")}
            </Button>
          </div>
        </>
      )}
      {view.state === "gone" && (
        <p className="type-caption text-foreground/70">
          {t("vault.gone", { service: name })}
        </p>
      )}
      {view.state === "ready" ? (
        <VaultKeyForm
          offer={view.offer}
          onSaved={setSaved}
          onBack={() => router.push(backHref(flow))}
        />
      ) : (
        view.state !== "connected" && <BackButton flow={flow} />
      )}
    </>
  );
}

/** A key that was saved: where the success step lands and what saving did. */
interface SavedKey {
  href: string;
  name: string;
  capabilityId: string;
  /** The saved key's credential: what its check runs with. */
  credentialId: string;
  line: KeyUseLine | null;
}

function VaultKeyForm({
  offer,
  replaceId,
  onSaved,
  onBack,
}: {
  offer: VaultOffer;
  /** Give the key in place of this credential's (`credentials.update`). */
  replaceId?: string;
  onSaved: (saved: SavedKey) => void;
  onBack: () => void;
}) {
  const t = useT(ADD_SOURCE_CATALOGS);
  const utils = trpc.useUtils();
  const refusalWords = useRefusalWords();
  // The package's own word for its key and how to get one (the same card
  // the Tools page reads); a failed read only loses those words.
  const catalog = trpc.capabilities.catalog.useQuery(CATALOG_INPUT, {
    retry: false,
    staleTime: 30_000,
  });
  const param = keyParamOf(
    (catalog.data ?? []) as Array<{
      id: string | null;
      installParams?: InstallParamInput[];
    }>,
    offer.capabilityId
  );
  const [key, setKey] = useState("");
  const [tried, setTried] = useState(false);
  const done = (credentialId: string, line: KeyUseLine | null) => {
    setKey("");
    void utils.connectors.intakeOffers.invalidate();
    void utils.connectors.sources.invalidate();
    void utils.capabilities.catalog.invalidate();
    onSaved({
      href: doneHref({ kind: "source", sourceId: credentialId }),
      name: offer.name,
      capabilityId: offer.capabilityId,
      credentialId,
      line,
    });
  };
  const add = trpc.capabilities.credentials.add.useMutation({
    onSuccess: (made) => done(made.id, keyUseLine(made.keyUse)),
    onError: (err) => void redirectToLoginIfUnauthorized(err),
  });
  // The same credential takes the new key: nothing re-points, so no line.
  const replace = trpc.capabilities.credentials.update.useMutation({
    onSuccess: (made) => done(made.id, null),
    onError: (err) => void redirectToLoginIfUnauthorized(err),
  });
  const save = replaceId ? replace : add;
  const call = vaultKeyCall(offer, key);
  const refusal = save.error ? createRefusalOf(save.error.data?.code) : null;
  const label = param?.label ?? t("vault.key");
  return (
    <>
      {param?.obtain && (
        <ObtainSteps
          obtain={param.obtain}
          title={t("vault.steps")}
          openPage={t("vault.openPage")}
        />
      )}
      <NewSecretInput
        label={label}
        visibleLabel
        value={key}
        onValueChange={setKey}
        isDisabled={save.isPending}
        description={param?.description ?? t("vault.keyWhy")}
      />
      {tried && !call && (
        <p role="alert" className="type-meta text-status-down">
          {t("form.keyMissing", { label })}
        </p>
      )}
      {refusal && (
        <Refusal
          title={refusalWords(refusal, t("vault.failed"))}
          detail={
            refusal === "other" ? readableError(save.error?.message) : undefined
          }
        />
      )}
      <div className="flex items-center gap-2">
        <Button
          color="primary"
          radius="md"
          className="min-h-11"
          isLoading={save.isPending}
          onPress={() => {
            setTried(true);
            if (!call || save.isPending) return;
            if (replaceId)
              replace.mutate({
                capabilityId: call.capabilityId,
                credentialId: replaceId,
                value: call.value,
              });
            else add.mutate(call);
          }}
        >
          {t("vault.connect")}
        </Button>
        <Button size="sm" variant="light" radius="md" onPress={onBack}>
          {t("back")}
        </Button>
      </div>
    </>
  );
}

// ─── Step 3: a feed, a JSON API (from scratch) ──────────────────────

/** The space a source lands in: the only one pre-picked, else asked. */
function SpaceField({
  value,
  onChange,
  invalid,
}: {
  value: string;
  onChange: (id: string) => void;
  invalid?: string;
}) {
  const t = useT(ADD_SOURCE_CATALOGS);
  const spaces = trpc.workspaces.list.useQuery(undefined, { retry: false });
  const list = useMemo(() => spaces.data ?? [], [spaces.data]);
  const only = onlySpace(list);
  useEffect(() => {
    if (only && !value) onChange(only);
  }, [only, value, onChange]);
  if (spaces.isError) {
    return (
      <ResourceRowError
        message={t("webhook.spacesFailed")}
        retrying={spaces.isFetching}
        onRetry={() => void spaces.refetch()}
      />
    );
  }
  if (spaces.data && list.length === 0) {
    return (
      <p className="type-caption text-foreground/70">{t("webhook.noSpaces")}</p>
    );
  }
  return (
    <Select
      size="sm"
      radius="md"
      label={t("webhook.space")}
      placeholder={t("webhook.spacePlaceholder")}
      isLoading={spaces.isLoading}
      selectedKeys={value ? [value] : []}
      onSelectionChange={(keys) =>
        onChange(Array.from(keys as Set<string>)[0] ?? "")
      }
      isRequired
      isInvalid={!!invalid}
      errorMessage={invalid}
    >
      {list.map((w) => (
        <SelectItem key={w.id}>{w.name}</SelectItem>
      ))}
    </Select>
  );
}

/**
 * A feed to follow (`rss-direct`) or a JSON API (`http-api`, a key only if
 * it needs one): the address and the space, created through
 * `sourceConfigs.create` (the key sent inline, kept by the pod in the
 * vault), then tested. A failed test removes the source again
 * (`sourceConfigs.delete`) and keeps the form, with the reason.
 */
function ScratchFormStep({
  flow,
  way,
}: {
  flow: FlowState;
  way: "feed" | "api";
}) {
  const t = useT(ADD_SOURCE_CATALOGS);
  const router = useRouter();
  const utils = trpc.useUtils();
  const refusalWords = useRefusalWords();
  const [url, setUrl] = useState("");
  const [key, setKey] = useState("");
  const [workspaceId, setWorkspaceId] = useState("");
  const [tried, setTried] = useState(false);
  const [unreachable, setUnreachable] = useState<{
    detail: string | null;
  } | null>(null);
  const create = trpc.sourceConfigs.createAndFollow.useMutation({
    onError: (err) => void redirectToLoginIfUnauthorized(err),
  });
  const busy = create.isPending;
  const problems = tried ? scratchProblems({ url, workspaceId }) : [];
  const call = scratchCall(way, { url, key, workspaceId });

  const submit = async () => {
    setTried(true);
    setUnreachable(null);
    if (!call || busy) return;
    let result: Awaited<ReturnType<typeof create.mutateAsync>>;
    try {
      result = await create.mutateAsync(call);
    } catch {
      // Said under the form (`create.error`), by its code. The pod removed
      // what it had made: nothing is kept that could not be followed.
      return;
    }
    // The key has left the page: the pod holds it now, in the vault.
    setKey("");
    const outcome = followOutcomeOf(flow.intent, result);
    if (outcome.state === "followed") {
      void utils.connectors.sources.invalidate();
      router.push(outcome.href);
      return;
    }
    setUnreachable({ detail: outcome.detail });
  };

  const refusal = create.error
    ? createRefusalOf(create.error.data?.code)
    : null;
  return (
    <>
      <StepHead step={way} title={t(`scratch.${way}`)} />
      <Input
        size="sm"
        radius="md"
        type="url"
        label={t(`form.url.${way}`)}
        placeholder={t("form.urlPlaceholder")}
        value={url}
        onValueChange={setUrl}
        isDisabled={busy}
        isRequired
        isInvalid={problems.includes("url")}
        errorMessage={t("form.urlMissing")}
      />
      {way === "api" && (
        <NewSecretInput
          label={t("form.key")}
          visibleLabel
          value={key}
          onValueChange={setKey}
          isDisabled={busy}
          description={t("form.keyWhy")}
        />
      )}
      <SpaceField
        value={workspaceId}
        onChange={setWorkspaceId}
        invalid={
          problems.includes("space") ? t("form.spaceMissing") : undefined
        }
      />
      {refusal && !busy && (
        <Refusal
          title={refusalWords(refusal, t("webhook.failed"))}
          detail={
            refusal === "other"
              ? readableError(create.error?.message)
              : undefined
          }
        />
      )}
      {unreachable && (
        <Refusal
          title={t("form.unreachable")}
          detail={readableError(unreachable.detail)}
        />
      )}
      <div className="flex items-center gap-2">
        <Button
          color="primary"
          radius="md"
          className="min-h-11"
          startContent={<Plus className="h-4 w-4" aria-hidden />}
          isLoading={busy}
          onPress={() => void submit()}
        >
          {t("form.create")}
        </Button>
        <Button
          size="sm"
          variant="light"
          radius="md"
          onPress={() => router.push(backHref(flow))}
        >
          {t("back")}
        </Button>
      </div>
    </>
  );
}

// ─── Step 3: a service ──────────────────────────────────────────────

/** The install proposal, read only when the step follows one. */
function useInstallRead(proposalId: string | null): InstallRead {
  const q = trpc.proposals.get.useQuery(
    { proposalId: proposalId ?? "" },
    { enabled: proposalId !== null, retry: false }
  );
  if (!proposalId) return { state: "none" };
  if (q.error) return { state: "failed" };
  if (!q.data) return { state: "loading" };
  return { state: "read", status: reviewStatus(q.data) };
}

/**
 * The install proposal's own review, inline: the same body as its page.
 * Approving moves the step on (the proposal read is refetched by the body's
 * own invalidation).
 */
function InstallReview({ proposalId }: { proposalId: string }) {
  const { query, sourceExits, sourceState, workspaceName } =
    useProposalReview(proposalId);
  const utils = trpc.useUtils();
  const p = query.data;
  if (query.isLoading) {
    return (
      <div aria-busy="true" className="flex flex-col gap-2">
        <span className="h-5 w-64 animate-pulse rounded bg-foreground/[0.08]" />
        <span className="h-24 w-full animate-pulse rounded-lg bg-foreground/[0.06]" />
      </div>
    );
  }
  const failure = requestReadFailure(query.error, !!p);
  if (failure || !p) {
    return (
      <RequestUnreadable
        failure={failure}
        retrying={query.isFetching}
        onRetry={() => void query.refetch()}
      />
    );
  }
  return (
    <ProposalReviewBody
      proposal={p}
      sourceExits={sourceExits}
      sourceState={sourceState}
      workspaceName={workspaceName}
      barClassName={DECISION_BAR_PIN}
      onDecided={() => {
        void utils.proposals.get.invalidate({ proposalId });
        void utils.connectors.providers.invalidate();
      }}
    />
  );
}

/**
 * The connect step of the address's service. A service page names its FAMILY
 * (`google`): it connects the one tool of that family the pod offers, else it
 * shows the family's tools on the grid ({@link connectTargetOf}).
 */
function ServiceStep({ flow, service }: { flow: FlowState; service: string }) {
  const router = useRouter();
  const search = useSearchParams();
  const link = readConnectParams(search);
  const { q, entries } = useServices();
  const waiting = q.isLoading && !isCodeHostProvider(service);
  // A link carrying an ask or an install names its service: left as it is.
  const target =
    link.ask || link.proposalId
      ? service
      : connectTargetOf(service, q.data ? entries.map((e) => e.id) : null);
  const toGrid = !waiting && target === null;
  useEffect(() => {
    if (toGrid) {
      router.replace(
        withReturn(
          flowHref({ step: "grid", intent: flow.intent, service }),
          link.returnTo,
          link.appReturn
        )
      );
    }
    // The router and the address's own values.
  }, [toGrid]);
  if (waiting || target === null) return <ResourceRowSkeleton />;
  return <ConnectStep flow={flow} service={target} />;
}

export function ConnectStep({
  flow,
  service,
}: {
  flow: FlowState;
  service: string;
}) {
  const t = useT(ADD_SOURCE_CATALOGS);
  const router = useRouter();
  const search = useSearchParams();
  const isAdmin = useConsoleRole() === "admin";
  const { entries } = useServices();
  const name =
    entries.find((e) => e.id === service)?.name ?? resolveServiceName(service);
  // What the link carries: an owed ask the connection answers, an install to
  // approve, a page to go back to (a path this console serves).
  const link = readConnectParams(search);
  // Replace, not push: Back from the next step must not land on a step that
  // moves on again by itself. Every connect, a reconnect too, lands on the
  // success step (or the page the link asked to go back to).
  const utils = trpc.useUtils();
  const next = (connectionId?: string | null) => {
    clearCodeHostPressed();
    const here = afterConnectHref(flow, service, link.returnTo, {
      connectionId: connectionId ?? null,
      replaces: link.replaces ?? null,
    });
    if (!link.appReturn) {
      router.replace(here);
      return;
    }
    // An app asked to be sent back: the pod follows its address only once
    // it is one the app registered; anything else stays in pod admin.
    void utils.connectors.appReturn
      .fetch({ app: link.appReturn.app, return: link.appReturn.url })
      .then(
        ({ href }) =>
          href ? window.location.assign(href) : router.replace(here),
        () => router.replace(here)
      );
  };
  const connect = useProviderConnect(service, {
    onChange: next,
    answerFor: link.ask,
    add: flow.add,
    replaces: link.replaces,
    // A person who came from an app signs in in a frame on this page (when
    // the pod trusts the broker's host), so the sign-in ends here and `next`
    // sends them back; the wait and its proofs are the same as for a tab.
    frame: Boolean(link.appReturn),
  });
  // Back to the app without connecting (a sign-in that failed or was closed):
  // the pod names the address, only one the app registered.
  const [backFailed, setBackFailed] = useState(false);
  const backToApp = link.appReturn
    ? {
        failed: backFailed,
        go: () => {
          setBackFailed(false);
          void utils.connectors.appReturn
            .fetch({ app: link.appReturn!.app, return: link.appReturn!.url })
            .then(
              ({ href }) =>
                href ? window.location.assign(href) : setBackFailed(true),
              () => setBackFailed(true)
            );
        },
      }
    : undefined;
  const connected = connect?.view.kind === "connected";
  // Connected at the broker, its install waiting on an admin's yes.
  const pendingInstall = connect?.view.kind === "pending_install";
  // Adding or replacing an account: already connected is where it starts.
  const fresh = Boolean(flow.add || link.replaces);
  // What the Control Plane said on the way back (GitHub's sign-in is a
  // full-page trip; the pod's bounce forwards `codeHost` / `codeHostError`),
  // and whether this browser pressed Connect for it (the page that pressed it
  // is gone). Read once: the mark is cleared when the step moves on.
  const result = readCodeHostResult(search);
  const [pressed] = useState(() => codeHostPressed());
  const advance = connectAdvance({
    connected,
    fresh,
    result,
    pressed,
    pendingInstall,
    appReturn: Boolean(link.appReturn),
    codeHost: isCodeHostProvider(service),
  });
  useEffect(() => {
    if (advance) next();
    // `next` only reads the router and the link.
  }, [advance]);
  const refusal = result?.kind === "error" ? result : null;
  // The install followed: the link's, else the one the account's row names
  // while it waits, remembered once seen (a decided install is no longer
  // named by the row, and a declined one must still read declined).
  const [seen, setSeen] = useState<string | null>(null);
  const proposalId = installProposalOf({
    proposalId: link.proposalId,
    connect: connect?.view ?? null,
    seen,
  });
  useEffect(() => {
    if (proposalId && proposalId !== seen && !link.proposalId) {
      setSeen(proposalId);
    }
  }, [proposalId, seen, link.proposalId]);
  const install = useInstallRead(proposalId);
  const view = connectStepView({
    proposalId,
    install,
    connect: connect?.view ?? null,
  });
  return (
    <>
      <StepHead step="service" title={t("connect.title", { service: name })} />
      {refusal && (
        <Refusal
          title={t("connect.codeHost.failed", { service: name })}
          detail={t(codeHostRefusalKey(refusal.code), { service: name })}
        />
      )}
      {view.kind === "approve" && (
        <>
          {isAdmin ? (
            <>
              <p className="type-body text-foreground">
                {t("connect.needsApproval", { service: name })}
              </p>
              <p className="type-meta text-foreground/65">
                {t("connect.needsApprovalWhy", { service: name })}
              </p>
            </>
          ) : (
            <p
              className="type-body text-foreground"
              data-connect-member-wait=""
            >
              {t("connect.needsApprovalMember", { service: name })}
            </p>
          )}
          <InstallReview proposalId={view.proposalId} />
        </>
      )}
      {view.kind === "declined" && (
        <>
          <p className="type-body text-foreground">
            {t("connect.declined", { service: name })}
          </p>
          <p className="type-meta text-foreground/65">
            {t("connect.declinedNext")}
          </p>
          <a
            href={`/proposal/${encodeURIComponent(view.proposalId)}?details=1`}
            className="self-start type-meta font-medium text-primary underline underline-offset-2"
          >
            {t("connect.seeRequest")}
          </a>
        </>
      )}
      {view.kind === "connect" && connect && (
        <ProviderConnectSection
          connect={connect}
          withAction
          withHeading={false}
          actionSize="md"
          viewerIsPodAdmin={isAdmin}
          backToApp={backToApp}
        />
      )}
      <BackButton flow={flow} />
    </>
  );
}

// ─── Step 3: a webhook ──────────────────────────────────────────────

function WebhookStep({
  onBack,
  onMinted,
  service,
}: {
  onBack: () => void;
  onMinted: (m: Minted) => void;
  /** Follow this service's events: the source is marked as its own. */
  service?: FollowService;
}) {
  const t = useT(ADD_SOURCE_CATALOGS);
  const utils = trpc.useUtils();
  const serviceName = service ? resolveServiceName(service) : "";
  const [name, setName] = useState(
    service ? t("follow.nameDefault", { service: serviceName }) : ""
  );
  const [workspaceId, setWorkspaceId] = useState("");
  const create = trpc.integrations.adminCreateInboundSource.useMutation({
    onSuccess: (res, input) => {
      // The space's webhook list (its own card) reads the same rows.
      void utils.integrations.adminListInboundSources.invalidate({
        workspaceId: input.workspaceId,
      });
      // The Sources list and the new source's page read the one list.
      void utils.connectors.sources.invalidate();
      onMinted({
        id: res.source.id,
        name: res.source.name,
        url: res.source.inboundUrl ?? res.source.inboundPath,
        secret: res.secret,
        ...(service ? { service } : {}),
      });
    },
    onError: (err) => void redirectToLoginIfUnauthorized(err),
  });
  const refusal = create.error
    ? createRefusalOf(create.error.data?.code)
    : null;
  const detail =
    refusal === "other" ? readableError(create.error?.message) : undefined;
  return (
    <>
      <StepHead
        step={service ? "follow" : "webhook"}
        title={
          service
            ? t("follow.page", { service: serviceName })
            : t("webhook.title")
        }
      />
      <Input
        size="sm"
        radius="md"
        label={t("webhook.name")}
        placeholder={t("webhook.namePlaceholder")}
        description={t("webhook.nameWhy")}
        value={name}
        onValueChange={setName}
        isRequired
      />
      <SpaceField value={workspaceId} onChange={setWorkspaceId} />
      {refusal && (
        <div className="flex flex-col gap-0.5" role="alert">
          <p className="type-meta text-status-down">
            {refusal === "forbidden"
              ? t("webhook.failed.forbidden")
              : refusal === "conflict"
                ? t("webhook.failed.conflict")
                : t("webhook.failed")}
          </p>
          {detail && <p className="type-meta text-foreground/65">{detail}</p>}
        </div>
      )}
      <div className="flex items-center gap-2">
        <Button
          color="primary"
          radius="md"
          className="min-h-11"
          startContent={<Plus className="h-4 w-4" aria-hidden />}
          isDisabled={!webhookFormReady(name, workspaceId) || create.isPending}
          isLoading={create.isPending}
          onPress={() =>
            create.mutate({
              workspaceId,
              name: name.trim(),
              ...(service ? { service } : {}),
            })
          }
        >
          {service ? t("follow.create") : t("webhook.create")}
        </Button>
        <Button size="sm" variant="light" radius="md" onPress={onBack}>
          {t("back")}
        </Button>
      </div>
      {!webhookFormReady(name, workspaceId) && (
        <p className="type-meta text-foreground/65" data-webhook-missing="">
          {t("webhook.missing")}
        </p>
      )}
    </>
  );
}

function MintedValue({
  id,
  label,
  value,
  copy,
  onResult,
}: {
  id: string;
  label: string;
  value: string;
  copy: string;
  onResult: (ok: boolean) => void;
}) {
  return (
    <div className="flex flex-col gap-1">
      <p id={id} className="type-meta text-foreground/65">
        {label}
      </p>
      <div className="flex items-center gap-2">
        <code
          role="group"
          aria-labelledby={id}
          className="min-w-0 flex-1 break-all rounded-md bg-foreground/[0.05] px-2 py-1.5 font-mono type-meta"
        >
          {value}
        </code>
        <CopyButton
          text={value}
          label={copy}
          copiedLabel={copy}
          ariaLabel={`${copy}: ${label}`}
          onResult={onResult}
        />
      </div>
    </div>
  );
}

function MintedStep({ minted }: { minted: Minted }) {
  const t = useT(ADD_SOURCE_CATALOGS);
  const [copied, setCopied] = useState<boolean | null>(null);
  // After the secret was shown once, the step goes on to its waiting form;
  // the secret is not drawn again.
  const [ready, setReady] = useState(false);
  if (ready) {
    return (
      <ConnectSuccess
        service={minted.service ?? "webhook"}
        name={minted.name}
        href={doneHref({ kind: "webhook", sourceId: minted.id })}
        head={(title) => <StepHead step="done" title={title} />}
        proof={{ kind: "hook", sourceId: minted.id }}
      />
    );
  }
  return (
    <>
      <StepHead
        step="minted"
        title={t("minted.title", { name: minted.name })}
      />
      <p className="type-caption text-foreground">{t("minted.once")}</p>
      <MintedValue
        id="minted-url"
        label={t("minted.url")}
        value={minted.url}
        copy={t("minted.copy")}
        onResult={setCopied}
      />
      <MintedValue
        id="minted-secret"
        label={t("minted.secret")}
        value={minted.secret}
        copy={t("minted.copy")}
        onResult={setCopied}
      />
      {/* Mounted before anything is said, so a screen reader hears it. */}
      <p
        role="status"
        aria-live="polite"
        className="min-h-4 type-meta text-foreground/70"
      >
        {copied === null
          ? ""
          : copied
            ? t("minted.copied")
            : t("minted.copyFailed")}
      </p>
      {minted.service ? (
        <div className="flex flex-col gap-1" data-minted-steps={minted.service}>
          <p className="type-meta text-foreground/65">
            {t("minted.github.steps", {
              service: resolveServiceName(minted.service),
            })}
          </p>
          <ol className="list-decimal pl-5 type-meta text-foreground/80">
            <li>{t("minted.github.step1")}</li>
            <li>{t("minted.github.step2")}</li>
            <li>{t("minted.github.step3")}</li>
            <li>{t("minted.github.step4")}</li>
            <li>{t("minted.github.step5")}</li>
          </ol>
        </div>
      ) : (
        <p className="type-meta text-foreground/65">{t("minted.how")}</p>
      )}
      <div>
        <Button
          color="primary"
          radius="md"
          className="min-h-11"
          onPress={() => setReady(true)}
        >
          {t("minted.continue")}
        </Button>
      </div>
    </>
  );
}

// ─── The landing of a followed feed or API ──────────────────────────

/**
 * "Source added", and whether its first read ran, is running, or failed and
 * why: read from the subscription the pod made (`listBySourceConfig`), asked
 * again every couple of seconds while it runs. A failed read says so; it is
 * never drawn as "nothing yet".
 */
function SyncedStep({ sourceId }: { sourceId: string }) {
  const t = useT(ADD_SOURCE_CATALOGS);
  const read = trpc.sourceSubscriptions.listBySourceConfig.useQuery(
    { sourceConfigId: sourceId },
    {
      retry: false,
      refetchInterval: (query) =>
        firstSyncPollMs(
          firstSyncView(
            {
              isLoading: false,
              isError: query.state.status === "error",
              data: query.state.data,
            },
            new Date()
          )
        ),
    }
  );
  // The source's own name and address (never its key) for the success step.
  const configs = trpc.sourceConfigs.list.useQuery(undefined, {
    retry: false,
    staleTime: 30_000,
  });
  useEffect(() => {
    if (configs.error) redirectToLoginIfUnauthorized(configs.error);
  }, [configs.error]);
  const view = firstSyncView(
    { isLoading: read.isLoading, isError: read.isError, data: read.data },
    new Date()
  );
  const row = (
    (configs.data ?? []) as Array<{
      id: string;
      name: string;
      config?: Record<string, unknown> | null;
    }>
  ).find((c) => c.id === sourceId);
  const endpoint = row?.config?.endpoint;
  return (
    <ConnectSuccess
      service={sourceId}
      name={row?.name ?? t("synced.fallbackName")}
      href={doneHref({ kind: "source", sourceId })}
      head={(title) => <StepHead step="synced" title={title} />}
      proof={{
        kind: "feed",
        address: addressWithoutKeyOf(
          typeof endpoint === "string" ? endpoint : null
        ),
        addressFailed: configs.isError,
        onRetryAddress: () => void configs.refetch(),
        sync: view,
        syncRetrying: read.isFetching,
        onRetrySync: () => void read.refetch(),
      }}
    />
  );
}

// ─── The landing ─────────────────────────────────────────────────────────

/** The service's page, which lists each of its accounts; else the list. */
function serviceDoneHref(service: string): string {
  const family = resolveServiceFamily(service);
  return family ? serviceHref(family) : "/sources";
}

export function DoneStep({
  service,
  add,
  landed,
}: {
  service: string;
  add?: boolean;
  /** The account a sign-in just added or reconnected (`?connection=`). */
  landed?: LandedAccount;
}) {
  const t = useT(ADD_SOURCE_CATALOGS);
  const { entries } = useServices();
  const names = useIntakeNames();
  const entry: ServiceEntry | undefined = entries.find((e) => e.id === service);
  // The service's page, first connect or another account: it lists each
  // account by its own row. Never a redirect: the success step is the moment.
  const href = serviceDoneHref(service);
  const declared = (entry?.intakes.length ?? 0) > 0;
  return (
    <ConnectSuccess
      service={service}
      name={entry?.name ?? resolveServiceName(service)}
      add={add}
      landed={landed}
      href={href}
      head={(title) => <StepHead step="done" title={title} />}
      comesIn={
        declared && entry ? (
          <div className="cs-rise flex flex-col gap-2">
            <p className="type-caption text-foreground/70">{t("done.line")}</p>
            <IntakeChips intakes={entry.intakes} names={names} />
          </div>
        ) : null
      }
    />
  );
}
