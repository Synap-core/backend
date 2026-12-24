"use client";

/**
 * THE "waiting" band at the top of a page: what waits on the person, and the
 * one door to decide it. One look and one focus ring on every page.
 */

import { ArrowRight } from "lucide-react";
import Link from "next/link";
import { useT } from "../../../lib/i18n/locale-provider";
import { en, fr } from "./copy";

const CATALOGS = { en, fr };

export function WaitingBand({
  href,
  title,
  line,
}: {
  href: string;
  /** How much waits ("2 app requests waiting"). */
  title: string;
  /** Under it, what it is. */
  line?: string | null;
}) {
  const t = useT(CATALOGS);
  return (
    <Link
      href={href}
      className="flex min-h-10 items-center justify-between gap-3 rounded-lg bg-status-stale/10 px-3 py-2 text-[12.5px] text-foreground ring-1 ring-inset ring-status-stale/30 transition-colors hover:bg-status-stale/15 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
    >
      <span className="min-w-0">
        <span className="font-medium">{title}</span>
        {line ? <span className="block text-foreground/65">{line}</span> : null}
      </span>
      <span className="inline-flex shrink-0 items-center gap-1 font-medium">
        {t("waiting.review")}
        <ArrowRight aria-hidden className="h-3.5 w-3.5" />
      </span>
    </Link>
  );
}
