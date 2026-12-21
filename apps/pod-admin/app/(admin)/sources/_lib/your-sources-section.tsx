"use client";

/**
 * "Your sources" on the Sources list: one row per connection of the caller's
 * that brings records in (a row of `connectors.syncStatus`, which lists only
 * the caller's own), each a door to its Source page. The doors behind that
 * page (rules, feed) are the owner's, so another member's connection is not
 * listed here.
 */

import { useRouter } from "next/navigation";
import { useEffect } from "react";
import { Plug } from "lucide-react";
import {
  resolveObjectNounPlural,
  resolveStatusLabel,
} from "@synap-core/types/vocabulary";
import { trpc } from "../../../../lib/trpc";
import { redirectToLoginIfUnauthorized } from "../../../../lib/auth-redirect";
import { useT } from "../../../../lib/i18n/locale-provider";
import {
  ResourceRow,
  ResourceRowEmpty,
  ResourceRowError,
  ResourceRowSkeleton,
} from "../../components/resource-row";
import { SectionCard } from "../../components/section-card";
import { SOURCE_CATALOGS } from "./source-copy";
import { sourceConnections, sourceState } from "./source-page-model";
import { remedyShort } from "./source-page";

export function YourSourcesSection() {
  const t = useT(SOURCE_CATALOGS);
  const router = useRouter();
  const status = trpc.connectors.syncStatus.useQuery(undefined, {
    staleTime: 30_000,
    retry: false,
  });

  useEffect(() => {
    if (status.isError) redirectToLoginIfUnauthorized(status.error);
  }, [status.isError, status.error]);

  const sources = status.data ? sourceConnections(status.data) : [];

  return (
    <SectionCard
      title={t("list.title")}
      hint={t("list.hint")}
      count={status.data ? sources.length : null}
    >
      {status.isLoading ? (
        <ResourceRowSkeleton count={2} />
      ) : status.isError ? (
        <ResourceRowError
          message={t("list.failed")}
          onRetry={() => void status.refetch()}
        />
      ) : sources.length === 0 ? (
        <ResourceRowEmpty message={t("list.empty")} />
      ) : (
        <div className="-mx-2 divide-y divide-foreground/[0.05]">
          {sources.map((source) => {
            // The list never offers to choose rules: that is the page's move.
            const state = sourceState(source.rows, { rulesOffered: false });
            return (
              <ResourceRow
                key={source.connectionId}
                Icon={Plug}
                primary={source.sourceName}
                // A failing source says what to do about it; else what it brings.
                secondary={
                  state.failure
                    ? remedyShort(state.failure.remedy, t, source.sourceName)
                    : source.kinds
                        .map((k) => resolveObjectNounPlural(k))
                        .join(" · ")
                }
                status={{
                  kind: state.tone,
                  label: resolveStatusLabel(state.phase),
                }}
                onSelect={() =>
                  router.push(
                    `/sources/${encodeURIComponent(source.connectionId)}`
                  )
                }
              />
            );
          })}
        </div>
      )}
    </SectionCard>
  );
}
