"use client";

/**
 * Dictation, a section of Models: whether the pod's input can write down
 * speech (`GET /api/media/transcribe`, read through `useVoiceDoor`, the
 * input's own read), and when it cannot, the input's setup door
 * (`VoiceSetupPopover`): the engines this viewer can reach, each with where
 * the audio goes.
 */

import { useQueryClient } from "@tanstack/react-query";
import { useT } from "../../../../lib/i18n/locale-provider";
import {
  useVoiceDoor,
  VOICE_DOOR_QUERY_KEY,
} from "../../../_lib/command-bar/voice-door";
import { VoiceSetupPopover } from "../../../_lib/command-bar/voice-setup";
import { VOICE_SETUP_CATALOGS } from "../../../_lib/command-bar/voice-setup-copy";
import { ResourceRowError } from "../../components/resource-row";
import { SectionCard } from "../../components/section-card";
import { StatusPill } from "../../components/status-pill";

/** Omitted in a browser that cannot record: the pod is not asked there. */
export function DictationSection() {
  const t = useT(VOICE_SETUP_CATALOGS);
  const queryClient = useQueryClient();
  const door = useVoiceDoor();
  if (!door.records) return null;
  const status = door.status;
  const ready = status.state === "answered" && status.available;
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
        <p className="text-[13px] text-foreground/80">
          {t(ready ? "card.readyLine" : "card.notSetUpLine")}
        </p>
      )}
    </SectionCard>
  );
}
