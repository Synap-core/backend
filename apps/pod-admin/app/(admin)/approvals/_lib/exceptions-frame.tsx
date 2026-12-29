"use client";

/**
 * Exceptions' header and its three tabs (founder, 10–11 Dec 2026: today's
 * Approvals, Limits and Calibration as tabs; preview `pm-exceptions`,
 * `pm-exc-limits`, `pm-exc-calib`). Each tab is its own address (the list
 * `/approvals`, `/approvals/limits`, `/approvals/calibration`), so a link to
 * one keeps landing on it; the strip is navigation between them, the
 * current one marked `aria-current="page"`.
 */

import Link from "next/link";
import type { ReactNode } from "react";
import { APPROVALS_TITLE } from "@synap-core/types/governance-rules";
import { navHref } from "../../../../lib/console-nav";
import { useT } from "../../../../lib/i18n/locale-provider";
import { PageHeader } from "../../components/page-header";
import { en, fr } from "./copy";
import { useSettingsTitle } from "../../components/use-settings-title";

const CATALOGS = { en, fr };

export type ExceptionsTab = "approvals" | "limits" | "calibration";

/** The tabs, in order: the list, then its two tuning pages. */
export function exceptionsTabs(words: { limits: string; calibration: string }) {
  return [
    {
      key: "approvals" as const,
      href: navHref("approvals"),
      label: APPROVALS_TITLE,
    },
    {
      key: "limits" as const,
      href: navHref("writeLimits"),
      label: words.limits,
    },
    {
      key: "calibration" as const,
      href: navHref("calibration"),
      label: words.calibration,
    },
  ];
}

export function ExceptionsHeader({
  tab,
  actions,
}: {
  tab: ExceptionsTab;
  actions?: ReactNode;
}) {
  const settingsTitle = useSettingsTitle("exceptions");
  const t = useT(CATALOGS);
  return (
    <>
      <PageHeader title={settingsTitle} description={t("description")} />
      <nav
        aria-label={t("tabs.label")}
        className="mb-5 flex items-end justify-between gap-3 border-b border-foreground/[0.06]"
      >
        <ul className="flex min-w-0 gap-4 overflow-x-auto">
          {exceptionsTabs({
            limits: t("tabs.limits"),
            calibration: t("tabs.calibration"),
          }).map((x) => (
            <li key={x.key}>
              <Link
                href={x.href}
                aria-current={x.key === tab ? "page" : undefined}
                className={[
                  "-mb-px flex h-10 items-center border-b-2 px-1 type-meta font-medium transition-colors",
                  x.key === tab
                    ? "border-primary text-foreground"
                    : "border-transparent text-foreground/65 hover:text-foreground",
                ].join(" ")}
              >
                {x.label}
              </Link>
            </li>
          ))}
        </ul>
        {actions ? (
          <div className="flex shrink-0 items-center gap-2 pb-1.5">
            {actions}
          </div>
        ) : null}
      </nav>
    </>
  );
}
