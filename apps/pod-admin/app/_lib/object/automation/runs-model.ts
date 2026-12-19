/**
 * How an automation is doing, read off its latest runs (`automations.listRuns`,
 * the same read the Runs tab draws): the right column of its Overview
 * (founder, 18 Dec 2026, decision proposal 010b4e32).
 *
 * No door suggests a fix for a failed run (the only one, `diagnoseRun`, asks
 * an AI), so "what to fix" is the honest version: the latest failure's reason
 * and a door to that run, or the automation's own error when the pod turned
 * it off. Run states come from the shared declaration
 * (`AUTOMATION_RUN_STATUS_DECLARATION`), never a local list.
 *
 * Pure: no React, no tRPC.
 */
import {
  AUTOMATION_RUN_STATUS_DECLARATION,
  type AutomationRunStatusValue,
} from "@synap-core/types/units";
import { ruleSilence } from "@synap-core/types/automations";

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
  | { kind: "stopped"; reason: string | null }
  /** The newest finished run failed: its reason and a door to it. */
  | { kind: "latest_failed"; run: RunRow; reason: string | null }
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

/** A failed run's reason: its error, one line, or null when it left none. */
export function failureReason(run: {
  errorMessage?: string | null;
}): string | null {
  const text = run.errorMessage?.trim();
  if (!text) return null;
  const line = text.split("\n")[0]!.trim();
  return line.length > 200 ? `${line.slice(0, 199)}…` : line;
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
