"use client";

/**
 * Overrides (Models tab): which model a person's AI, or a space's AI, runs
 * on instead of the pod default. A person's model beats their space's; with
 * neither, the pod default runs (the first model apps can choose). Applied
 * by the pod on every turn (`loadAgentTurnOverrides`), stored in
 * `agent_configs` and written through `agentConfigs.setModelOverride` /
 * `clearModelOverride` (pod admin only). Older per-agent choices (one person,
 * one space, one agent) are listed too, since they win over both: their
 * model can be cleared, their other settings stay.
 */

import {
  addToast,
  Button,
  Modal,
  ModalBody,
  ModalContent,
  ModalFooter,
  ModalHeader,
  Select,
  SelectItem,
  Tab,
  Tabs,
} from "@heroui/react";
import { ArrowUpRight, Bot, Layers, Plus, User } from "lucide-react";
import Link from "next/link";
import { useEffect, useState } from "react";
import { redirectToLoginIfUnauthorized } from "../../../../lib/auth-redirect";
import { readableError } from "../../../../lib/format";
import { trpc } from "../../../../lib/trpc";
import {
  ResourceRow,
  ResourceRowEmpty,
  ResourceRowError,
  ResourceRowSkeleton,
} from "../../components/resource-row";
import { SectionCard } from "../../components/section-card";
import { pickerOptions } from "./intelligence-model";
import {
  type OverrideRow,
  type OverridesLike,
  overrideRows,
  podDefaultWords,
  targetOptions,
} from "./overrides-model";

const ICONS = { person: User, space: Layers, agent: Bot } as const;

/** What a failed mutation hands `onError`: its message, and its code for the sign-in redirect. */
type MutationError = {
  message: string;
  data?: { code?: string | null } | null;
};

export function OverridesSection() {
  const utils = trpc.useUtils();
  const overrides = trpc.agentConfigs.modelOverrides.useQuery(undefined, {
    staleTime: 30_000,
  });
  const models = trpc.aiProviders.selectable.useQuery(undefined, {
    staleTime: 30_000,
  });
  const [adding, setAdding] = useState(false);

  useEffect(() => {
    if (overrides.isError) redirectToLoginIfUnauthorized(overrides.error);
  }, [overrides.isError, overrides.error]);

  const onError = (title: string) => (e: MutationError) => {
    if (redirectToLoginIfUnauthorized(e)) return;
    addToast({ title, description: readableError(e.message), color: "danger" });
  };
  const removed = () => {
    void utils.agentConfigs.modelOverrides.invalidate();
    addToast({ title: "Back to the next level", color: "default" });
  };
  const clear = trpc.agentConfigs.clearModelOverride.useMutation({
    onSuccess: removed,
    onError: onError("Couldn't remove the override"),
  });
  const clearChoice = trpc.agentConfigs.clearAgentChoiceModel.useMutation({
    onSuccess: removed,
    onError: onError("Couldn't clear the model"),
  });
  const busy = clear.isPending || clearChoice.isPending;

  function remove(row: OverrideRow) {
    if (row.kind === "person")
      clear.mutate({ target: { kind: "person", userId: row.userId } });
    else if (row.kind === "space")
      clear.mutate({ target: { kind: "space", workspaceId: row.workspaceId } });
    else clearChoice.mutate({ id: row.id });
  }

  const failed = overrides.isError ? overrides : models.isError ? models : null;
  const rows =
    overrides.data && models.data
      ? overrideRows(overrides.data, models.data)
      : [];
  return (
    <SectionCard
      title="Overrides"
      hint={
        models.data
          ? `A person's model beats their space's; with neither, the pod default runs (${podDefaultWords(models.data)})`
          : "A person's model beats their space's; with neither, the pod default runs"
      }
      count={overrides.data && models.data ? rows.length : undefined}
      actions={
        <Button
          size="sm"
          variant="flat"
          radius="md"
          startContent={<Plus className="h-3 w-3" />}
          isDisabled={!overrides.data || !models.data}
          onPress={() => setAdding(true)}
        >
          Add override
        </Button>
      }
    >
      {overrides.isLoading || models.isLoading ? (
        <ResourceRowSkeleton count={2} />
      ) : failed ? (
        <ResourceRowError
          message={`Couldn't read the overrides. ${failed.error?.message ?? ""}`.trim()}
          onRetry={() => {
            void overrides.refetch();
            void models.refetch();
          }}
        />
      ) : rows.length === 0 ? (
        <ResourceRowEmpty message="No override: every space and person runs on the pod default." />
      ) : (
        <div className="-mx-3 divide-y divide-foreground/[0.05]">
          {rows.map((row) => (
            <ResourceRow
              key={row.key}
              Icon={ICONS[row.kind]}
              primary={row.title}
              secondary={
                row.kind === "space" ? (
                  <>
                    {row.model}
                    {" · "}
                    <Link
                      href={`/workspaces/${encodeURIComponent(row.workspaceId)}`}
                      className="inline-flex items-center gap-0.5 font-medium text-primary underline-offset-2 hover:underline"
                    >
                      Open space
                      <ArrowUpRight className="h-3 w-3" aria-hidden />
                    </Link>
                  </>
                ) : (
                  row.model
                )
              }
              status={
                row.missing
                  ? { kind: "stale", label: "Not offered: next level runs" }
                  : undefined
              }
              actions={
                <Button
                  size="sm"
                  variant="light"
                  radius="md"
                  isDisabled={busy}
                  onPress={() => remove(row)}
                >
                  {row.kind === "agent" ? "Clear model" : "Remove"}
                </Button>
              }
            />
          ))}
        </div>
      )}
      {adding && overrides.data && models.data ? (
        <AddOverrideModal
          overrides={overrides.data}
          models={models.data}
          onClose={() => setAdding(false)}
        />
      ) : null}
    </SectionCard>
  );
}

function AddOverrideModal({
  overrides,
  models,
  onClose,
}: {
  overrides: OverridesLike;
  models: Parameters<typeof pickerOptions>[0];
  onClose: () => void;
}) {
  const utils = trpc.useUtils();
  const [kind, setKind] = useState<"person" | "space">("person");
  const [targetId, setTargetId] = useState<string | null>(null);
  const [modelId, setModelId] = useState<string | null>(null);
  const spaces = trpc.workspaces.adminListAll.useQuery(undefined, {
    enabled: kind === "space",
    staleTime: 60_000,
  });
  const people = trpc.system.listUsers.useQuery(
    { type: "human", limit: 200 },
    { enabled: kind === "person", staleTime: 60_000 }
  );
  const save = trpc.agentConfigs.setModelOverride.useMutation({
    onSuccess: () => {
      void utils.agentConfigs.modelOverrides.invalidate();
      addToast({ title: "Saved", color: "default" });
      onClose();
    },
    onError: (e) => {
      if (redirectToLoginIfUnauthorized(e)) return;
      addToast({
        title: "Couldn't save the override",
        description: readableError(e.message),
        color: "danger",
      });
    },
  });

  const list = kind === "space" ? spaces : people;
  const candidates =
    kind === "space"
      ? (spaces.data ?? []).map((w) => ({ id: w.id, label: w.name }))
      : (people.data?.users ?? []).map((u) => ({
          id: u.id,
          label: u.name || u.email,
        }));
  const targets = targetOptions(kind, candidates, overrides);

  return (
    <Modal isOpen onOpenChange={(o) => !o && onClose()} size="md">
      <ModalContent className="bg-background">
        <ModalHeader className="flex flex-col gap-0.5 px-5 pt-5 pb-2">
          <span className="text-[14px] font-medium text-foreground">
            Add override
          </span>
          <span className="text-[11.5px] text-foreground/65">
            The model this person's or this space's AI runs on. A person's model
            beats their space's.
          </span>
        </ModalHeader>
        <ModalBody className="flex flex-col gap-3 px-5 py-3">
          <Tabs
            aria-label="Who the model is for"
            size="sm"
            radius="md"
            selectedKey={kind}
            onSelectionChange={(k) => {
              setKind(k as "person" | "space");
              setTargetId(null);
            }}
          >
            <Tab key="person" title="A person" />
            <Tab key="space" title="A space" />
          </Tabs>
          {list.isError ? (
            <ResourceRowError
              message={`Couldn't read the ${kind === "space" ? "spaces" : "people"}. ${list.error.message}`}
              onRetry={() => void list.refetch()}
            />
          ) : (
            <Select
              label={kind === "space" ? "Space" : "Person"}
              size="sm"
              radius="md"
              variant="bordered"
              isLoading={list.isLoading}
              selectedKeys={targetId ? [targetId] : []}
              onSelectionChange={(keys) =>
                setTargetId(Array.from(keys as Set<string>)[0] ?? null)
              }
            >
              {targets.map((t) => (
                <SelectItem key={t.key}>{t.label}</SelectItem>
              ))}
            </Select>
          )}
          <Select
            label="Model"
            size="sm"
            radius="md"
            variant="bordered"
            description="Among the models apps can choose"
            selectedKeys={modelId ? [modelId] : []}
            onSelectionChange={(keys) =>
              setModelId(Array.from(keys as Set<string>)[0] ?? null)
            }
          >
            {pickerOptions(models, null).map((o) => (
              <SelectItem key={o.key}>{o.label}</SelectItem>
            ))}
          </Select>
        </ModalBody>
        <ModalFooter className="flex justify-end gap-2 px-5 pb-5 pt-2">
          <Button
            size="sm"
            variant="light"
            radius="md"
            onPress={onClose}
            isDisabled={save.isPending}
          >
            Cancel
          </Button>
          <Button
            size="sm"
            color="primary"
            radius="md"
            isLoading={save.isPending}
            isDisabled={!targetId || !modelId}
            onPress={() =>
              targetId &&
              modelId &&
              save.mutate({
                target:
                  kind === "space"
                    ? { kind: "space", workspaceId: targetId }
                    : { kind: "person", userId: targetId },
                modelId,
              })
            }
          >
            Save
          </Button>
        </ModalFooter>
      </ModalContent>
    </Modal>
  );
}
