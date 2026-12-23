"use client";

/**
 * "Add a source": a step flow, one question per screen (page grammar, Island;
 * pod document 2168f4cf §2: intent first, package first, or from scratch).
 * The step lives in the address (`?intent=&step=&service=`), so Back works
 * and a reload lands where the person was; every decision is
 * `add-source-model.ts`, this file only draws.
 *
 *   1. What do you want to bring in? One row per intake type, then
 *      "Something else". No read.
 *   2. Which service sends your {plural}? `connectors.intakeOffers`; each row
 *      a door: a connected one opens where it shows, an installed one goes
 *      on to connect it, an installable one opens the Marketplace modal on
 *      its package and goes on once the pod installed it. The last row is
 *      "From scratch": How will it reach the pod? (a pod admin's answers;
 *      a member sees them refused, with why).
 *   3. Connect it: the one connect widget (`ProviderConnectSection`); for
 *      a package that connects with a key, its own steps for getting one and
 *      ONE masked field (`capabilities.credentials.add`: the key goes to the
 *      vault, tied to the package); for a feed or a JSON API, its address
 *      (and the API's key, if any) and a space (`sourceConfigs.createAndFollow`, the
 *      key sent inline so the pod keeps it in the vault), tested
 *      (`sourceConfigs.testConnection`) before it is done, removed again
 *      (`sourceConfigs.delete`) when the test fails; for a webhook, a name
 *      and a space, then the minted address shown once.
 *   4. What comes in, and Done (the connection's page). A key, a feed or an
 *      API lands on the new source's page.
 *
 * The sign-in opens in another tab and this page waits (the widget's own
 * return path: `onChange` runs when the account reads connected), so the
 * flow moves on by itself. Reads: `connectors.intakeOffers`,
 * `connectors.providers`, `capabilities.catalog` (a package's key words),
 * `workspaces.list`; writes: `capabilities.credentials.add`,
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
  Webhook,
  type LucideIcon,
} from "lucide-react";
import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { INTAKE_TYPES } from "@synap-core/types/capability-intents";
import { resolveServiceName } from "@synap-core/types/service-marks";
import {
  nounInSentence,
  resolveObjectNounPlural,
} from "@synap-core/types/vocabulary";
import { trpc } from "../../../../../lib/trpc";
import {
  useConsoleLocale,
  useT,
} from "../../../../../lib/i18n/locale-provider";
import { redirectToLoginIfUnauthorized } from "../../../../../lib/auth-redirect";
import { readableError } from "../../../../../lib/format";
import { navHref } from "../../../../../lib/console-nav";
import { PageShell } from "../../../components/page-header";
import {
  ResourceRow,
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
import { ADD_SOURCE_CATALOGS } from "./add-source-copy";
import { KEY_USE_CATALOGS, keyUseLine, type KeyUseLine } from "./key-use";
import {
  backHref,
  capRows,
  createRefusalOf,
  doneHref,
  flowHref,
  intentRows,
  keyParamOf,
  offerDoor,
  offersView,
  onlySpace,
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
        className="mx-auto flex max-w-xl flex-col gap-5"
      >
        {step === "intent" && <IntentStep />}
        {step === "offers" && flow.intent && <OffersStep flow={flow} />}
        {step === "scratch" && <ScratchStep flow={flow} />}
        {step === "service" && flow.service && (
          <ConnectStep flow={flow} service={flow.service} />
        )}
        {step === "vault" && flow.intent && flow.service && (
          <VaultStep flow={flow} intake={flow.intent} offerKey={flow.service} />
        )}
        {(step === "feed" || step === "api") && (
          <ScratchFormStep key={step} flow={flow} way={step} />
        )}
        {step === "webhook" && (
          <WebhookStep flow={flow} onMinted={setMinted} onBack={back} />
        )}
        {step === "minted" && minted && (
          <MintedStep flow={flow} minted={minted} />
        )}
        {step === "synced" && flow.service && (
          <SyncedStep flow={flow} sourceId={flow.service} />
        )}
        {step === "done" && flow.service && (
          <DoneStep flow={flow} service={flow.service} />
        )}
      </div>
    </PageShell>
  );
}

function StepHead({
  step,
  intent,
  title,
}: {
  step: FlowStep | "minted";
  intent: string | null;
  title: string;
}) {
  const t = useT(ADD_SOURCE_CATALOGS);
  const { n, total } = stepPosition(step, intent);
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

/**
 * A step's list: pod admin's own rows (`ResourceRow`), each a real button
 * on its primary line (Enter and Space, the focus ring, the subline and the
 * state read with the name), a click anywhere on the row pressing it.
 * The container draws the rules between rows.
 */
function RowList({ children }: { children: ReactNode }) {
  return (
    <ul className="-mx-3 flex flex-col divide-y divide-foreground/[0.05]">
      {children}
    </ul>
  );
}

// ─── Step 1: what comes in ──────────────────────────────────────────

function IntentStep() {
  const t = useT(ADD_SOURCE_CATALOGS);
  const router = useRouter();
  const names = useIntakeNames();
  const [query, setQuery] = useState("");
  const rows = intentRows(query, names);
  return (
    <>
      <StepHead step="intent" intent={null} title={t("intent.title")} />
      <Input
        size="sm"
        radius="md"
        aria-label={t("intent.search")}
        placeholder={t("intent.search")}
        value={query}
        onValueChange={setQuery}
        isClearable
      />
      <RowList>
        {rows.map((key) => (
          <li key={key} data-add-intent={key}>
            <ResourceRow
              primary={names[key] ?? resolveObjectNounPlural(key)}
              onSelect={() =>
                router.push(flowHref({ step: "offers", intent: key }))
              }
            />
          </li>
        ))}
        <li data-add-intent="else">
          <ResourceRow
            primary={t("intent.else")}
            secondary={t("intent.elseWhy")}
            onSelect={() => router.push(flowHref({ step: "scratch" }))}
          />
        </li>
      </RowList>
      {rows.length === 0 && (
        <p className="type-caption text-foreground/70">
          {t("intent.none", { query: query.trim() })}
        </p>
      )}
      <BackButton
        flow={{ step: "intent", intent: null, service: null }}
        cancel
      />
    </>
  );
}

// ─── Step 2: who brings it ──────────────────────────────────────────

/** Follow an offer's door; the Marketplace modal for a package. */
function useFollowDoor(intake: string) {
  const router = useRouter();
  const market = useMarketplaceModal();
  const offersKey = getQueryKey(trpc.connectors.intakeOffers, { intake });
  const follow = (door: OfferDoor): void => {
    if (door.kind !== "market") {
      router.push(door.href);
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

/** An offer's state as the row's pill; installed with nothing to connect: none. */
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
    return offer.connect === "none"
      ? undefined
      : { kind: "unknown", label: t("chip.toConnect") };
  };
}

function OffersStep({ flow }: { flow: FlowState }) {
  const intake = flow.intent!;
  const t = useT(ADD_SOURCE_CATALOGS);
  const router = useRouter();
  const locale = useConsoleLocale();
  const plural = nounInSentence(resolveObjectNounPlural(intake, locale));
  const read = trpc.connectors.intakeOffers.useQuery(
    { intake },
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
  const { follow, market } = useFollowDoor(intake);
  const [all, setAll] = useState(false);
  const scratchRow = (
    <ResourceRow
      Icon={Webhook}
      primary={t("scratch.row")}
      secondary={t("scratch.rowWhy")}
      onSelect={() =>
        router.push(flowHref({ step: "scratch", intent: intake }))
      }
    />
  );
  return (
    <>
      <StepHead
        step="offers"
        intent={intake}
        title={t("offers.title", { plural })}
      />
      {view.state === "loading" && <ResourceRowSkeleton />}
      {view.state === "failed" && (
        <ResourceRowError
          message={t("offers.failed", { plural })}
          retrying={read.isFetching}
          onRetry={() => void read.refetch()}
        />
      )}
      {view.state === "empty" && (
        <>
          <p className="type-caption text-foreground/70">
            {t("offers.empty", { plural })}
          </p>
          <RowList>
            <li data-add-scratch="">{scratchRow}</li>
          </RowList>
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
              {t("offers.browse")}
            </Button>
          </div>
        </>
      )}
      {view.state === "rows" && (
        <OfferRows
          rows={view.rows}
          unavailable={view.unavailable}
          intake={intake}
          all={all}
          onToggleAll={() => setAll(!all)}
          follow={follow}
          scratchRow={scratchRow}
        />
      )}
      <BackButton flow={flow} />
    </>
  );
}

function OfferRows({
  rows,
  unavailable,
  intake,
  all,
  onToggleAll,
  follow,
  scratchRow,
}: {
  rows: OfferInput[];
  unavailable: ("installed" | "providers" | "catalog")[];
  intake: string;
  all: boolean;
  onToggleAll: () => void;
  follow: (door: OfferDoor) => void;
  scratchRow: ReactNode;
}) {
  const t = useT(ADD_SOURCE_CATALOGS);
  const { shown, hidden } = capRows(rows, all);
  const statusOf = useOfferStatus();
  return (
    <>
      {unavailable.length > 0 && (
        <p
          role="status"
          data-offers-unavailable=""
          className="type-meta text-status-down"
        >
          {t("offers.unavailable", {
            places: unavailable.map((u) => t(`offers.place.${u}`)).join(", "),
          })}
        </p>
      )}
      <RowList>
        {shown.map((offer) => (
          <li
            key={offer.key}
            data-add-offer={offer.key}
            data-offer-state={offer.state}
          >
            <ResourceRow
              leading={
                <ServiceMark
                  service={offer.providerId ?? offer.key}
                  size={16}
                  decorative
                />
              }
              primary={offer.name}
              status={statusOf(offer)}
              onSelect={() => follow(offerDoor(offer, intake))}
            />
          </li>
        ))}
        <li data-add-scratch="">{scratchRow}</li>
      </RowList>
      {(hidden > 0 || (all && rows.length > ROW_CAP)) && (
        <div>
          <Button size="sm" variant="light" radius="md" onPress={onToggleAll}>
            {all
              ? t("offers.showFewer")
              : t("offers.showAll", { n: rows.length })}
          </Button>
        </div>
      )}
    </>
  );
}

// ─── From scratch: how will it reach the pod ────────────────────────

const SCRATCH_ICON: Record<ScratchWay, LucideIcon> = {
  webhook: Webhook,
  feed: Rss,
  api: KeyRound,
};

function ScratchStep({ flow }: { flow: FlowState }) {
  const t = useT(ADD_SOURCE_CATALOGS);
  const router = useRouter();
  const isAdmin = useConsoleRole() === "admin";
  const answers = scratchAnswers(isAdmin, flow.intent);
  return (
    <>
      <StepHead
        step="scratch"
        intent={flow.intent}
        title={t("scratch.title")}
      />
      <RowList>
        {answers.map((a) => (
          <li key={a.way} data-add-way={a.way}>
            {/* Refused: the lock is the mark, the reason the subline, and
                the row has no control (no door, no chevron). */}
            <ResourceRow
              Icon={a.refused ? Lock : SCRATCH_ICON[a.way]}
              primary={t(`scratch.${a.way}`)}
              secondary={
                a.refused ? t("scratch.refused") : t(`scratch.${a.way}Why`)
              }
              onSelect={a.refused ? undefined : () => router.push(a.href)}
            />
          </li>
        ))}
      </RowList>
      <BackButton flow={flow} />
    </>
  );
}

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
 * the offer is read again from its intake's list (the address holds its
 * key, never its capability id), the package's own steps for getting a key
 * and its own word for it come from its catalog card, and ONE masked field
 * saves it through `capabilities.credentials.add`, tied to the package.
 * The key is held in the field until that call, never in the address.
 */
function VaultStep({
  flow,
  intake,
  offerKey,
}: {
  flow: FlowState;
  intake: string;
  offerKey: string;
}) {
  const t = useT(ADD_SOURCE_CATALOGS);
  const router = useRouter();
  const read = trpc.connectors.intakeOffers.useQuery(
    { intake },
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
  return (
    <>
      <StepHead
        step="vault"
        intent={flow.intent}
        title={t("connect.title", { service: name })}
      />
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
              onPress={() => router.push(sourcesOfIntake(intake))}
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
          onBack={() => router.push(backHref(flow))}
        />
      ) : (
        view.state !== "connected" && <BackButton flow={flow} />
      )}
    </>
  );
}

function VaultKeyForm({
  offer,
  onBack,
}: {
  offer: VaultOffer;
  onBack: () => void;
}) {
  const t = useT(ADD_SOURCE_CATALOGS);
  const tk = useT(KEY_USE_CATALOGS);
  const router = useRouter();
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
  // What saving the key did to the service's tools, said before moving on.
  const [saved, setSaved] = useState<{ line: KeyUseLine; href: string } | null>(
    null
  );
  const add = trpc.capabilities.credentials.add.useMutation({
    onSuccess: (made) => {
      setKey("");
      void utils.connectors.intakeOffers.invalidate();
      void utils.connectors.sources.invalidate();
      void utils.capabilities.catalog.invalidate();
      const href = doneHref({ kind: "source", sourceId: made.id });
      const line = keyUseLine(made.keyUse);
      if (line) setSaved({ line, href });
      else router.push(href);
    },
    onError: (err) => void redirectToLoginIfUnauthorized(err),
  });
  const call = vaultKeyCall(offer, key);
  const refusal = add.error ? createRefusalOf(add.error.data?.code) : null;
  const label = param?.label ?? t("vault.key");
  if (saved) {
    return (
      <>
        <p role="status" className="type-caption text-foreground/80">
          {tk(`keyUse.${saved.line}`, { service: offer.name })}
        </p>
        <div>
          <Button
            color="primary"
            radius="md"
            className="min-h-11"
            onPress={() => router.push(saved.href)}
          >
            {tk("keyUse.continue")}
          </Button>
        </div>
      </>
    );
  }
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
        isDisabled={add.isPending}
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
            refusal === "other" ? readableError(add.error?.message) : undefined
          }
        />
      )}
      <div className="flex items-center gap-2">
        <Button
          color="primary"
          radius="md"
          className="min-h-11"
          isLoading={add.isPending}
          onPress={() => {
            setTried(true);
            if (call && !add.isPending) add.mutate(call);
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
      <StepHead step={way} intent={flow.intent} title={t(`scratch.${way}`)} />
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

function ConnectStep({ flow, service }: { flow: FlowState; service: string }) {
  const t = useT(ADD_SOURCE_CATALOGS);
  const router = useRouter();
  const isAdmin = useConsoleRole() === "admin";
  const { entries } = useServices();
  const name =
    entries.find((e) => e.id === service)?.name ?? resolveServiceName(service);
  // Replace, not push: Back from the next step must not land on a step that
  // moves on again by itself.
  const next = () =>
    router.replace(flowHref({ step: "done", service, intent: flow.intent }));
  const connect = useProviderConnect(service, { onChange: next });
  const connected = connect?.view.kind === "connected";
  useEffect(() => {
    if (connected) next();
    // `next` only reads the router and the service id.
  }, [connected]);
  return (
    <>
      <StepHead
        step="service"
        intent={flow.intent}
        title={t("connect.title", { service: name })}
      />
      {connect && (
        <ProviderConnectSection
          connect={connect}
          withAction
          withHeading={false}
          actionSize="md"
          viewerIsPodAdmin={isAdmin}
        />
      )}
      <BackButton flow={flow} />
    </>
  );
}

// ─── Step 3: a webhook ──────────────────────────────────────────────

function WebhookStep({
  flow,
  onBack,
  onMinted,
}: {
  flow: FlowState;
  onBack: () => void;
  onMinted: (m: Minted) => void;
}) {
  const t = useT(ADD_SOURCE_CATALOGS);
  const utils = trpc.useUtils();
  const [name, setName] = useState("");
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
        step="webhook"
        intent={flow.intent}
        title={t("webhook.title")}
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
          onPress={() => create.mutate({ workspaceId, name: name.trim() })}
        >
          {t("webhook.create")}
        </Button>
        <Button size="sm" variant="light" radius="md" onPress={onBack}>
          {t("back")}
        </Button>
      </div>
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

function MintedStep({ flow, minted }: { flow: FlowState; minted: Minted }) {
  const t = useT(ADD_SOURCE_CATALOGS);
  const router = useRouter();
  const [copied, setCopied] = useState<boolean | null>(null);
  return (
    <>
      <StepHead
        step="minted"
        intent={flow.intent}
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
      <p className="type-meta text-foreground/65">{t("minted.how")}</p>
      <div>
        <Button
          color="primary"
          radius="md"
          className="min-h-11"
          onPress={() =>
            router.push(doneHref({ kind: "webhook", sourceId: minted.id }))
          }
        >
          {t("done.button")}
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
function SyncedStep({ flow, sourceId }: { flow: FlowState; sourceId: string }) {
  const t = useT(ADD_SOURCE_CATALOGS);
  const locale = useConsoleLocale();
  const router = useRouter();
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
  const view = firstSyncView(
    { isLoading: read.isLoading, isError: read.isError, data: read.data },
    new Date()
  );
  return (
    <>
      <StepHead step="synced" intent={flow.intent} title={t("synced.title")} />
      <div data-first-sync={view.state} className="flex flex-col gap-1">
        {view.state === "loading" || view.state === "running" ? (
          <p className="type-caption text-foreground/70" role="status">
            {t("synced.checking")}
          </p>
        ) : view.state === "readFailed" ? (
          <ResourceRowError
            message={t("synced.readFailed")}
            retrying={read.isFetching}
            onRetry={() => void read.refetch()}
          />
        ) : view.state === "failed" ? (
          <Refusal
            title={t("synced.failed")}
            detail={readableError(view.detail)}
          />
        ) : view.state === "synced" ? (
          <p className="type-caption text-foreground/70">
            {t("synced.ran", {
              time: view.at.toLocaleTimeString(locale, {
                hour: "2-digit",
                minute: "2-digit",
              }),
            })}
          </p>
        ) : (
          <p className="type-caption text-foreground/70">
            {t(`synced.${view.state}`)}
          </p>
        )}
      </div>
      <div>
        <Button
          color="primary"
          radius="md"
          className="min-h-11"
          onPress={() => router.push(doneHref({ kind: "source", sourceId }))}
        >
          {t("synced.open")}
        </Button>
      </div>
    </>
  );
}

// ─── The landing ─────────────────────────────────────────────────────────

function DoneStep({ flow, service }: { flow: FlowState; service: string }) {
  const t = useT(ADD_SOURCE_CATALOGS);
  const router = useRouter();
  const { q, entries } = useServices();
  const connect = useProviderConnect(service);
  const names = useIntakeNames();
  const entry: ServiceEntry | undefined = entries.find((e) => e.id === service);
  const connectionId =
    connect?.disconnect.connectionId ?? entry?.connectionId ?? null;
  const href = doneHref({ kind: "service", connectionId });
  // What comes in is known only when the service declares it; with nothing
  // declared this step has nothing to say, so the flow lands on the page.
  const read = Boolean(entry) && !q.isLoading;
  const declared = (entry?.intakes.length ?? 0) > 0;
  useEffect(() => {
    if (read && !declared && connectionId) router.replace(href);
  }, [read, declared, connectionId, href, router]);
  return (
    <>
      <StepHead
        step="done"
        intent={flow.intent}
        title={t("done.title", {
          service: entry?.name ?? resolveServiceName(service),
        })}
      />
      {declared && entry && (
        <div className="flex flex-col gap-2">
          <p className="type-caption text-foreground/70">{t("done.line")}</p>
          <IntakeChips intakes={entry.intakes} names={names} />
        </div>
      )}
      <div>
        <Button
          color="primary"
          radius="md"
          className="min-h-11"
          onPress={() => router.push(href)}
        >
          {t("done.button")}
        </Button>
      </div>
    </>
  );
}
