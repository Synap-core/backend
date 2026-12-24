"use client";

/**
 * History's own error boundary: a page that broke while drawing stays inside
 * the console (its nav kept) and says what failed, with Retry (Next's
 * `retry`: re-fetch and re-render), instead of the app-wide "This page
 * couldn't load".
 */

import { useT } from "../../../lib/i18n/locale-provider";
import { PageHeader, PageShell } from "../components/page-header";
import { ResourceRowError } from "../components/resource-row";
import { en, fr } from "./_lib/copy";

const CATALOGS = { en, fr };

export default function HistoryError({
  retry,
}: {
  error: Error & { digest?: string };
  retry: () => void;
}) {
  const t = useT(CATALOGS);
  return (
    <PageShell>
      <PageHeader title={t("title")} description={t("description")} />
      <ResourceRowError message={t("failed")} onRetry={() => retry()} />
    </PageShell>
  );
}
