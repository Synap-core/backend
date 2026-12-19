/**
 * How an automation is doing, read off its latest runs (`automations.listRuns`,
 * the same read the Runs tab draws): the right column of its Overview
 * (founder, 18 Dec 2026, decision proposal 010b4e32).
 *
 * No door suggests a fix for a failed run (the only one, `diagnoseRun`, asks
 * an AI), so "what to fix" is the honest version: the latest failure's reason
 * and a door to that run, or the automation's own error when the pod turned
 * it off. Run states come from the shared declaration
 * (`AUTOMATION_RUN_STATUS_DECLARATION`), never a local list. "Fails often" is
 * the Engine map's own rule (`engineAttentionOf`, the "N fail often" count of
 * its river), applied to the runs read here so the verdict agrees with the
 * tally drawn under it: never a second threshold.
 *
 * Pure: no React, no tRPC.
 */
import {
  AUTOMATION_RUN_STATUS_DECLARATION,
  type AutomationRunStatusValue,
} from "@synap-core/types/units";
import { readChildFailure, ruleSilence } from "@synap-core/types/automations";
import type { TFunction } from "@synap-core/types/i18n";
import type { CATALOGS } from "./copy";
import { engineAttentionOf } from "@synap-core/types/cell-bridge";

/** A run as `automations.listRuns` returns it (only what is read here). */
export interface RunRow {
  id: string;
  status: string;
  startedAt: Date | string | null;
  completedAt?: Date | string | null;
  errorMessage?: string | null;
}

/** The automation row (only what is read here). */
export interface RunsSubject {
  status: string;
  errorMessage?: string | null;
  runCount: number;
  failureCount: number;
}

/** What the column leads with: the one thing to look at, or that all is well. */
export type RunsFocus =
  /** The pod turned it off after failures: its error, and Turn on in the header. */
  | { kind: "stopped"; reason: FailureReason | null }
  /** The newest finished run failed: its reason and a door to it. */
  | { kind: "latest_failed"; run: RunRow; reason: FailureReason | null }
  /**
   * Among the runs read, enough failed that the Engine map's rule calls it
   * "fails often" (`engineAttentionOf`), though the newest one went through.
   */
  | { kind: "fails_often"; failed: number; shown: number }
  /** It usually runs and has been quiet far longer than usual. */
  | { kind: "silent"; quietForMs: number }
  /** The runs read went through: nothing to fix. */
  | { kind: "clear" }
  /** It has never run. */
  | { kind: "never_ran" };

export interface RunsSummary {
  focus: RunsFocus;
  /** Among the runs read: how many went through, failed, and in all. */
  shown: number;
  wentThrough: number;
  failed: number;
  /** The latest failed runs, newest first (at most `FAILURES_SHOWN`). */
  failures: RunRow[];
  /** The newest run, for "Last run". */
  latest: RunRow | null;
}

/** How many failed runs the column lists before "Open runs". */
export const FAILURES_SHOWN = 3;

function categoryOf(status: string) {
  return Object.hasOwn(AUTOMATION_RUN_STATUS_DECLARATION, status)
    ? AUTOMATION_RUN_STATUS_DECLARATION[status as AutomationRunStatusValue]
        .category
    : null;
}

/**
 * Why a run failed: its own error, or the processes it started that failed
 * (`readChildFailure`, the one rule the parent settle writes them with), led
 * by the first one's own error. Null when it left no reason.
 */
export type FailureReason =
  | { kind: "own"; text: string }
  | {
      kind: "child";
      /** Every failed process stopped at its budget. */
      budget: boolean;
      failed: number;
      total: number;
      /** The first failed process's own error, whole; null when it left none. */
      cause: string | null;
    };

/** One line, cut long. */
function oneLine(text: string): string {
  const line = text.split("\n")[0]!.trim();
  return line.length > 200 ? `${line.slice(0, 199)}…` : line;
}

/** A failed run's reason (see `FailureReason`), or null when it left none. */
export function failureReason(run: {
  errorMessage?: string | null;
}): FailureReason | null {
  const text = run.errorMessage?.trim();
  if (!text) return null;
  const child = readChildFailure(text);
  if (child) {
    return {
      kind: "child",
      budget: child.kind === "budget",
      failed: child.failed,
      total: child.total,
      // In full: the page wraps it, the run holds the rest.
      cause: child.cause ? child.cause.replace(/\s+/g, " ") : null,
    };
  }
  return { kind: "own", text: oneLine(text) };
}

/**
 * A failure's reason in words: its own error, or the process it started that
 * failed, led by that process's own error. Null when it left none.
 */
export function reasonWords(
  reason: FailureReason | null,
  t: TFunction<typeof CATALOGS.en>
): string | null {
  if (!reason) return null;
  if (reason.kind === "own") return reason.text;
  const { cause, failed, total } = reason;
  if (reason.budget) {
    return cause
      ? t("reason.budgetCause", { cause })
      : t("reason.budgetNoCause");
  }
  if (total > 1) {
    return cause
      ? t("reason.childrenCause", { failed, total, cause })
      : t("reason.childrenNoCause", { failed, total });
  }
  return cause ? t("reason.childCause", { cause }) : t("reason.childNoCause");
}

function startedAtMs(run: RunRow): number {
  if (!run.startedAt) return Number.NEGATIVE_INFINITY;
  const t =
    run.startedAt instanceof Date
      ? run.startedAt.getTime()
      : Date.parse(run.startedAt);
  return Number.isFinite(t) ? t : Number.NEGATIVE_INFINITY;
}

export function runsSummary(
  subject: RunsSubject,
  runs: readonly RunRow[],
  now: Date
): RunsSummary {
  const sorted = [...runs].sort((a, b) => startedAtMs(b) - startedAtMs(a));
  const wentThrough = sorted.filter((r) => categoryOf(r.status) === "done");
  const failures = sorted.filter((r) => r.status === "failed");
  const latestSettled = sorted.find((r) => categoryOf(r.status) !== "active");
  const summary = {
    shown: sorted.length,
    wentThrough: wentThrough.length,
    failed: failures.length,
    failures: failures.slice(0, FAILURES_SHOWN),
    latest: sorted[0] ?? null,
  };

  if (subject.status === "error") {
    return {
      ...summary,
      focus: { kind: "stopped", reason: failureReason(subject) },
    };
  }
  if (latestSettled?.status === "failed") {
    return {
      ...summary,
      focus: {
        kind: "latest_failed",
        run: latestSettled,
        reason: failureReason(latestSettled),
      },
    };
  }
  if (sorted.length === 0) {
    return { ...summary, focus: { kind: "never_ran" } };
  }
  if (
    engineAttentionOf({
      status: subject.status,
      health: null,
      runs: { total: sorted.length, failed: failures.length, lastAt: null },
    }) === "warning"
  ) {
    return {
      ...summary,
      focus: {
        kind: "fails_often",
        failed: failures.length,
        shown: sorted.length,
      },
    };
  }
  const silence = ruleSilence({
    status: subject.status,
    runStartedAt: sorted
      .map((r) => r.startedAt)
      .filter((t): t is Date | string => t != null),
    now,
  });
  if (silence.silent && silence.quietForMs !== null) {
    return {
      ...summary,
      focus: { kind: "silent", quietForMs: silence.quietForMs },
    };
  }
  return { ...summary, focus: { kind: "clear" } };
}
