"use client";

/**
 * ONE page shared with this person by name. The pod sends the frozen copy
 * composed (`shares.openPage`), and it is drawn as a published page is
 * (`PublishedPageFrame`: the sandbox, no data bridge). Nothing here names the
 * page's document or the one it was made from.
 *
 * A share stopped while the page is open: the next read is a miss, and the
 * miss is drawn even though the last answer is still in memory.
 */

import { Button } from "@heroui/react";
import { ambientCatalogLocale } from "@synap-core/types/i18n";
import { formatAbsoluteDate } from "@synap-core/types/value-format";
import { trpc } from "../../../lib/trpc";
import { SynapLockup } from "../brand/synap-mark";
import { PublishedPageFrame } from "../public-copy/published-page-frame";
import { sharedPageT } from "./copy";

/** The pod's own "no" (an address that is no share id included), not a failure. */
const MISSES: ReadonlySet<string> = new Set(["NOT_FOUND", "BAD_REQUEST"]);

export function SharedPage({ shareId }: { shareId: string }) {
  const locale = ambientCatalogLocale();
  const t = sharedPageT(locale);
  const read = trpc.shares.openPage.useQuery(
    { shareId, locale },
    {
      gcTime: 0,
      retry: (count, err) => !MISSES.has(err.data?.code ?? "") && count < 2,
    }
  );
  const missing = MISSES.has(read.error?.data?.code ?? "");
  const shared = missing ? undefined : read.data;
  const title = shared?.title ?? t("untitled");
  const date = shared
    ? formatAbsoluteDate(shared.sharedAt, Date.now(), { locale })
    : "";

  return (
    <div className="min-h-dvh">
      <header className="flex h-12 items-center border-b border-foreground/[0.06] px-4">
        <SynapLockup />
      </header>
      <main className="mx-auto flex w-full max-w-5xl flex-col gap-4 px-4 py-8 sm:py-12">
        {shared ? (
          <article className="flex flex-col gap-4">
            <header className="flex flex-col gap-1.5">
              <h1 className="font-heading type-display font-medium leading-tight tracking-tight text-foreground">
                {title}
              </h1>
              <p className="type-meta text-foreground/65">
                {shared.sharedBy
                  ? t("sharedBy", { name: shared.sharedBy, date })
                  : t("sharedOn", { date })}
              </p>
              {shared.copy && (
                <p className="type-meta text-foreground/65">
                  {t(shared.copy.more ? "copy.first" : "copy.all", {
                    rows: shared.copy.rows,
                  })}
                </p>
              )}
            </header>
            <PublishedPageFrame page={shared.page} title={title} />
          </article>
        ) : read.isError ? (
          <section
            role={missing ? undefined : "alert"}
            className="flex flex-col gap-2"
          >
            <h1 className="font-heading type-title font-medium tracking-tight text-foreground">
              {t(missing ? "missing.title" : "failed.title")}
            </h1>
            <p className="type-row-title leading-relaxed text-foreground/70">
              {t(missing ? "missing.body" : "failed.body")}
            </p>
            {missing ? null : (
              <Button
                size="sm"
                variant="bordered"
                radius="md"
                className="self-start"
                onPress={() => void read.refetch()}
              >
                {t("retry")}
              </Button>
            )}
          </section>
        ) : (
          <div
            role="status"
            aria-busy="true"
            aria-label={t("loading")}
            className="flex flex-col gap-3"
          >
            <div className="h-6 w-2/3 rounded bg-foreground/[0.07] shimmer-pulse" />
            <div className="h-64 w-full rounded bg-foreground/[0.07] shimmer-pulse" />
          </div>
        )}
      </main>
    </div>
  );
}
