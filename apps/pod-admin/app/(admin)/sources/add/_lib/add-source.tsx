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
 *   3. Connect it: the one connect widget (`ProviderConnectSection`), or,
 *      for a webhook, a name and a space, then the minted address shown once.
 *      The vault, feed and API steps are placeholders S5 fills.
 *   4. What comes in, and Done (the connection's page).
 *
 * The sign-in opens in another tab and this page waits (the widget's own
 * return path: `onChange` runs when the account reads connected), so the
 * flow moves on by itself. Reads: `connectors.intakeOffers`,
 * `connectors.providers`, `workspaces.list`; write:
 * `integrations.adminCreateInboundSource` (pod admin only).
 */

import { Button, Input, Select, SelectItem } from "@heroui/react";
import { getQueryKey } from "@trpc/react-query";
import { ChevronRight, Lock, Plus, Webhook } from "lucide-react";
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
import { ResourceRowError } from "../../../components/resource-row";
import { useConsoleRole } from "../../../components/side-nav-role";
import { useMarketplaceModal } from "../../../marketplace/_lib/marketplace-modal";
import { ServiceMark } from "../../../../_lib/object/service-mark";
import { CopyButton } from "../../../../_lib/copy-button";
import {
  ProviderConnectSection,
  useProviderConnect,
} from "../../../../_lib/connect/provider-connect";
import { ADD_SOURCE_CATALOGS } from "./add-source-copy";
import {
  backHref,
  capRows,
  createRefusalOf,
  doneHref,
  flowHref,
  intentRows,
  offerDoor,
  offersView,
  onlySpace,
  readFlow,
  ROW_CAP,
  scratchAnswers,
  serviceEntries,
  stepPosition,
  webhookFormReady,
  type FlowState,
  type FlowStep,
  type OfferDoor,
  type OfferInput,
  type ScratchWay,
  type ServiceEntry,
  type ServiceRowInput,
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
        {(step === "vault" || step === "feed" || step === "api") && (
          <SoonStep flow={flow} way={step} />
        )}
        {step === "webhook" && (
          <WebhookStep flow={flow} onMinted={setMinted} onBack={back} />
        )}
        {step === "minted" && minted && (
          <MintedStep flow={flow} minted={minted} />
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
      <p className="text-[12px] text-foreground/65">
        {t("title")} · {t("step", { n, total })}
      </p>
      <h1 className="font-heading text-[22px] font-medium tracking-tight text-foreground">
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
          className="rounded-md bg-foreground/[0.06] px-1.5 py-0.5 text-[11.5px] text-foreground/75"
        >
          {names[k] ?? resolveObjectNounPlural(k)}
        </span>
      ))}
    </span>
  );
}

/** One row of a step's list: a door, or (refused) a line with its reason. */
function ChoiceRow({
  icon,
  title,
  why,
  trailing,
  onPress,
  data,
}: {
  icon: ReactNode;
  title: string;
  why?: string;
  trailing?: ReactNode;
  /** Absent: the row is refused, drawn without a door. */
  onPress?: () => void;
  data?: Record<string, string>;
}) {
  const body = (
    <>
      {icon}
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="text-[13.5px] font-medium text-foreground">
          {title}
        </span>
        {why && <span className="text-[12px] text-foreground/65">{why}</span>}
      </span>
      {trailing}
    </>
  );
  if (!onPress) {
    return (
      <div
        {...data}
        className="flex w-full items-center gap-3 py-2.5 text-left opacity-80"
      >
        {body}
      </div>
    );
  }
  return (
    <button
      type="button"
      {...data}
      className="flex w-full items-center gap-3 py-2.5 text-left hover:bg-foreground/[0.03]"
      onClick={onPress}
    >
      {body}
    </button>
  );
}

function RowList({ children }: { children: ReactNode }) {
  return (
    <ul className="flex flex-col divide-y divide-foreground/[0.06]">
      {children}
    </ul>
  );
}

function Skeleton() {
  return (
    <div aria-busy="true" className="flex flex-col gap-2">
      <span className="h-10 w-full animate-pulse rounded-lg bg-foreground/[0.06]" />
      <span className="h-10 w-full animate-pulse rounded-lg bg-foreground/[0.06]" />
      <span className="h-10 w-full animate-pulse rounded-lg bg-foreground/[0.06]" />
    </div>
  );
}

const chevron = (
  <ChevronRight className="h-4 w-4 shrink-0 text-foreground/45" aria-hidden />
);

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
          <li key={key}>
            <ChoiceRow
              data={{ "data-add-intent": key }}
              icon={null}
              title={names[key] ?? resolveObjectNounPlural(key)}
              trailing={chevron}
              onPress={() =>
                router.push(flowHref({ step: "offers", intent: key }))
              }
            />
          </li>
        ))}
        <li>
          <ChoiceRow
            data={{ "data-add-intent": "else" }}
            icon={null}
            title={t("intent.else")}
            why={t("intent.elseWhy")}
            trailing={chevron}
            onPress={() => router.push(flowHref({ step: "scratch" }))}
          />
        </li>
      </RowList>
      {rows.length === 0 && (
        <p className="text-[13px] text-foreground/70">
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

function OfferChip({ offer }: { offer: OfferInput }) {
  const t = useT(ADD_SOURCE_CATALOGS);
  const word =
    offer.state === "connected"
      ? t("chip.connected")
      : offer.state === "installable"
        ? t("chip.installable")
        : offer.connect === "none"
          ? null
          : t("chip.toConnect");
  if (!word) return null;
  return (
    <span
      data-offer-state={offer.state}
      className="shrink-0 text-[11.5px] text-foreground/65"
    >
      {word}
    </span>
  );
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
    <ChoiceRow
      data={{ "data-add-scratch": "" }}
      icon={
        <Webhook className="h-5 w-5 shrink-0 text-foreground/70" aria-hidden />
      }
      title={t("scratch.row")}
      why={t("scratch.rowWhy")}
      trailing={chevron}
      onPress={() => router.push(flowHref({ step: "scratch", intent: intake }))}
    />
  );
  return (
    <>
      <StepHead
        step="offers"
        intent={intake}
        title={t("offers.title", { plural })}
      />
      {view.state === "loading" && <Skeleton />}
      {view.state === "failed" && (
        <ResourceRowError
          message={t("offers.failed", { plural })}
          retrying={read.isFetching}
          onRetry={() => void read.refetch()}
        />
      )}
      {view.state === "empty" && (
        <>
          <p className="text-[13px] text-foreground/70">
            {t("offers.empty", { plural })}
          </p>
          <RowList>
            <li>{scratchRow}</li>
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
  return (
    <>
      {unavailable.length > 0 && (
        <p
          role="status"
          data-offers-unavailable=""
          className="text-[12.5px] text-status-down"
        >
          {t("offers.unavailable", {
            places: unavailable.map((u) => t(`offers.place.${u}`)).join(", "),
          })}
        </p>
      )}
      <RowList>
        {shown.map((offer) => (
          <li key={offer.key}>
            <ChoiceRow
              data={{ "data-add-offer": offer.key }}
              icon={
                <ServiceMark
                  service={offer.providerId ?? offer.key}
                  size={22}
                  decorative
                />
              }
              title={offer.name}
              trailing={<OfferChip offer={offer} />}
              onPress={() => follow(offerDoor(offer, intake))}
            />
          </li>
        ))}
        <li>{scratchRow}</li>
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

const SCRATCH_ICON: Record<ScratchWay, ReactNode> = {
  webhook: (
    <Webhook className="h-5 w-5 shrink-0 text-foreground/70" aria-hidden />
  ),
  feed: null,
  api: null,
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
          <li key={a.way}>
            <ChoiceRow
              data={{ "data-add-way": a.way }}
              icon={SCRATCH_ICON[a.way]}
              title={t(`scratch.${a.way}`)}
              why={a.refused ? t("scratch.refused") : t(`scratch.${a.way}Why`)}
              trailing={
                a.refused ? (
                  <Lock
                    className="h-4 w-4 shrink-0 text-foreground/45"
                    aria-hidden
                  />
                ) : (
                  chevron
                )
              }
              onPress={a.refused ? undefined : () => router.push(a.href)}
            />
          </li>
        ))}
      </RowList>
      <BackButton flow={flow} />
    </>
  );
}

// ─── Placeholders S5 fills ──────────────────────────────────────────

/**
 * The vault, feed and API steps: their doors exist so the flow is whole;
 * S5 (pod document 2168f4cf) puts the vault connect, the feed form and the
 * API form here.
 */
function SoonStep({
  flow,
  way,
}: {
  flow: FlowState;
  way: "vault" | "feed" | "api";
}) {
  const t = useT(ADD_SOURCE_CATALOGS);
  return (
    <>
      <StepHead
        step={way}
        intent={flow.intent}
        title={way === "vault" ? t("soon.vault") : t(`scratch.${way}`)}
      />
      <p className="text-[13px] text-foreground/70">{t("soon.line")}</p>
      <BackButton flow={flow} />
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
  const spaces = trpc.workspaces.list.useQuery(undefined, { retry: false });
  const [name, setName] = useState("");
  const [workspaceId, setWorkspaceId] = useState("");
  const list = useMemo(() => spaces.data ?? [], [spaces.data]);
  const only = onlySpace(list);
  useEffect(() => {
    if (only && !workspaceId) setWorkspaceId(only);
  }, [only, workspaceId]);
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
      {spaces.isError ? (
        <ResourceRowError
          message={t("webhook.spacesFailed")}
          retrying={spaces.isFetching}
          onRetry={() => void spaces.refetch()}
        />
      ) : spaces.data && list.length === 0 ? (
        <p className="text-[13px] text-foreground/70">
          {t("webhook.noSpaces")}
        </p>
      ) : (
        <Select
          size="sm"
          radius="md"
          label={t("webhook.space")}
          placeholder={t("webhook.spacePlaceholder")}
          isLoading={spaces.isLoading}
          selectedKeys={workspaceId ? [workspaceId] : []}
          onSelectionChange={(keys) =>
            setWorkspaceId(Array.from(keys as Set<string>)[0] ?? "")
          }
          isRequired
        >
          {list.map((w) => (
            <SelectItem key={w.id}>{w.name}</SelectItem>
          ))}
        </Select>
      )}
      {refusal && (
        <div className="flex flex-col gap-0.5" role="alert">
          <p className="text-[12.5px] text-status-down">
            {refusal === "forbidden"
              ? t("webhook.failed.forbidden")
              : refusal === "conflict"
                ? t("webhook.failed.conflict")
                : t("webhook.failed")}
          </p>
          {detail && <p className="text-[12px] text-foreground/65">{detail}</p>}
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
      <p id={id} className="text-[12px] text-foreground/65">
        {label}
      </p>
      <div className="flex items-center gap-2">
        <code
          role="group"
          aria-labelledby={id}
          className="min-w-0 flex-1 break-all rounded-md bg-foreground/[0.05] px-2 py-1.5 font-mono text-[12px]"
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
      <p className="text-[13px] text-foreground">{t("minted.once")}</p>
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
        className="min-h-4 text-[12px] text-foreground/70"
      >
        {copied === null
          ? ""
          : copied
            ? t("minted.copied")
            : t("minted.copyFailed")}
      </p>
      <p className="text-[12px] text-foreground/65">{t("minted.how")}</p>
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
          <p className="text-[13px] text-foreground/70">{t("done.line")}</p>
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
