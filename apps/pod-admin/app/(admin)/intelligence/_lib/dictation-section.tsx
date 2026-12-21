"use client";

/**
 * Dictation, a section of Models: whether the pod's input can write down
 * speech (`GET /api/media/transcribe`, read through `useVoiceDoor`, the
 * input's own read), and when it cannot, the input's setup door
 * (`VoiceSetupPopover`): the engines this viewer can reach, each with where
 * the audio goes.
 *
 * Below it, the pod's dictation engines (WP6 S1), from the SAME read, in the
 * pod's order: each with its state, the one in use marked, where its audio
 * goes; a pod admin moves them up and down and switches cloud engines off
 * (`transcription.setSettings`). Dictation does not follow the order or the
 * switch yet (routing is the next slice), and the section says so.
 */

import { addToast, Button, Switch } from "@heroui/react";
import { useQueryClient } from "@tanstack/react-query";
import {
  applyTranscriptionSettings,
  moveEngine,
  type DictationEngine,
} from "@synap-core/types/dictation";
import {
  ArrowDown,
  ArrowUp,
  Cloud,
  Laptop,
  Server,
  Smartphone,
  type LucideIcon,
} from "lucide-react";
import Link from "next/link";

import { readableError } from "../../../../lib/format";
import { useT } from "../../../../lib/i18n/locale-provider";
import { trpc } from "../../../../lib/trpc";
import {
  useVoiceDoor,
  VOICE_DOOR_QUERY_KEY,
} from "../../../_lib/command-bar/voice-door";
import type { VoiceDoorStatus } from "../../../_lib/command-bar/voice-model";
import { VoiceSetupPopover } from "../../../_lib/command-bar/voice-setup";
import { VOICE_SETUP_CATALOGS } from "../../../_lib/command-bar/voice-setup-copy";
import { ResourceRowError } from "../../components/resource-row";
import { SectionCard } from "../../components/section-card";
import { StatusPill, type StatusKind } from "../../components/status-pill";

type Say = (key: string, vars?: Record<string, string>) => string;

const WHERE_ICON: Record<DictationEngine["where"], LucideIcon> = {
  cloud: Cloud,
  computer: Laptop,
  pod: Server,
  device: Smartphone,
};

const STATE_KIND: Record<DictationEngine["state"], StatusKind> = {
  ready: "healthy",
  "not-ready": "stale",
  "not-used-yet": "unknown",
};

/** Omitted in a browser that cannot record: the pod is not asked there. */
export function DictationSection() {
  const t = useT(VOICE_SETUP_CATALOGS);
  const say = t as Say;
  const queryClient = useQueryClient();
  const utils = trpc.useUtils();
  const door = useVoiceDoor();
  const settings = trpc.transcription.settings.useQuery(undefined, {
    staleTime: 60_000,
  });
  const save = trpc.transcription.setSettings.useMutation({
    onSuccess: (next) => {
      utils.transcription.settings.setData(undefined, next);
      // The engines are the same read's: re-apply the new order and switch
      // to them here, rather than ask the AI service again.
      queryClient.setQueryData<VoiceDoorStatus>(VOICE_DOOR_QUERY_KEY, (old) =>
        old?.state === "answered" && old.engines
          ? { ...old, engines: applyTranscriptionSettings(old.engines, next) }
          : old
      );
    },
    onError: (err, input) => {
      addToast({
        title: input.order ? t("engines.saveFailed") : t("cloud.saveFailed"),
        description: readableError(err.message),
        color: "danger",
      });
    },
  });
  if (!door.records) return null;
  const status = door.status;
  const ready = status.state === "answered" && status.available;
  const canManage = settings.data?.canManage === true;
  return (
    <SectionCard
      title={t("card.title")}
      hint={t("card.hint")}
      actions={
        status.state !== "answered" ? null : ready ? (
          <StatusPill kind="healthy" label={t("card.ready")} />
        ) : (
          <span className="flex items-center gap-2">
            <StatusPill kind="stale" label={t("card.notSetUp")} />
            <VoiceSetupPopover variant="button" />
          </span>
        )
      }
    >
      {status.state === "loading" ? (
        <div className="h-10 rounded-medium bg-foreground/[0.05] shimmer-pulse" />
      ) : status.state === "failed" ? (
        <ResourceRowError
          message={t("card.failed")}
          onRetry={() =>
            void queryClient.invalidateQueries({
              queryKey: VOICE_DOOR_QUERY_KEY,
            })
          }
        />
      ) : (
        <div className="flex flex-col gap-3">
          <p className="text-[13px] text-foreground/80">
            {t(ready ? "card.readyLine" : "card.notSetUpLine")}
          </p>
          {!status.engines ? (
            <ResourceRowError
              compact
              message={t("engines.failed")}
              onRetry={() =>
                void queryClient.invalidateQueries({
                  queryKey: VOICE_DOOR_QUERY_KEY,
                })
              }
            />
          ) : status.engines.length > 0 ? (
            <>
              <ol
                aria-label={t("engines.label")}
                className="flex flex-col divide-y divide-foreground/[0.05] rounded-medium ring-1 ring-inset ring-foreground/10"
              >
                {status.engines.map((engine, i, all) => (
                  <EngineRow
                    key={engine.id}
                    engine={engine}
                    inUse={engine.id === status.defaultEngineId}
                    say={say}
                    move={
                      canManage
                        ? {
                            busy: save.isPending,
                            first: i === 0,
                            last: i === all.length - 1,
                            by: (by) =>
                              save.mutate({
                                order: moveEngine(
                                  all.map((e) => e.id),
                                  i,
                                  by
                                ),
                              }),
                          }
                        : null
                    }
                  />
                ))}
              </ol>
              {settings.data ? (
                <div className="flex items-center justify-between gap-3 px-1">
                  <div className="flex flex-col gap-0.5">
                    <span className="text-[12.5px] font-medium text-foreground">
                      {t("cloud.label")}
                    </span>
                    <span className="text-[11.5px] text-foreground/65">
                      {t("cloud.hint")}
                    </span>
                  </div>
                  <Switch
                    size="sm"
                    aria-label={t("cloud.label")}
                    isSelected={settings.data.allowCloud}
                    isDisabled={!canManage || save.isPending}
                    onValueChange={(allowCloud) => save.mutate({ allowCloud })}
                  />
                </div>
              ) : null}
              <p className="px-1 text-[11.5px] leading-snug text-foreground/65">
                {t("engines.notRouted")}
              </p>
            </>
          ) : null}
        </div>
      )}
    </SectionCard>
  );
}

/**
 * One engine: what it is (a door to where it is set up), its state as a
 * mark, the one in use marked, why it is not ready, where its audio goes.
 */
function EngineRow({
  engine,
  inUse,
  say,
  move,
}: {
  engine: DictationEngine;
  inUse: boolean;
  say: Say;
  move: {
    busy: boolean;
    first: boolean;
    last: boolean;
    by: (by: -1 | 1) => void;
  } | null;
}) {
  const Icon = WHERE_ICON[engine.where];
  const computer = engine.computer?.name ?? engine.label;
  const privacy =
    engine.where === "computer"
      ? say("privacy.computer")
      : say("privacy.cloud", { name: engine.label });
  return (
    <li
      className="flex items-start gap-3 px-3 py-2.5"
      data-dictation-engine={engine.id}
    >
      <Icon
        className="mt-0.5 h-4 w-4 shrink-0 text-foreground/40"
        strokeWidth={2}
        aria-hidden
      />
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <span className="flex flex-wrap items-center gap-2">
          {engine.setupHref ? (
            <Link
              href={engine.setupHref}
              className="text-[13px] font-medium text-foreground hover:underline"
            >
              {engine.label}
            </Link>
          ) : (
            <span className="text-[13px] font-medium text-foreground">
              {engine.label}
            </span>
          )}
          <StatusPill
            kind={STATE_KIND[engine.state]}
            label={say(`engines.state.${engine.state}`)}
          />
          {inUse ? (
            <StatusPill kind="healthy" label={say("engines.inUse")} />
          ) : null}
        </span>
        {engine.reason ? (
          <span className="text-[12px] text-foreground/80">
            {say(`engines.reason.${engine.reason}`, { computer })}
          </span>
        ) : null}
        <span className="text-[11.5px] leading-snug text-foreground/65">
          {privacy}
        </span>
        {engine.privacy.allowedByPolicy ? null : (
          <span className="text-[11.5px] leading-snug text-status-down">
            {say("engines.cloudOff")}
          </span>
        )}
      </div>
      {move ? (
        <span className="flex shrink-0 items-center gap-0.5">
          <Button
            isIconOnly
            size="sm"
            variant="light"
            radius="md"
            aria-label={say("engines.up", { name: engine.label })}
            isDisabled={move.first || move.busy}
            onPress={() => move.by(-1)}
          >
            <ArrowUp className="h-3.5 w-3.5" aria-hidden />
          </Button>
          <Button
            isIconOnly
            size="sm"
            variant="light"
            radius="md"
            aria-label={say("engines.down", { name: engine.label })}
            isDisabled={move.last || move.busy}
            onPress={() => move.by(1)}
          >
            <ArrowDown className="h-3.5 w-3.5" aria-hidden />
          </Button>
        </span>
      ) : null}
    </li>
  );
}
