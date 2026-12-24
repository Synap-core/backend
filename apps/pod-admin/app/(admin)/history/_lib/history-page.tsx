"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useT } from "../../../../lib/i18n/locale-provider";
import { isUuid } from "../../../../lib/format";
import { PageHeader, PageShell } from "../../components/page-header";
import { en, fr } from "./copy";
import { HistoryList } from "./history-list";
import { ObjectHistory } from "./object-history";

const CATALOGS = { en, fr };

export function HistoryPage() {
  const t = useT(CATALOGS);
  const entity = useSearchParams().get("entity");
  // One record's changes (its history line's "Show all"); a malformed id
  // reads the whole history rather than a list the pod would refuse.
  const subject =
    entity && isUuid(entity) ? { kind: "entity" as const, id: entity } : null;
  return (
    <PageShell>
      <PageHeader title={t("title")} description={t("description")} />
      {subject && (
        <p
          data-history-narrowed=""
          className="flex flex-wrap items-baseline gap-x-2 text-[12.5px] text-foreground/70"
        >
          <span>{t("narrowed")}</span>
          <Link
            href={`/open/entity/${encodeURIComponent(subject.id)}`}
            className="rounded-sm text-foreground underline decoration-foreground/30 underline-offset-2 hover:decoration-foreground/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
          >
            {t("narrowedRecord")}
          </Link>
          <Link
            href="/history"
            className="rounded-sm text-foreground underline decoration-foreground/30 underline-offset-2 hover:decoration-foreground/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
          >
            {t("narrowedAll")}
          </Link>
        </p>
      )}
      {subject ? <ObjectHistory subject={subject} /> : <HistoryList />}
    </PageShell>
  );
}
