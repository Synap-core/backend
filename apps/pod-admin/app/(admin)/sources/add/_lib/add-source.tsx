"use client";

/**
 * "Add a source": a step flow, one question per screen (page grammar, Island).
 * The step lives in the address (`?step=&service=`), so Back works and a
 * reload lands where the person was.
 *
 *   1. What do you want to bring in? (a service, or any webhook sender)
 *   2. Connect it: the one connect widget (`ProviderConnectSection`), or, for
 *      a webhook, a name and a space, then the minted address shown once.
 *   3. What comes in, and Done (the connection's page).
 *
 * The sign-in opens in another tab and this page waits (the widget's own
 * return path: `onChange` runs when the account reads connected), so the
 * flow moves on by itself; a reload during the wait re-opens step 2, which
 * moves on as soon as the account reads connected. Reads:
 * `connectors.providers`, `workspaces.list`; write:
 * `integrations.adminCreateInboundSource` (pod admin only).
 */

import { Button, Input, Select, SelectItem } from "@heroui/react";
import { Plus, Webhook } from "lucide-react";
import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import { INTAKE_TYPES } from "@synap-core/types/capability-intents";
import { resolveServiceName } from "@synap-core/types/service-marks";
import { resolveObjectNounPlural } from "@synap-core/types/vocabulary";
import { trpc } from "../../../../../lib/trpc";
import {
  useConsoleLocale,
  useT,
} from "../../../../../lib/i18n/locale-provider";
import { redirectToLoginIfUnauthorized } from "../../../../../lib/auth-redirect";
import { readableError } from "../../../../../lib/format";
import { PageShell } from "../../../components/page-header";
import { useConsoleRole } from "../../../components/side-nav-role";
import { ServiceMark } from "../../../../_lib/object/service-mark";
import { CopyButton } from "../../../../_lib/copy-button";
import {
  ProviderConnectSection,
  useProviderConnect,
} from "../../../../_lib/connect/provider-connect";
import { ADD_SOURCE_CATALOGS } from "./add-source-copy";
import {
  createRefusalOf,
  doneHref,
  flowHref,
  groupServices,
  onlySpace,
  OTHER_GROUP,
  pickTarget,
  readFlow,
  serviceEntries,
  showWebhookRow,
  webhookFormReady,
  type ServiceEntry,
  type ServiceRowInput,
} from "./add-source-model";

/** Rows drawn before "Show all N" (the list is bounded). */
const ROW_CAP = 8;
const TOTAL_STEPS = 3;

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
  return (
    <PageShell width="personal">
      <div
        data-add-source={step}
        className="mx-auto flex max-w-xl flex-col gap-5"
      >
        {step === "pick" && <PickStep />}
        {step === "service" && flow.service && (
          <ConnectStep service={flow.service} />
        )}
        {step === "webhook" && (
          <WebhookStep
            onMinted={setMinted}
            onBack={() => router.push(flowHref({ step: "pick" }))}
          />
        )}
        {step === "minted" && minted && <MintedStep minted={minted} />}
        {step === "done" && flow.service && <DoneStep service={flow.service} />}
      </div>
    </PageShell>
  );
}

function StepHead({ n, title }: { n: number; title: string }) {
  const t = useT(ADD_SOURCE_CATALOGS);
  return (
    <header className="flex flex-col gap-1">
      <p className="text-[12px] text-foreground/65">
        {t("title")} · {t("step", { n, total: TOTAL_STEPS })}
      </p>
      <h1 className="font-heading text-[22px] font-medium tracking-tight text-foreground">
        {title}
      </h1>
    </header>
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

// ─── Step 1 ─────────────────────────────────────────────────────────

function PickStep() {
  const t = useT(ADD_SOURCE_CATALOGS);
  const router = useRouter();
  const isAdmin = useConsoleRole() === "admin";
  const { q: providers, entries } = useServices();
  const [query, setQuery] = useState("");
  const [all, setAll] = useState(false);
  const names = useIntakeNames();

  const answer = providers.data;
  const failed = providers.isError || answer?.nangoStatus === "error";
  const noBroker = !failed && answer?.configured === false;
  const groups = useMemo(
    () => groupServices(entries, query, names),
    [entries, query, names]
  );
  const webhook = showWebhookRow(
    isAdmin,
    query,
    `${t("webhook.row")} ${t("webhook.rowWhy")}`
  );

  // The cap counts service rows across groups; a search shows every match.
  const total = groups.reduce((n, g) => n + g.entries.length, 0);
  const capped = !all && query.trim() === "" && total > ROW_CAP;
  let left = capped ? ROW_CAP : Infinity;
  const shown = groups
    .map((g) => {
      const rows = g.entries.slice(0, Math.max(left, 0));
      left -= rows.length;
      return { ...g, entries: rows };
    })
    .filter((g) => g.entries.length > 0);

  return (
    <>
      <StepHead n={1} title={t("pick.title")} />
      <Input
        size="sm"
        radius="md"
        aria-label={t("pick.search")}
        placeholder={t("pick.search")}
        value={query}
        onValueChange={setQuery}
        isClearable
      />
      {providers.isLoading && (
        <div aria-busy="true" className="flex flex-col gap-2">
          <span className="h-10 w-full animate-pulse rounded-lg bg-foreground/[0.06]" />
          <span className="h-10 w-full animate-pulse rounded-lg bg-foreground/[0.06]" />
        </div>
      )}
      {failed && (
        <div className="flex flex-wrap items-center gap-2" role="alert">
          <p className="text-[13px] text-status-down">{t("pick.failed")}</p>
          <Button
            size="sm"
            variant="flat"
            radius="md"
            onPress={() => void providers.refetch()}
          >
            {t("retry")}
          </Button>
        </div>
      )}
      {noBroker && (
        <p className="text-[13px] text-foreground/70">{t("pick.noBroker")}</p>
      )}
      {!providers.isLoading && !failed && !noBroker && entries.length === 0 && (
        <p className="text-[13px] text-foreground/70">{t("pick.empty")}</p>
      )}
      {shown.map((g) => (
        <section key={g.key} className="flex flex-col gap-1">
          <h2 className="text-[12px] font-medium text-foreground/65">
            {g.key === OTHER_GROUP ? t("group.other") : names[g.key]}
          </h2>
          <ul className="flex flex-col divide-y divide-foreground/[0.06]">
            {g.entries.map((e) => (
              <li key={e.id}>
                <button
                  type="button"
                  data-add-service={e.id}
                  className="flex w-full items-center gap-3 py-2.5 text-left hover:bg-foreground/[0.03]"
                  onClick={() => router.push(pickTarget(e).href)}
                >
                  <ServiceMark service={e.id} size={22} decorative />
                  <span className="flex min-w-0 flex-1 flex-col gap-1">
                    <span className="text-[13.5px] font-medium text-foreground">
                      {e.name}
                    </span>
                    <IntakeChips intakes={e.intakes} names={names} />
                  </span>
                  {e.state !== "available" && (
                    <span className="shrink-0 text-[11.5px] text-foreground/65">
                      {e.state === "connected"
                        ? t("chip.connected")
                        : t("chip.pending")}
                    </span>
                  )}
                </button>
              </li>
            ))}
          </ul>
        </section>
      ))}
      {query.trim() !== "" && total === 0 && !webhook && !failed && (
        <p className="text-[13px] text-foreground/70">
          {t("pick.none", { query: query.trim() })}
        </p>
      )}
      {(capped || (all && total > ROW_CAP)) && (
        <div>
          <Button
            size="sm"
            variant="light"
            radius="md"
            onPress={() => setAll(!all)}
          >
            {all ? t("pick.showFewer") : t("pick.showAll", { n: total })}
          </Button>
        </div>
      )}
      {webhook && (
        <button
          type="button"
          data-add-webhook=""
          className="flex w-full items-center gap-3 border-t border-foreground/[0.06] py-3 text-left hover:bg-foreground/[0.03]"
          onClick={() => router.push(flowHref({ step: "webhook" }))}
        >
          <Webhook
            className="h-5 w-5 shrink-0 text-foreground/70"
            aria-hidden
          />
          <span className="flex flex-col">
            <span className="text-[13.5px] font-medium text-foreground">
              {t("webhook.row")}
            </span>
            <span className="text-[12px] text-foreground/65">
              {t("webhook.rowWhy")}
            </span>
          </span>
        </button>
      )}
      <div>
        <Button
          size="sm"
          variant="light"
          radius="md"
          onPress={() => router.push("/sources")}
        >
          {t("cancel")}
        </Button>
      </div>
    </>
  );
}

// ─── Step 2: a service ──────────────────────────────────────────────

function ConnectStep({ service }: { service: string }) {
  const t = useT(ADD_SOURCE_CATALOGS);
  const router = useRouter();
  const isAdmin = useConsoleRole() === "admin";
  const { entries } = useServices();
  const name =
    entries.find((e) => e.id === service)?.name ?? resolveServiceName(service);
  // Replace, not push: Back from the next step must not land on a step that
  // moves on again by itself.
  const next = () => router.replace(flowHref({ step: "done", service }));
  const connect = useProviderConnect(service, { onChange: next });
  const connected = connect?.view.kind === "connected";
  useEffect(() => {
    if (connected) next();
    // `next` only reads the router and the service id.
  }, [connected]);
  return (
    <>
      <StepHead n={2} title={t("connect.title", { service: name })} />
      {connect && (
        <ProviderConnectSection
          connect={connect}
          withAction
          withHeading={false}
          actionSize="md"
          viewerIsPodAdmin={isAdmin}
        />
      )}
      <div>
        <Button
          size="sm"
          variant="light"
          radius="md"
          onPress={() => router.push(flowHref({ step: "pick" }))}
        >
          {t("back")}
        </Button>
      </div>
    </>
  );
}

// ─── Step 2: a webhook ──────────────────────────────────────────────

function WebhookStep({
  onBack,
  onMinted,
}: {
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
      <StepHead n={2} title={t("webhook.title")} />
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
        <div className="flex flex-wrap items-center gap-2" role="alert">
          <p className="text-[13px] text-status-down">
            {t("webhook.spacesFailed")}
          </p>
          <Button
            size="sm"
            variant="flat"
            radius="md"
            onPress={() => void spaces.refetch()}
          >
            {t("retry")}
          </Button>
        </div>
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

function MintedStep({ minted }: { minted: Minted }) {
  const t = useT(ADD_SOURCE_CATALOGS);
  const router = useRouter();
  const [copied, setCopied] = useState<boolean | null>(null);
  return (
    <>
      <StepHead n={3} title={t("minted.title", { name: minted.name })} />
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

// ─── Step 3 ─────────────────────────────────────────────────────────

function DoneStep({ service }: { service: string }) {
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
        n={3}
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
