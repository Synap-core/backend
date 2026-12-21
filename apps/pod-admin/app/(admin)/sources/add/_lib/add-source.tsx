"use client";

/**
 * "Add a source": a step flow, one question per screen (page grammar, Island).
 *
 *   1. What do you want to bring in? (a service, or any webhook sender)
 *   2. Connect it: the one connect widget (`ProviderConnectSection`), or, for
 *      a webhook, a name and a space, then the minted address shown once.
 *   3. What comes in, and Done (the connection's page).
 *
 * The sign-in opens in another tab and this page waits (the widget's own
 * return path: `onChange` runs when the account reads connected), so the
 * flow moves on by itself. Reads: `connectors.providers`, `workspaces.list`;
 * write: `integrations.adminCreateInboundSource` (pod admin only).
 */

import { Button, Input, Select, SelectItem } from "@heroui/react";
import { Plus, Webhook } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import { trpc } from "../../../../../lib/trpc";
import { useT } from "../../../../../lib/i18n/locale-provider";
import { redirectToLoginIfUnauthorized } from "../../../../../lib/auth-redirect";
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
  doneHref,
  groupServices,
  OTHER_GROUP,
  serviceEntries,
  showWebhookRow,
  webhookFormReady,
  type ServiceEntry,
  type ServiceRowInput,
} from "./add-source-model";

const INTAKE_KEYS = [
  "event",
  "contact",
  "mail",
  "message",
  "booking",
  "transcript",
] as const;
/** Rows drawn before "Show all N" (the list is bounded). */
const ROW_CAP = 8;
const TOTAL_STEPS = 3;

type Flow =
  | { step: "pick" }
  | { step: "service"; service: ServiceEntry }
  | { step: "webhook" }
  | { step: "minted"; name: string; url: string; secret: string }
  | { step: "intakes"; service: ServiceEntry };

export function AddSource() {
  const [flow, setFlow] = useState<Flow>({ step: "pick" });
  return (
    <PageShell width="personal">
      <div
        data-add-source={flow.step}
        className="mx-auto flex max-w-xl flex-col gap-5"
      >
        {flow.step === "pick" && (
          <PickStep
            onService={(service) =>
              setFlow(
                service.state === "connected"
                  ? { step: "intakes", service }
                  : { step: "service", service }
              )
            }
            onWebhook={() => setFlow({ step: "webhook" })}
          />
        )}
        {flow.step === "service" && (
          <ConnectStep
            service={flow.service}
            onBack={() => setFlow({ step: "pick" })}
            onConnected={() =>
              setFlow({
                step: "intakes",
                service: { ...flow.service, state: "connected" },
              })
            }
          />
        )}
        {flow.step === "webhook" && (
          <WebhookStep
            onBack={() => setFlow({ step: "pick" })}
            onMinted={(m) => setFlow({ step: "minted", ...m })}
          />
        )}
        {flow.step === "minted" && <MintedStep minted={flow} />}
        {flow.step === "intakes" && <IntakesStep service={flow.service} />}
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

function intakeNameMap(
  t: (key: `intake.${(typeof INTAKE_KEYS)[number]}`) => string
) {
  return Object.fromEntries(
    INTAKE_KEYS.map((k) => [k, t(`intake.${k}`)])
  ) as Record<string, string>;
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
          {names[k] ?? k}
        </span>
      ))}
    </span>
  );
}

// ─── Step 1 ─────────────────────────────────────────────────────────

function PickStep({
  onService,
  onWebhook,
}: {
  onService: (s: ServiceEntry) => void;
  onWebhook: () => void;
}) {
  const t = useT(ADD_SOURCE_CATALOGS);
  const router = useRouter();
  const isAdmin = useConsoleRole() === "admin";
  const providers = trpc.connectors.providers.useQuery(undefined, {
    retry: false,
    staleTime: 30_000,
  });
  useEffect(() => {
    if (providers.error) redirectToLoginIfUnauthorized(providers.error);
  }, [providers.error]);
  const [query, setQuery] = useState("");
  const [all, setAll] = useState(false);
  const names = useMemo(() => intakeNameMap(t), [t]);

  const answer = providers.data;
  const failed = providers.isError || answer?.nangoStatus === "error";
  const noBroker = !failed && answer?.configured === false;
  const entries = useMemo(
    () => serviceEntries((answer?.providers ?? []) as ServiceRowInput[]),
    [answer]
  );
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
      const entries = g.entries.slice(0, Math.max(left, 0));
      left -= entries.length;
      return { ...g, entries };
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
                  onClick={() => onService(e)}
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
          onClick={onWebhook}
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

function ConnectStep({
  service,
  onBack,
  onConnected,
}: {
  service: ServiceEntry;
  onBack: () => void;
  onConnected: () => void;
}) {
  const t = useT(ADD_SOURCE_CATALOGS);
  const isAdmin = useConsoleRole() === "admin";
  const connect = useProviderConnect(service.id, { onChange: onConnected });
  // A connect that is already done when the step opens moves on too.
  const connected = connect?.view.kind === "connected";
  useEffect(() => {
    if (connected) onConnected();
  }, [connected]);
  return (
    <>
      <StepHead n={2} title={t("connect.title", { service: service.name })} />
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
        <Button size="sm" variant="light" radius="md" onPress={onBack}>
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
  onMinted: (m: { name: string; url: string; secret: string }) => void;
}) {
  const t = useT(ADD_SOURCE_CATALOGS);
  const spaces = trpc.workspaces.list.useQuery(undefined, { retry: false });
  const [name, setName] = useState("");
  const [workspaceId, setWorkspaceId] = useState("");
  const create = trpc.integrations.adminCreateInboundSource.useMutation({
    onSuccess: (res) =>
      onMinted({
        name: res.source.name,
        url: res.source.inboundUrl ?? res.source.inboundPath,
        secret: res.secret,
      }),
    onError: (err) => void redirectToLoginIfUnauthorized(err),
  });
  const list = spaces.data ?? [];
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
      {create.isError && (
        <p className="text-[12.5px] text-status-down" role="alert">
          {t("webhook.failed")}
        </p>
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

function Minted({
  label,
  value,
  copy,
}: {
  label: string;
  value: string;
  copy: string;
}) {
  return (
    <div className="flex flex-col gap-1">
      <p className="text-[12px] text-foreground/65">{label}</p>
      <div className="flex items-center gap-2">
        <code className="min-w-0 flex-1 break-all rounded-md bg-foreground/[0.05] px-2 py-1.5 font-mono text-[12px]">
          {value}
        </code>
        <CopyButton text={value} label={copy} ariaLabel={`${copy}: ${label}`} />
      </div>
    </div>
  );
}

function MintedStep({
  minted,
}: {
  minted: { name: string; url: string; secret: string };
}) {
  const t = useT(ADD_SOURCE_CATALOGS);
  const router = useRouter();
  return (
    <>
      <StepHead n={3} title={t("minted.title", { name: minted.name })} />
      <p className="text-[13px] text-foreground" role="status">
        {t("minted.once")}
      </p>
      <Minted
        label={t("minted.url")}
        value={minted.url}
        copy={t("minted.copy")}
      />
      <Minted
        label={t("minted.secret")}
        value={minted.secret}
        copy={t("minted.copy")}
      />
      <p className="text-[12px] text-foreground/65">{t("minted.how")}</p>
      <div>
        <Button
          color="primary"
          radius="md"
          className="min-h-11"
          onPress={() => router.push(doneHref({ kind: "webhook" }))}
        >
          {t("done.button")}
        </Button>
      </div>
    </>
  );
}

// ─── Step 3 ─────────────────────────────────────────────────────────

function IntakesStep({ service }: { service: ServiceEntry }) {
  const t = useT(ADD_SOURCE_CATALOGS);
  const router = useRouter();
  const connect = useProviderConnect(service.id);
  const names = useMemo(() => intakeNameMap(t), [t]);
  const connectionId =
    connect?.disconnect.connectionId ?? service.connectionId ?? null;
  const href = doneHref({ kind: "service", connectionId });
  // What comes in is known only when the service declares it; with nothing
  // declared this step has nothing to say, so the flow lands on the page.
  const declared = service.intakes.length > 0;
  useEffect(() => {
    if (!declared && connectionId) router.replace(href);
  }, [declared, connectionId, href, router]);
  return (
    <>
      <StepHead n={3} title={t("done.title", { service: service.name })} />
      {declared && (
        <div className="flex flex-col gap-2">
          <p className="text-[13px] text-foreground/70">{t("done.line")}</p>
          <IntakeChips intakes={service.intakes} names={names} />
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
