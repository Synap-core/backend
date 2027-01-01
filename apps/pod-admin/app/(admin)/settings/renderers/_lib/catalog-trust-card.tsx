"use client";

/**
 * Settings › Renderers › Signature: the trust mark of Synap's catalog
 * (`catalog-trust.ts`). Its own read: a failed read is an error with Retry,
 * a pod that refuses it (not a pod admin) or lists no official row omits
 * the card.
 */
import { ShieldCheck } from "lucide-react";
import { trpc } from "../../../../../lib/trpc";
import { useT } from "../../../../../lib/i18n/locale-provider";
import { SectionCard } from "../../../components/section-card";
import {
  ResourceRow,
  ResourceRowError,
  ResourceRowSkeleton,
} from "../../../components/resource-row";
import {
  catalogTrustView,
  type CatalogTrustView,
} from "../../../display/renderers/_lib/catalog-trust";
import { en, fr } from "../../../display/renderers/_lib/copy";
import { isForbidden } from "../../../display/renderers/_lib/renderers-model";

const CATALOGS = { en, fr };

export type CatalogTrustState =
  | { kind: "loading" }
  | { kind: "failed"; onRetry: () => void }
  | { kind: "ready"; view: CatalogTrustView };

export function CatalogTrustCard() {
  const sources = trpc.marketplace.sources.list.useQuery(undefined, {
    retry: false,
    staleTime: 60_000,
  });
  if (isForbidden(sources.error)) return null;
  const view = sources.data ? catalogTrustView(sources.data) : null;
  if (sources.data && !view) return null;
  const state: CatalogTrustState = sources.isLoading
    ? { kind: "loading" }
    : sources.isError || !view
      ? { kind: "failed", onRetry: () => void sources.refetch() }
      : { kind: "ready", view };
  return <CatalogTrustBody state={state} />;
}

/** The card in each state it answers (rendered by the tests as-is). */
export function CatalogTrustBody({ state }: { state: CatalogTrustState }) {
  const t = useT(CATALOGS);
  return (
    <SectionCard title={t("trust.title")} hint={t("trust.hint")}>
      {state.kind === "loading" ? (
        <div aria-busy="true">
          <ResourceRowSkeleton count={1} />
        </div>
      ) : state.kind === "failed" ? (
        <ResourceRowError
          message={t("trust.read.failed")}
          onRetry={state.onRetry}
        />
      ) : (
        <ResourceRow
          Icon={ShieldCheck}
          primary={t("trust.name")}
          secondary={
            !state.view.line
              ? undefined
              : "text" in state.view.line
                ? state.view.line.text
                : t("trust.signed.line", {
                    fingerprint: state.view.line.fingerprint,
                  })
          }
          status={
            state.view.mark
              ? { kind: state.view.mark.kind, label: t(state.view.mark.label) }
              : undefined
          }
          wrap
        />
      )}
    </SectionCard>
  );
}
