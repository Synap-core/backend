"use client";

/**
 * `/intelligence/providers/[id]` — one AI provider (`ai_providers`, keyed by
 * `providerId`): its state (the shared connection rule), on/off, its key
 * (write-only), its order, base URL, the models it declares, Check (a live
 * probe through the AI service) with "Add to list" for the models the check
 * found, the advanced fields, and Remove.
 *
 * Every write is `aiProviders.upsert` with only the fields it changes (an
 * update keeps what it does not name), or enable / disable / remove; each
 * sends every provider to the AI service. The desktop's provider page uses
 * the same doors (founder, 28 Nov 2026).
 */

import { addToast, Button, Input, Switch } from "@heroui/react";
import { Activity, Plus } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { intelligenceHref } from "../../../../lib/console-nav";
import { navWord } from "../../components/copy";
import { readableError } from "../../../../lib/format";
import { redirectToLoginIfUnauthorized } from "../../../../lib/auth-redirect";
import { trpc } from "../../../../lib/trpc";
import { loadFailure, notFound } from "../../../_lib/object/load-failure";
import { consoleFrame } from "../../../_lib/object/views/object-frame";
import { objectViewsT } from "../../../_lib/object/views/copy";
import { SectionCard } from "../../components/section-card";
import {
  modelCount,
  modelsToAdd,
  providerRowView,
  transcriptionPatch,
  withModels,
  type ProviderLike,
} from "./intelligence-model";
import { ResourceRowError } from "../../components/resource-row";
import { useT } from "../../../../lib/i18n/locale-provider";
import { PROVIDER_CATALOGS } from "./copy";

const NOUN = "AI provider";
const FRAME = consoleFrame({
  get label() {
    return navWord("intelligence");
  },
  href: intelligenceHref("models"),
});

export type Probe = {
  ok: boolean;
  models: string[];
  latencyMs: number;
  error?: string;
};

export function ProviderPage({ providerId }: { providerId: string }) {
  const t = useT(PROVIDER_CATALOGS);
  const router = useRouter();
  const utils = trpc.useUtils();
  const list = trpc.aiProviders.list.useQuery(undefined, { staleTime: 30_000 });
  const [probe, setProbe] = useState<Probe | null>(null);

  useEffect(() => {
    if (list.isError) redirectToLoginIfUnauthorized(list.error);
  }, [list.isError, list.error]);

  const refresh = () => {
    void utils.aiProviders.list.invalidate();
    void utils.aiProviders.selectable.invalidate();
  };
  const onError =
    (what: string) =>
    (e: { message: string; data?: { code?: string | null } | null }) => {
      if (redirectToLoginIfUnauthorized(e)) return;
      addToast({
        title: `Couldn't ${what}`,
        description: readableError(e.message),
        color: "danger",
      });
    };
  const upsert = trpc.aiProviders.upsert.useMutation({
    onSuccess: () => {
      refresh();
      addToast({ title: "Saved", color: "default" });
    },
    onError: onError("save the provider"),
  });
  const enable = trpc.aiProviders.enable.useMutation({
    onSuccess: refresh,
    onError: onError("turn the provider on"),
  });
  const disable = trpc.aiProviders.disable.useMutation({
    onSuccess: refresh,
    onError: onError("turn the provider off"),
  });
  const remove = trpc.aiProviders.remove.useMutation({
    onSuccess: () => {
      refresh();
      addToast({ title: "Provider removed", color: "default" });
      router.replace(intelligenceHref("models"));
    },
    onError: onError("remove the provider"),
  });
  const check = trpc.aiProviders.probe.useMutation({
    onSuccess: (r) => setProbe(r),
    onError: onError("check the provider"),
  });

  if (list.isLoading) return FRAME.loading(NOUN);
  if (list.isError || !list.data)
    return FRAME.failure({
      kind: "ai_provider",
      id: providerId,
      failure: loadFailure(list.error, NOUN) ?? notFound(NOUN),
    });
  const p = list.data.find((r) => r.providerId === providerId);
  if (!p)
    return FRAME.failure({
      kind: "ai_provider",
      id: providerId,
      failure: notFound(NOUN),
    });

  const view = providerRowView(p, probe ? !probe.ok : null);
  // Named apart: `exit-door` reads "Pending: <name>." as a tooltip naming a missing procedure.
  const removing = remove.isPending;
  const base = { providerId: p.providerId, name: p.name, baseUrl: p.baseUrl };
  const toggling = enable.isPending || disable.isPending;

  return FRAME.object({
    header: {
      kind: "ai_provider",
      noun: NOUN,
      title: p.name,
      summary: summaryOf(p),
      status: view.status,
      breadcrumb: FRAME.breadcrumb?.(p.name),
      primaryAction: (
        <Button
          size="sm"
          color="primary"
          radius="md"
          isLoading={check.isPending}
          startContent={
            check.isPending ? null : <Activity className="h-3.5 w-3.5" />
          }
          onPress={() => check.mutate({ providerId: p.providerId })}
        >
          Check connection
        </Button>
      ),
      secondaryActions: (
        <Switch
          size="sm"
          isSelected={p.enabled}
          isDisabled={toggling}
          onValueChange={(on) =>
            on
              ? enable.mutate({ providerId: p.providerId })
              : disable.mutate({ providerId: p.providerId })
          }
          // The switch is the state: no "On" beside it.
          aria-label={objectViewsT()(
            p.enabled ? "cap.turnOffAria" : "cap.turnOnAria",
            { name: p.name }
          )}
        />
      ),
    },
    facts: [
      { label: "Order", value: `#${p.priority}` },
      { label: "Key", value: p.hasApiKey ? "Stored" : "None" },
      { label: "Models", value: modelCount(p.models.length) },
    ],
    factColumns: 3,
    children: (
      <div className="flex flex-col gap-6">
        {probe ? <ProbeResult probe={probe} /> : null}
        <ModelsCard
          declared={p.models}
          probed={probe?.ok ? probe.models : []}
          isSaving={upsert.isPending}
          onAdd={(ids) =>
            upsert.mutate({ ...base, models: withModels(p.models, ids) })
          }
        />
        <KeyCard
          hasKey={p.hasApiKey}
          isSaving={upsert.isPending}
          onSave={(apiKey) => upsert.mutate({ ...base, apiKey })}
        />
        <SettingsCard
          provider={p}
          isSaving={upsert.isPending}
          onSave={(patch) => upsert.mutate({ ...base, ...patch })}
        />
      </div>
    ),
    advanced: {
      ids: [
        { label: t("add.code"), value: p.providerId },
        { label: t("ids.row"), value: p.id },
        { label: t("field.address"), value: p.baseUrl },
      ],
    },
    danger: [
      {
        key: "remove",
        label: "Remove this provider",
        description:
          "Its models stop being offered to apps and the AI service.",
        consequence: (
          <p className="text-[12.5px] text-foreground/75">
            {p.name} is removed from this pod with its key and its list of
            models, and the AI service is told at once. Apps stop offering its
            models.
          </p>
        ),
        confirmLabel: "Remove",
        isPending: removing,
        onConfirm: () => remove.mutateAsync({ providerId: p.providerId }),
      },
    ],
  });
}

function summaryOf(p: ProviderLike): string {
  if (!p.enabled)
    return "Off: apps cannot choose its models and the AI service skips it.";
  if (!p.hasApiKey)
    return "On, but it has no key: the AI service cannot call it until you add one.";
  return "On: apps can choose its models, and the AI service tries it in its order.";
}

export function ProbeResult({ probe }: { probe: Probe }) {
  return probe.ok ? (
    <p
      role="status"
      className="rounded-medium bg-status-healthy/[0.08] px-3 py-2.5 text-[12.5px] text-status-healthy ring-1 ring-inset ring-status-healthy/25"
    >
      It answered in {probe.latencyMs} ms and offers{" "}
      {modelCount(probe.models.length).toLowerCase()}.
    </p>
  ) : (
    <ResourceRowError
      message={`It did not answer: ${readableError(probe.error) ?? "no reason given"}.`}
    />
  );
}

/** How many found models show before "Show all". */
const FOUND_CAP = 10;

export function ModelsCard({
  declared,
  probed,
  isSaving,
  onAdd,
}: {
  declared: ReadonlyArray<{
    id: string;
    tier?: string | null;
    contextWindow?: number | null;
    supportsTools?: boolean | null;
  }>;
  probed: readonly string[];
  isSaving: boolean;
  onAdd: (ids: string[]) => void;
}) {
  const found = modelsToAdd(declared, probed);
  const [all, setAll] = useState(false);
  const shownFound = all ? found : found.slice(0, FOUND_CAP);
  return (
    <SectionCard
      title="Models"
      hint="What apps can choose from this provider while it is on"
      count={declared.length}
    >
      {declared.length === 0 ? (
        <p className="py-2 text-[12.5px] text-foreground/65">
          None listed yet. Check the connection to see what it offers, then add
          them here.
        </p>
      ) : (
        <div
          role="table"
          aria-label="Models this provider lists"
          className="flex flex-col"
        >
          <div
            role="row"
            className="grid grid-cols-[1fr_6rem_7rem_4rem] gap-3 border-b border-foreground/[0.06] pb-1.5 text-[11px] text-foreground/65"
          >
            <span role="columnheader">Model</span>
            <span role="columnheader">Tier</span>
            <span role="columnheader" className="text-right">
              Context
            </span>
            <span role="columnheader">Tools</span>
          </div>
          {declared.map((m) => (
            <div
              key={m.id}
              role="row"
              className="grid grid-cols-[1fr_6rem_7rem_4rem] gap-3 border-b border-foreground/[0.04] py-1.5 text-[12.5px] last:border-b-0"
            >
              <span role="cell" className="truncate font-mono text-foreground">
                {m.id}
              </span>
              <span role="cell" className="text-foreground/75">
                {m.tier ?? "—"}
              </span>
              <span
                role="cell"
                className="text-right tabular-nums text-foreground/75"
              >
                {m.contextWindow ? m.contextWindow.toLocaleString() : "—"}
              </span>
              <span role="cell" className="text-foreground/75">
                {m.supportsTools == null ? "—" : m.supportsTools ? "Yes" : "No"}
              </span>
            </div>
          ))}
        </div>
      )}

      {found.length > 0 && (
        <div className="mt-4 flex flex-col gap-2 border-t border-foreground/[0.06] pt-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-[12.5px] font-medium text-foreground">
              Found by the check, not listed yet ({found.length})
            </span>
            <Button
              size="sm"
              variant="flat"
              radius="md"
              isDisabled={isSaving}
              startContent={<Plus className="h-3 w-3" />}
              onPress={() => onAdd(found)}
            >
              Add all to list
            </Button>
          </div>
          <ul className="flex flex-col divide-y divide-foreground/[0.04]">
            {shownFound.map((id) => (
              <li
                key={id}
                className="flex items-center justify-between gap-3 py-1"
              >
                <span className="truncate font-mono text-[12px] text-foreground/80">
                  {id}
                </span>
                <Button
                  size="sm"
                  variant="light"
                  radius="md"
                  isDisabled={isSaving}
                  onPress={() => onAdd([id])}
                  aria-label={`Add to list: ${id}`}
                >
                  Add to list
                </Button>
              </li>
            ))}
          </ul>
          {found.length > FOUND_CAP && (
            <div>
              <Button
                size="sm"
                variant="light"
                radius="md"
                onPress={() => setAll((v) => !v)}
              >
                {all ? "Show fewer" : `Show all ${found.length}`}
              </Button>
            </div>
          )}
        </div>
      )}
    </SectionCard>
  );
}

function KeyCard({
  hasKey,
  isSaving,
  onSave,
}: {
  hasKey: boolean;
  isSaving: boolean;
  onSave: (apiKey: string) => void;
}) {
  const [key, setKey] = useState("");
  return (
    <SectionCard title="Key" hint="Stored encrypted; it is never shown again">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
        <Input
          label={hasKey ? "Replace the key" : "API key"}
          placeholder={hasKey ? "A key is stored" : "sk-…"}
          type="password"
          autoComplete="off"
          size="sm"
          variant="bordered"
          radius="md"
          value={key}
          onValueChange={setKey}
          isDisabled={isSaving}
          className="sm:max-w-md"
        />
        <Button
          size="sm"
          radius="md"
          variant="flat"
          isDisabled={isSaving || key.trim() === ""}
          onPress={() => {
            onSave(key.trim());
            setKey("");
          }}
        >
          Save key
        </Button>
      </div>
    </SectionCard>
  );
}

function SettingsCard({
  provider,
  isSaving,
  onSave,
}: {
  provider: ProviderLike;
  isSaving: boolean;
  onSave: (patch: {
    name?: string;
    baseUrl?: string;
    priority?: number;
    transcriptionModel?: string;
  }) => void;
}) {
  const t = useT(PROVIDER_CATALOGS);
  const [name, setName] = useState(provider.name);
  const [baseUrl, setBaseUrl] = useState(provider.baseUrl);
  const [order, setOrder] = useState(String(provider.priority));
  const [transcription, setTranscription] = useState(
    provider.transcriptionModel ?? ""
  );
  const priority = Number.parseInt(order, 10);
  const patch = {
    ...(name.trim() && name.trim() !== provider.name
      ? { name: name.trim() }
      : {}),
    ...(baseUrl.trim() && baseUrl.trim() !== provider.baseUrl
      ? { baseUrl: baseUrl.trim() }
      : {}),
    ...(!Number.isNaN(priority) &&
    priority >= 0 &&
    priority !== provider.priority
      ? { priority }
      : {}),
    ...transcriptionPatch(provider.transcriptionModel, transcription),
  };
  const changed = Object.keys(patch).length > 0;
  return (
    <SectionCard title={t("settings.title")} hint={t("settings.hint")}>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-[1fr_1fr_8rem]">
        <Input
          label={t("field.name")}
          size="sm"
          variant="bordered"
          radius="md"
          value={name}
          onValueChange={setName}
          isDisabled={isSaving}
        />
        <Input
          label={t("field.address")}
          size="sm"
          variant="bordered"
          radius="md"
          value={baseUrl}
          onValueChange={setBaseUrl}
          isDisabled={isSaving}
        />
        <Input
          label={t("field.order")}
          type="number"
          size="sm"
          variant="bordered"
          radius="md"
          value={order}
          onValueChange={setOrder}
          isDisabled={isSaving}
          description={t("field.order.hint")}
        />
      </div>
      <Input
        label={t("field.transcription")}
        placeholder="whisper-large-v3-turbo"
        size="sm"
        variant="bordered"
        radius="md"
        value={transcription}
        onValueChange={setTranscription}
        isDisabled={isSaving}
        description={t("field.transcription.hint")}
        className="mt-3 sm:max-w-md"
      />
      <div className="mt-3">
        <Button
          size="sm"
          radius="md"
          variant="flat"
          isDisabled={isSaving || !changed}
          onPress={() => onSave(patch)}
        >
          {t("settings.save")}
        </Button>
      </div>
    </SectionCard>
  );
}
