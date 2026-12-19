"use client";

/**
 * Pod health's "The old check of paused work" (W-off, founder decision F3;
 * plan ee2121e6 D): the pod setting `holdResumeEvaluation`, the owner's ask
 * to switch hold-resume's evaluation off now that Waits resume every paused
 * thing bound to one. Read through `podHealth.holdResumeEvaluation`, written
 * through `podHealth.setHoldResumeEvaluation` (a signed-in pod admin person
 * only, never a key or an agent).
 *
 * Asking `off` is not being off: the worker switches it off only once
 * `work.holds_without_wait` read 0 every day for the clean window. The row
 * shows the ask on its switch and, when off was asked, the pod's own
 * judgement (`reason`, the worker's words); this page reads no count of its
 * own, so it never draws one. `HoldResumeView` answers each state from
 * props; the read and the write live in `HoldResumeCard`.
 */

import { Switch, addToast } from "@heroui/react";
import { DURATIONS } from "@synap-core/types/time";
import { TRPCClientError } from "@trpc/client";
import { useEffect } from "react";
import { redirectToLoginIfUnauthorized } from "../../../../lib/auth-redirect";
import { useT } from "../../../../lib/i18n/locale-provider";
import { trpc } from "../../../../lib/trpc";
import {
  ResourceRowError,
  ResourceRowSkeleton,
} from "../../components/resource-row";
import { SectionCard } from "../../components/section-card";
import { HEALTH_CATALOGS } from "./copy";

export type HoldResumeChoice = "on" | "off";

export type HoldResumeState =
  | { kind: "loading" }
  | { kind: "failed"; onRetry: () => void }
  | {
      kind: "ready";
      /** What the pod setting asks. */
      asked: HoldResumeChoice;
      /** Whether the evaluation IS off (the ask AND the clean window). */
      off: boolean;
      /** The worker's own reason. */
      reason: string;
      pending: boolean;
      onChoose: (choice: HoldResumeChoice) => void;
    };

export function HoldResumeView({ state }: { state: HoldResumeState }) {
  const t = useT(HEALTH_CATALOGS);
  let body;
  if (state.kind === "loading") {
    body = <ResourceRowSkeleton count={1} />;
  } else if (state.kind === "failed") {
    body = (
      <ResourceRowError
        message={t("holdResume.failed")}
        onRetry={state.onRetry}
      />
    );
  } else {
    const status =
      state.asked === "on"
        ? t("holdResume.on")
        : state.off
          ? t("holdResume.off")
          : t("holdResume.asked");
    body = (
      <div className="flex flex-col gap-1">
        <div className="flex min-h-12 items-center gap-3">
          <span className="min-w-0 flex-1 text-[13px] text-foreground/80">
            {status}
          </span>
          <Switch
            size="sm"
            isSelected={state.asked === "on"}
            isDisabled={state.pending}
            onValueChange={(next) => state.onChoose(next ? "on" : "off")}
            aria-label={t("holdResume.aria")}
          />
        </div>
        {state.asked === "off" && (
          <p className="text-[12px] text-foreground/65">
            {t("holdResume.why", { reason: state.reason })}
          </p>
        )}
      </div>
    );
  }
  return (
    <SectionCard
      title={t("holdResume.title")}
      hint={t("holdResume.hint", { days: DURATIONS.holdResumeOffClean.days })}
    >
      <div data-testid="hold-resume">{body}</div>
    </SectionCard>
  );
}

export function HoldResumeCard() {
  const t = useT(HEALTH_CATALOGS);
  const utils = trpc.useUtils();
  const read = trpc.podHealth.holdResumeEvaluation.useQuery(undefined, {
    staleTime: 30_000,
    retry: false,
  });
  useEffect(() => {
    if (read.error) redirectToLoginIfUnauthorized(read.error);
  }, [read.error]);
  const set = trpc.podHealth.setHoldResumeEvaluation.useMutation({
    onSuccess: (res) => {
      void utils.podHealth.holdResumeEvaluation.invalidate();
      addToast({
        title:
          res.asked === "off"
            ? t("holdResume.switchedOff")
            : t("holdResume.switchedOn"),
        color: "success",
      });
    },
    onError: (err) => {
      if (err instanceof TRPCClientError && redirectToLoginIfUnauthorized(err))
        return;
      addToast({
        title: t("holdResume.notChanged"),
        description: err.message,
        color: "danger",
      });
    },
  });

  const state: HoldResumeState = read.isError
    ? { kind: "failed", onRetry: () => void read.refetch() }
    : !read.data
      ? { kind: "loading" }
      : {
          kind: "ready",
          asked: read.data.asked,
          off: read.data.off,
          reason: read.data.reason,
          pending: set.isPending,
          onChoose: (choice) => set.mutate({ choice }),
        };
  return <HoldResumeView state={state} />;
}
