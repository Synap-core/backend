"use client";

/**
 * Pod health's "Needs-you projection": the pod setting `needsYouProjection`,
 * read through `podHealth.needsYouProjection` and written through
 * `podHealth.setNeedsYouProjection` (a signed-in pod admin person only). The
 * line under the switch is the projector's last comparison with today's read.
 */

import { Switch, addToast } from "@heroui/react";
import { formatDateTime } from "@synap-core/types/value-format";
import { TRPCClientError } from "@trpc/client";
import { useEffect } from "react";
import { redirectToLoginIfUnauthorized } from "../../../../lib/auth-redirect";
import { useConsoleLocale, useT } from "../../../../lib/i18n/locale-provider";
import { trpc } from "../../../../lib/trpc";
import {
  ResourceRowError,
  ResourceRowSkeleton,
} from "../../components/resource-row";
import { SectionCard } from "../../components/section-card";
import { HEALTH_CATALOGS } from "./copy";
import { personError } from "../../../_lib/person-error";

export function NeedsYouProjectionCard() {
  const t = useT(HEALTH_CATALOGS);
  const locale = useConsoleLocale();
  const utils = trpc.useUtils();
  const read = trpc.podHealth.needsYouProjection.useQuery(undefined, {
    staleTime: 30_000,
    retry: false,
  });
  useEffect(() => {
    if (read.error) redirectToLoginIfUnauthorized(read.error);
  }, [read.error]);
  const set = trpc.podHealth.setNeedsYouProjection.useMutation({
    onSuccess: () => void utils.podHealth.needsYouProjection.invalidate(),
    onError: (err) => {
      if (err instanceof TRPCClientError && redirectToLoginIfUnauthorized(err))
        return;
      addToast({
        title: t("needsYou.notChanged"),
        description: personError(err),
        color: "danger",
      });
    },
  });

  let body;
  if (read.isError) {
    body = (
      <ResourceRowError
        message={t("needsYou.failed")}
        onRetry={() => void read.refetch()}
      />
    );
  } else if (!read.data) {
    body = <ResourceRowSkeleton count={1} />;
  } else {
    const { enabled, lastRun } = read.data;
    body = (
      <div className="flex flex-col gap-1">
        <div className="flex min-h-12 items-center gap-3">
          <span className="min-w-0 flex-1 text-[13px] text-foreground/80">
            {t(enabled ? "needsYou.on" : "needsYou.off")}
          </span>
          <Switch
            size="sm"
            isSelected={enabled}
            isDisabled={set.isPending}
            onValueChange={(next) => set.mutate({ enabled: next })}
            aria-label={t("needsYou.title")}
          />
        </div>
        {lastRun && (
          <p className="text-[12px] text-foreground/65">
            {t("needsYou.lastRun", {
              time: formatDateTime(lastRun.at, Date.now(), { locale }),
              count: lastRun.differences,
            })}
          </p>
        )}
      </div>
    );
  }
  return (
    <SectionCard title={t("needsYou.title")} hint={t("needsYou.hint")}>
      <div data-testid="needs-you-projection">{body}</div>
    </SectionCard>
  );
}
