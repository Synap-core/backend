"use client";

/**
 * "Refused lately" (design 8a6437cb, variant 2A, Access P3): at the TOP of
 * AccessPanel, what the holder's keys were refused in the last two weeks and
 * still lack (`access.refused`; a device reads its computer's keys).
 *
 *  - One row per level a refusal tried ("Tried to see agents and tools"),
 *    with how often and when (`refusedRowsView`). Each row is a door to its
 *    request's Review page.
 *  - Allow (the remedy beside the problem) when the key has an open request:
 *    the whole request, exactly what it asks. When the pod holds it back
 *    (its computer's limit must rise), nothing changed and the row offers
 *    Review instead, where the page says so first. No request → no Allow.
 *  - No refusal → no section. A failed read is a small line with Retry,
 *    never an empty section, and never hides the rest of the panel.
 */

import { Button } from "@heroui/react";
import { AlertTriangle } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { useConsoleLocale, useT } from "../../../lib/i18n/locale-provider";
import { trpc } from "../../../lib/trpc";
import type { HolderRef } from "./access-summary";
import { ACCESS_CATALOGS } from "./copy";
import {
  refusedRowsView,
  type RefusedLatelyLike,
  type RefusedRowView,
} from "./request-view";
import { useAllowRequestFromRow } from "./use-allow-request";

/** A row's verb: compact, beside the line it acts on. */
const ROW_VERB = "h-7 min-w-0 px-2.5 text-[12px]";

/** The holder's refusals, cached like its reading (one read per page). */
export function useRefusedLately(holder: HolderRef) {
  return trpc.access.refused.useQuery(
    { holder },
    { staleTime: 60_000, retry: false }
  );
}

export function RefusedLately({
  read,
}: {
  read: ReturnType<typeof useRefusedLately>;
}) {
  const t = useT(ACCESS_CATALOGS);
  const locale = useConsoleLocale();
  if (read.isLoading) return null;
  if (read.error || !read.data) {
    // Not the viewer's to read: the panel says so on its own (it is absent).
    if (read.error?.data?.code === "NOT_FOUND") return null;
    return (
      <div
        role="alert"
        className="flex flex-wrap items-center gap-2 text-[12px] text-status-down"
      >
        <span>{t("access.panel.refused.loadFailed")}</span>
        <Button
          size="sm"
          variant="light"
          radius="md"
          className={ROW_VERB}
          onPress={() => void read.refetch()}
        >
          {t("access.panel.retry")}
        </Button>
      </div>
    );
  }
  const rows = refusedRowsView(
    t,
    read.data as readonly RefusedLatelyLike[],
    locale
  );
  if (rows.length === 0) return null;
  return (
    <section
      aria-labelledby="access-refused-lately"
      className="flex flex-col gap-1 rounded-lg px-3 py-2 ring-1 ring-inset ring-warning/30"
    >
      <h4
        id="access-refused-lately"
        className="text-[12px] font-medium text-foreground"
      >
        {t("access.panel.refused.title")}
      </h4>
      <ul className="flex flex-col divide-y divide-foreground/[0.05]">
        {rows.map((row) => (
          <RefusedRow key={row.key} row={row} />
        ))}
      </ul>
    </section>
  );
}

function RefusedRow({ row }: { row: RefusedRowView }) {
  const t = useT(ACCESS_CATALOGS);
  const { allow, busyId } = useAllowRequestFromRow();
  // The pod held this Allow back: the page must say more first.
  const [needsReview, setNeedsReview] = useState(false);
  const sentence = row.href ? (
    <Link
      href={row.href}
      className="rounded-sm text-foreground hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
    >
      {row.sentence}
    </Link>
  ) : (
    <span className="text-foreground">{row.sentence}</span>
  );
  return (
    <li
      className="flex flex-wrap items-center gap-x-3 gap-y-1 py-1.5"
      data-level={row.level}
    >
      <AlertTriangle
        aria-hidden
        className="h-3.5 w-3.5 shrink-0 text-warning"
        strokeWidth={1.75}
      />
      <span className="min-w-0 flex-1 text-[12.5px]">{sentence}</span>
      <span className="text-[11.5px] text-foreground/65">{row.meta}</span>
      {row.canAllow && row.requestId && row.href ? (
        needsReview ? (
          <Button
            as={Link}
            href={row.href}
            size="sm"
            variant="flat"
            radius="md"
            className={ROW_VERB}
          >
            {t("access.panel.refused.review")}
          </Button>
        ) : (
          <Button
            size="sm"
            variant="flat"
            color="primary"
            radius="md"
            className={ROW_VERB}
            isLoading={busyId === row.requestId}
            aria-label={t("access.request.allowOne", { title: row.sentence })}
            onPress={async () => {
              const out = await allow(row.requestId!, {
                proposed: t("access.panel.refused.sent"),
              });
              if (out === "review") setNeedsReview(true);
            }}
          >
            {t("access.panel.refused.allow")}
          </Button>
        )
      ) : null}
    </li>
  );
}
