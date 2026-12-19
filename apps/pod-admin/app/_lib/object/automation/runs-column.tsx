"use client";

/**
 * How an automation is doing: the right of its Overview (founder, 18 Dec
 * 2026, decision proposal 010b4e32). It leads with the one thing to look at
 * (`runsSummary`: turned off, the latest run failed, fails often, quiet too
 * long, or all clear), then the latest failures, each a door to its run, then a door to
 * every run. A failed read says so with Try again; it never reads as "no runs".
 */

import { CircleAlert, CircleCheck, CircleDashed, XCircle } from "lucide-react";
import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { useMemo } from "react";
import { useT } from "../../../../lib/i18n/locale-provider";
import { formatRelative } from "../../../../lib/format";
import {
  ResourceRow,
  ResourceRowError,
  ResourceRowSkeleton,
} from "../../../(admin)/components/resource-row";
import { StatusPill } from "../../../(admin)/components/status-pill";
import { OBJECT_TAB_PARAM } from "../object-page";
import { CATALOGS } from "./copy";
import {
  failureReason,
  reasonWords,
  runsSummary,
  type RunRow,
  type RunsSubject,
} from "./runs-model";

export function RunsColumn({
  automation,
  runs,
  isLoading,
  error,
  onRetry,
  onOpenRun,
}: {
  automation: RunsSubject & { nextRunAt?: Date | string | null };
  runs: readonly RunRow[];
  isLoading: boolean;
  error: boolean;
  onRetry: () => void;
  /** Where a run opens (the console's run drawer); absent, rows are inert. */
  onOpenRun?: (run: RunRow) => void;
}) {
  const t = useT(CATALOGS);
  const pathname = usePathname();
  const search = useSearchParams();
  const runsHref = useMemo(() => {
    const params = new URLSearchParams(search?.toString() ?? "");
    params.set(OBJECT_TAB_PARAM, "runs");
    return `${pathname}?${params.toString()}`;
  }, [pathname, search]);

  const body = (() => {
    if (isLoading) return <ResourceRowSkeleton count={2} />;
    if (error) {
      return <ResourceRowError message={t("runs.failed")} onRetry={onRetry} />;
    }
    const summary = runsSummary(automation, runs, new Date());
    const { focus } = summary;
    const lead =
      focus.kind === "stopped"
        ? {
            pill: { kind: "down" as const, label: t("focus.stopped") },
            Icon: CircleAlert,
            text: reasonWords(focus.reason, t) ?? t("focus.stoppedHint"),
          }
        : focus.kind === "latest_failed"
          ? {
              pill: { kind: "down" as const, label: t("focus.latestFailed") },
              Icon: XCircle,
              text: reasonWords(focus.reason, t) ?? t("focus.noReason"),
            }
          : focus.kind === "fails_often"
            ? {
                pill: { kind: "stale" as const, label: t("focus.failsOften") },
                Icon: CircleAlert,
                // The count line below says how many failed: one line, not two.
                text: null,
              }
            : focus.kind === "silent"
              ? {
                  pill: { kind: "stale" as const, label: t("focus.silent") },
                  Icon: CircleDashed,
                  text: t("focus.silentHint", {
                    when: formatRelative(summary.latest?.startedAt ?? null),
                  }),
                }
              : focus.kind === "never_ran"
                ? {
                    pill: {
                      kind: "unknown" as const,
                      label: t("focus.neverRan"),
                    },
                    Icon: CircleDashed,
                    text: t("focus.neverRanHint"),
                  }
                : {
                    pill: { kind: "healthy" as const, label: t("focus.clear") },
                    Icon: CircleCheck,
                    text: null,
                  };
    return (
      <div className="flex flex-col gap-4">
        <div className="flex flex-col items-start gap-2">
          <StatusPill
            kind={lead.pill.kind}
            label={lead.pill.label}
            icon={lead.Icon}
          />
          {lead.text && (
            // A long reason wraps to two lines; the whole of it is one door
            // away (the run), and on hover.
            <p
              title={lead.text}
              className="line-clamp-2 text-[13px] leading-relaxed text-foreground/80"
            >
              {lead.text}
            </p>
          )}
          {focus.kind === "latest_failed" && onOpenRun && (
            <button
              type="button"
              onClick={() => onOpenRun(focus.run)}
              className="text-[13px] font-medium text-primary underline-offset-4 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-primary"
            >
              {t("focus.openRun")}
            </button>
          )}
          {summary.shown > 0 && (
            <p className="text-[12.5px] text-foreground/65">
              {focus.kind === "fails_often"
                ? t("runs.failedTally", {
                    failed: focus.failed,
                    n: focus.shown,
                  })
                : t("runs.tally", {
                    ok: summary.wentThrough,
                    n: summary.shown,
                  })}
              {" · "}
              {t("runs.lastRun", {
                when: formatRelative(summary.latest?.startedAt ?? null),
              })}
            </p>
          )}
          {automation.nextRunAt && (
            <p className="text-[12.5px] text-foreground/65">
              {t("runs.nextRun", {
                when: formatRelative(automation.nextRunAt),
              })}
            </p>
          )}
        </div>
        {summary.failures.length > 0 && (
          <div className="flex flex-col gap-1">
            <h3 className="text-[12px] font-semibold text-foreground/65">
              {t("failures.label")}
            </h3>
            <div className="-mx-3 divide-y divide-foreground/[0.05]">
              {summary.failures.map((run) => (
                <ResourceRow
                  key={run.id}
                  Icon={XCircle}
                  // Why it failed leads, up to two lines; when, beneath.
                  primary={
                    reasonWords(failureReason(run), t) ?? t("focus.noReason")
                  }
                  secondary={t("failures.row", {
                    when: formatRelative(run.startedAt),
                  })}
                  onSelect={onOpenRun ? () => onOpenRun(run) : undefined}
                  wrap
                />
              ))}
            </div>
          </div>
        )}
        {summary.shown > 0 && (
          <Link
            href={runsHref}
            replace
            scroll={false}
            className="text-[13px] font-medium text-primary underline-offset-4 hover:underline"
          >
            {t("runs.openAll")}
          </Link>
        )}
      </div>
    );
  })();

  return (
    <section aria-labelledby="automation-runs" className="flex flex-col gap-3">
      <h2
        id="automation-runs"
        className="text-[13px] font-semibold text-foreground/80"
      >
        {t("runs.label")}
      </h2>
      {body}
    </section>
  );
}
