"use client";

/**
 * Models (a tab of `/intelligence`): the providers the pod calls, one row
 * each opening its page (`/intelligence/providers/[id]`); the flat list of
 * the models apps can choose with the default marked (`aiProviders.selectable`,
 * the resolver apps and the chat turn use); the image and embedding model
 * pickers (`pod_settings.intelligenceDefaults`); the overrides, which model a
 * person's or a space's AI runs on (`overrides-section.tsx`). The chat and reasoning
 * defaults are gone (founder, 28 Nov 2026): they are implied by the AI the
 * person runs. Dictation (`dictation-section.tsx`): whether the input can
 * write down speech, and the setup door when it cannot. Primary: Add
 * provider.
 */

import { addToast, Button, Chip, Select, SelectItem } from "@heroui/react";
import { Cpu, Plus } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { aiProviderHref } from "../../../../lib/console-nav";
import { readableError } from "../../../../lib/format";
import { redirectToLoginIfUnauthorized } from "../../../../lib/auth-redirect";
import { trpc } from "../../../../lib/trpc";
import {
  ResourceRow,
  ResourceRowEmpty,
  ResourceRowError,
  ResourceRowSkeleton,
} from "../../components/resource-row";
import { SectionCard } from "../../components/section-card";
import { AddProviderModal } from "./add-provider-modal";
import { DictationSection } from "./dictation-section";
import {
  byOrder,
  pickerOptions,
  providerRowView,
  type SelectableLike,
} from "./intelligence-model";
import { OverridesSection } from "./overrides-section";
import { ProactiveDefaultsSection } from "./proactive-section";

export function ModelsTab() {
  return (
    <div className="flex flex-col gap-6">
      <ProvidersCard />
      <DictationSection />
      <SelectableModelsCard />
      <OverridesSection />
      <ModelPickersCard />
      <ProactiveDefaultsSection />
    </div>
  );
}

function ProvidersCard() {
  const router = useRouter();
  const providers = trpc.aiProviders.list.useQuery(undefined, {
    staleTime: 30_000,
  });
  const [adding, setAdding] = useState(false);

  useEffect(() => {
    if (providers.isError) redirectToLoginIfUnauthorized(providers.error);
  }, [providers.isError, providers.error]);

  const rows = byOrder(providers.data ?? []);
  return (
    <SectionCard
      title="Providers"
      hint="The model APIs the AI service calls, tried in this order"
      count={providers.data ? rows.length : undefined}
      actions={
        <Button
          size="sm"
          color="primary"
          radius="md"
          startContent={<Plus className="h-3 w-3" />}
          onPress={() => setAdding(true)}
        >
          Add provider
        </Button>
      }
    >
      {providers.isLoading ? (
        <ResourceRowSkeleton count={2} />
      ) : providers.isError ? (
        <ResourceRowError
          message={`Couldn't read the providers. ${providers.error.message}`}
          onRetry={() => void providers.refetch()}
        />
      ) : rows.length === 0 ? (
        <ResourceRowEmpty message="No provider yet: add one so the AI can answer with your own key." />
      ) : (
        <div className="-mx-3 divide-y divide-foreground/[0.05]">
          {rows.map((p) => {
            const view = providerRowView(p);
            return (
              <ResourceRow
                key={p.providerId}
                Icon={Cpu}
                primary={p.name}
                secondary={view.line}
                status={view.status ?? undefined}
                onSelect={() => router.push(aiProviderHref(p.providerId))}
              />
            );
          })}
        </div>
      )}
      {adding ? (
        <AddProviderModal
          onClose={() => setAdding(false)}
          onAdded={(id) => {
            setAdding(false);
            router.push(aiProviderHref(id));
          }}
        />
      ) : null}
    </SectionCard>
  );
}

/** How many models show before "Show all". */
const MODELS_CAP = 8;

function SelectableModelsCard() {
  const models = trpc.aiProviders.selectable.useQuery(undefined, {
    staleTime: 30_000,
  });
  const [all, setAll] = useState(false);
  const rows = models.data ?? [];
  const shown = all ? rows : rows.slice(0, MODELS_CAP);
  return (
    <SectionCard
      title="Models apps can choose"
      hint="Every model of a provider that is on; the first one is the default"
      count={models.data ? rows.length : undefined}
    >
      {models.isLoading ? (
        <ResourceRowSkeleton count={3} />
      ) : models.isError ? (
        <ResourceRowError
          message={`Couldn't read the models. ${models.error.message}`}
          onRetry={() => void models.refetch()}
        />
      ) : rows.length === 0 ? (
        <ResourceRowEmpty message="No model yet: turn a provider on and list its models on its page." />
      ) : (
        <div className="flex flex-col">
          <ul className="flex flex-col divide-y divide-foreground/[0.05]">
            {shown.map((m) => (
              <li
                key={m.id}
                className="flex items-center justify-between gap-3 py-2"
              >
                <div className="flex min-w-0 flex-col">
                  <span className="truncate text-[12.5px] font-medium text-foreground">
                    {m.label}
                  </span>
                  <span className="truncate text-[11px] text-foreground/65">
                    {m.providerName}
                  </span>
                </div>
                {m.isDefault && (
                  <Chip size="sm" radius="sm" variant="flat" color="primary">
                    Default
                  </Chip>
                )}
              </li>
            ))}
          </ul>
          {rows.length > MODELS_CAP && (
            <div className="pt-2">
              <Button
                size="sm"
                variant="light"
                radius="md"
                onPress={() => setAll((v) => !v)}
              >
                {all ? "Show fewer" : `Show all ${rows.length}`}
              </Button>
            </div>
          )}
        </div>
      )}
    </SectionCard>
  );
}

type PickerField = "visionModelId" | "embeddingModelId";

const PICKERS: Array<{ field: PickerField; label: string; hint: string }> = [
  {
    field: "visionModelId",
    label: "Image model",
    hint: "Reads photos and images you capture",
  },
  {
    field: "embeddingModelId",
    label: "Embedding model",
    hint: "Turns what you keep into vectors for search and memory",
  },
];

/** The empty choice: nothing stored, the AI service picks its own. */
const NONE = "__none__";

function ModelPickersCard() {
  const utils = trpc.useUtils();
  const defaults = trpc.intelligence.getPodDefaults.useQuery(undefined, {
    staleTime: 60_000,
  });
  const models = trpc.aiProviders.selectable.useQuery(undefined, {
    staleTime: 30_000,
  });
  const save = trpc.intelligence.setPodDefaults.useMutation({
    onSuccess: () => {
      void utils.intelligence.getPodDefaults.invalidate();
      addToast({ title: "Saved", color: "default" });
    },
    onError: (e) => {
      if (redirectToLoginIfUnauthorized(e)) return;
      addToast({
        title: "Couldn't save the model",
        description: readableError(e.message),
        color: "danger",
      });
    },
  });

  const failed = defaults.isError ? defaults : models.isError ? models : null;
  return (
    <SectionCard
      title="Image and embedding models"
      hint="Chosen among the models apps can choose"
    >
      {defaults.isLoading || models.isLoading ? (
        <ResourceRowSkeleton count={2} />
      ) : failed ? (
        <ResourceRowError
          message={`Couldn't read the models in use. ${failed.error?.message ?? ""}`.trim()}
          onRetry={() => {
            void defaults.refetch();
            void models.refetch();
          }}
        />
      ) : defaults.data && models.data ? (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          {PICKERS.map((p) => (
            <ModelPicker
              key={p.field}
              label={p.label}
              hint={p.hint}
              models={models.data}
              current={defaults.data.defaults[p.field] ?? null}
              isSaving={save.isPending}
              onChange={(id) =>
                save.mutate(
                  p.field === "visionModelId"
                    ? { visionModelId: id }
                    : { embeddingModelId: id }
                )
              }
            />
          ))}
        </div>
      ) : null}
    </SectionCard>
  );
}

function ModelPicker({
  label,
  hint,
  models,
  current,
  isSaving,
  onChange,
}: {
  label: string;
  hint: string;
  models: readonly SelectableLike[];
  current: string | null;
  isSaving: boolean;
  onChange: (id: string | null) => void;
}) {
  const options = [
    { key: NONE, label: "Let the AI service choose" },
    ...pickerOptions(models, current),
  ];
  return (
    <Select
      label={label}
      description={hint}
      size="sm"
      radius="md"
      variant="bordered"
      selectedKeys={[current ?? NONE]}
      disallowEmptySelection
      isDisabled={isSaving}
      onSelectionChange={(keys) => {
        const k = Array.from(keys as Set<string>)[0];
        if (k === undefined || k === (current ?? NONE)) return;
        onChange(k === NONE ? null : k);
      }}
    >
      {options.map((o) => (
        <SelectItem key={o.key}>{o.label}</SelectItem>
      ))}
    </Select>
  );
}
