"use client";

/**
 * "Tools offered to your team", a section of Sources for a pod owner or
 * admin: one switch per tool the pod can connect (`connectors.providers`),
 * stored as the pod's one list (`connectors.teamTools` / `setTeamTools`).
 * The server decides what a member may start and sees; this only draws the
 * choice. A pod that never chose offers every tool.
 */

import { addToast, Button, Switch } from "@heroui/react";
import { readableError } from "../../../../lib/format";
import { useT } from "../../../../lib/i18n/locale-provider";
import { trpc } from "../../../../lib/trpc";
import {
  ResourceRowEmpty,
  ResourceRowError,
  ResourceRowSkeleton,
} from "../../components/resource-row";
import { SectionCard } from "../../components/section-card";
import { isToolOffered, nextOffered } from "./team-tools-model";
import { TEAM_TOOLS_CATALOGS } from "./team-tools-copy";

export function TeamToolsSection() {
  const t = useT(TEAM_TOOLS_CATALOGS);
  const utils = trpc.useUtils();
  const providers = trpc.connectors.providers.useQuery(undefined, {
    staleTime: 60_000,
    retry: false,
  });
  const setting = trpc.connectors.teamTools.useQuery(undefined, {
    staleTime: 60_000,
    retry: false,
  });
  const save = trpc.connectors.setTeamTools.useMutation({
    onSuccess: (next) => {
      utils.connectors.teamTools.setData(undefined, next);
      // What a member is shown follows the setting: read it again.
      void utils.connectors.providers.invalidate();
      void utils.connectors.intakeOffers.invalidate();
    },
    onError: (err) =>
      addToast({
        title: t("team.saveFailed"),
        description: readableError(err.message),
        color: "danger",
      }),
  });

  const list = providers.data?.providers ?? [];
  const ids = list.map((p) => p.id);
  const state = setting.data;
  const failed = providers.isError || setting.isError;
  const offeredCount = state
    ? list.filter((p) => isToolOffered(state, p.id)).length
    : 0;

  return (
    <SectionCard
      title={t("team.title")}
      hint={t("team.hint")}
      actions={
        state?.restricted ? (
          <Button
            size="sm"
            variant="flat"
            radius="md"
            isDisabled={save.isPending}
            onPress={() => save.mutate({ offered: null })}
          >
            {t("team.offerAll")}
          </Button>
        ) : null
      }
    >
      {providers.isLoading || setting.isLoading ? (
        <ResourceRowSkeleton count={2} />
      ) : failed ? (
        <ResourceRowError
          message={t("team.failed")}
          onRetry={() => {
            void providers.refetch();
            void setting.refetch();
          }}
        />
      ) : list.length === 0 || !state ? (
        <ResourceRowEmpty message={t("team.empty")} />
      ) : (
        <div className="flex flex-col gap-3">
          <p className="type-meta text-foreground/65">
            {state.restricted
              ? t("team.someOffered", {
                  n: String(offeredCount),
                  total: String(list.length),
                })
              : t("team.allOffered")}
          </p>
          <ul className="divide-y divide-foreground/[0.05] rounded-lg bg-foreground/[0.02] ring-1 ring-inset ring-foreground/10">
            {list.map((p) => (
              <li
                key={p.id}
                className="flex items-center justify-between gap-3 px-3 py-2.5"
              >
                <span className="type-meta font-medium text-foreground">
                  {p.sourceName}
                </span>
                <Switch
                  size="sm"
                  aria-label={t("team.toolLabel", { name: p.sourceName })}
                  isSelected={isToolOffered(state, p.id)}
                  isDisabled={save.isPending}
                  onValueChange={(on) =>
                    save.mutate({
                      offered: nextOffered(state, ids, p.id, on),
                    })
                  }
                />
              </li>
            ))}
          </ul>
        </div>
      )}
    </SectionCard>
  );
}
