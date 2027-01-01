/**
 * How an automation is doing, read off its own status and its latest runs
 * (`automations.listRuns`, the read the Runs tab draws). Run and automation
 * states come from the shared declarations, never a local list; "fails often"
 * is the Engine map's own rule (`engineAttentionOf`).
 *
 * Pure: no React, no tRPC.
 */
import {
  AUTOMATION_RUN_STATUS_DECLARATION,
  AUTOMATION_STATUS_DECLARATION,
  type AutomationRunStatusValue,
  type AutomationStatusValue,
} from "@synap-core/types/units";
import { humanizeToken } from "@synap-core/types/vocabulary";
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
  /**
   * It is paused, a draft or archived: it starts no run until turned on.
   * `reason`: why the pod paused it, when the pod did.
   */
  | { kind: "not_running"; status: string; reason?: FailureReason }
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

/** Whether the automation itself is live (its lifecycle category). */
function isLive(status: string): boolean {
  return (
    Object.hasOwn(AUTOMATION_STATUS_DECLARATION, status) &&
    AUTOMATION_STATUS_DECLARATION[status as AutomationStatusValue].category ===
      "active"
  );
}

/** A run that ended badly. A cancelled run is a person's own stop, not a fault. */
function isFailure(run: RunRow): boolean {
  return categoryOf(run.status) === "lost" && run.status !== "cancelled";
}

/** A run that ended, either way. One waiting on a person or a rule has not. */
function isSettled(run: RunRow): boolean {
  const category = categoryOf(run.status);
  return category === "done" || category === "lost";
}

/** A message that is a machine key ("run.step_failed"), not words. */
const MACHINE_KEY = /^[a-z][a-z0-9]*([_.:-][a-z0-9]+)*$/;

/** An error line as words: a machine key is humanized, anything else kept. */
export function readableError(line: string): string {
  return MACHINE_KEY.test(line) ? humanizeToken(line) : line;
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
  const line = oneLine(text);
  return { kind: "own", text: readableError(line) };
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
  const failures = sorted.filter(isFailure);
  const latestSettled = sorted.find(isSettled);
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
  // Why the pod paused it comes before an older run's failure.
  const pausedFor = subject.status === "paused" ? failureReason(subject) : null;
  if (pausedFor) {
    return {
      ...summary,
      focus: {
        kind: "not_running",
        status: subject.status,
        reason: pausedFor,
      },
    };
  }
  if (latestSettled && isFailure(latestSettled)) {
    // The lead names this run: the list beneath holds the others.
    return {
      ...summary,
      failures: failures
        .filter((r) => r.id !== latestSettled.id)
        .slice(0, FAILURES_SHOWN),
      focus: {
        kind: "latest_failed",
        run: latestSettled,
        reason: failureReason(latestSettled),
      },
    };
  }
  if (!isLive(subject.status)) {
    return {
      ...summary,
      focus: { kind: "not_running", status: subject.status },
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
