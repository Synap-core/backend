"use client";

/**
 * How an automation is doing: the right of its Overview (founder, 18 Dec
 * 2026, decision proposal 010b4e32). It leads with the one thing to look at
 * (`runsSummary`: turned off and why, the latest run failed, fails often, quiet too
 * long, or all clear), with the one filled button on a failure (open the run),
 * then the other failures, each a door to its run, then a door to every run.
 * Last and next run are in the page header's facts, not repeated here. A failed read says so with Try again; it never reads as "no runs".
 */

import { Button } from "@heroui/react";
import { resolveStatusLabel } from "@synap-core/types/vocabulary";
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
            : focus.kind === "not_running"
              ? {
                  pill: {
                    kind: "unknown" as const,
                    label: t("focus.notRunning"),
                  },
                  Icon: CircleDashed,
                  text:
                    reasonWords(focus.reason ?? null, t) ??
                    t("focus.notRunningHint", {
                      status: resolveStatusLabel(focus.status).toLowerCase(),
                    }),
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
                      pill: {
                        kind: "healthy" as const,
                        label: t("focus.clear"),
                      },
                      Icon: CircleCheck,
                      text: null,
                    };
    // The next move on a failing automation: the run that failed (the lead's
    // own, else the newest failure). The one filled button of the column.
    const remedyRun =
      focus.kind === "latest_failed"
        ? focus.run
        : focus.kind === "stopped"
          ? (summary.failures[0] ?? null)
          : null;
    // The reason is said once: the lead's own run is not listed again, and
    // for a stopped automation a row repeating its error is left out.
    const rows = summary.failures.filter(
      (run) =>
        remedyRun?.id !== run.id &&
        !(
          focus.kind === "stopped" &&
          reasonWords(failureReason(run), t) === lead.text
        )
    );
    return (
      <div className="flex flex-col gap-4">
        <div className="flex flex-col items-start gap-2">
          <StatusPill
            kind={lead.pill.kind}
            label={lead.pill.label}
            icon={lead.Icon}
          />
          {lead.text && (
            // A long reason wraps to two lines; the whole of it is on hover,
            // and the button beneath opens the run.
            <p
              title={lead.text}
              className="line-clamp-2 type-caption leading-relaxed text-foreground/80"
            >
              {lead.text}
            </p>
          )}
          {summary.shown > 0 && (
            <p className="type-meta text-foreground/65">
              {focus.kind === "fails_often"
                ? t("runs.failedTally", {
                    failed: focus.failed,
                    n: focus.shown,
                  })
                : t("runs.tally", {
                    ok: summary.wentThrough,
                    n: summary.shown,
                  })}
            </p>
          )}
          {remedyRun && onOpenRun && (
            <Button
              size="sm"
              radius="md"
              color="primary"
              variant="solid"
              onPress={() => onOpenRun(remedyRun)}
            >
              {t("failures.openFailed")}
            </Button>
          )}
        </div>
        {rows.length > 0 && (
          <div className="flex flex-col gap-1">
            <h3 className="type-meta font-semibold text-foreground/65">
              {t("failures.label")}
            </h3>
            <div className="-mx-3 divide-y divide-foreground/[0.05]">
              {rows.map((run) => (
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
            className="type-caption font-medium text-primary underline-offset-4 hover:underline"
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
        className="type-caption font-semibold text-foreground/80"
      >
        {t("runs.label")}
      </h2>
      {body}
    </section>
  );
}
