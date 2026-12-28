/**
 * The pod-care NOTICE cards, PURE: a failure the pod judged (a backup, a
 * TimescaleDB job, the TimescaleDB extension: `pod-health/evaluate.ts`) and
 * cannot fix by itself becomes ONE card for the owner that says what failed,
 * in the server's own numbers, and the steps that fix it (an `act` ask). The
 * card closes by itself when the alert clears (findings e59b8323, b5cac3b8:
 * a compression job failed for three weeks, a backup failed, and nothing
 * said so outside a log line).
 *
 * A disk alert is not a notice: it has remedies the pod runs (`plan.ts`).
 */
import {
  formatAbsoluteDate,
  formatBytes,
  formatDuration,
  formatNumber,
} from "@synap-core/types/value-format";
import { ASK_LIMITS } from "@synap-core/types/ask";
import { humanizeToken } from "@synap-core/types/vocabulary";
import type {
  AlertLevel,
  Evaluation,
  ResourceReading,
} from "../pod-health/evaluate.js";
import {
  SCHEDULED_QUEUE_METRIC_PREFIX,
  EVENT_LOG_METRIC,
  TIMESCALE_EXTENSION_METRIC,
  TIMESCALE_JOB_METRIC_PREFIX,
  VAULT_KEY_METRIC,
} from "../pod-health/evaluate.js";
import { POD_CARE_COPY_EN, podCareText, type PodCareCopyKey } from "./copy.js";

/** A notice condition: its alert metric, level, and (when known) its card. */
export interface NoticeCondition {
  metric: string;
  level: AlertLevel;
  /**
   * The card's words; null = the reading behind it was not read this time
   * (a failed read keeps the alert): the open card is kept as it is.
   */
  card: { label: string; why: string; steps: string[] } | null;
}

/** Whether an alert metric is answered by a notice card. */
export function isNoticeMetric(metric: string): boolean {
  return (
    metric === "backup" ||
    metric.startsWith(TIMESCALE_JOB_METRIC_PREFIX) ||
    metric.startsWith(SCHEDULED_QUEUE_METRIC_PREFIX) ||
    metric === TIMESCALE_EXTENSION_METRIC ||
    metric === VAULT_KEY_METRIC ||
    metric === EVENT_LOG_METRIC
  );
}

const str = (v: unknown): string | null => (typeof v === "string" ? v : null);
const num = (v: unknown): number | null =>
  typeof v === "number" && Number.isFinite(v) ? v : null;

function when(iso: string | null, now: Date): string {
  return iso
    ? formatAbsoluteDate(iso, now.getTime())
    : podCareText("podCare.backup.when.never");
}

function backupCard(r: ResourceReading, now: Date): NoticeCondition["card"] {
  const status = str(r.detail.status);
  const last = when(str(r.detail.lastSuccessAt), now);
  const why =
    status === "failed"
      ? podCareText("podCare.backup.why.failed", { when: last })
      : status === "suspect"
        ? podCareText("podCare.backup.why.suspect", { when: last })
        : status === "stale"
          ? podCareText("podCare.backup.why.stale", { when: last })
          : null;
  if (!why) return null;
  return {
    label: podCareText("podCare.backup.label"),
    why,
    steps: [
      podCareText("podCare.backup.step.open"),
      podCareText("podCare.backup.step.run"),
      podCareText("podCare.notice.closes"),
    ],
  };
}

/** "Compression of events", from the job's proc and table. */
export function jobWhat(proc: string, table: string | null): string {
  const key = `podCare.job.proc.${proc}`;
  const name =
    key in POD_CARE_COPY_EN
      ? podCareText(key as PodCareCopyKey)
      : humanizeToken(proc);
  return table
    ? podCareText("podCare.job.whatOn", { proc: name, table })
    : podCareText("podCare.job.what", { proc: name });
}

function jobCard(
  r: ResourceReading,
  extensionBehind: boolean,
  now: Date
): NoticeCondition["card"] {
  const d = r.detail;
  const jobId = num(d.jobId);
  const proc = str(d.proc);
  if (jobId === null || proc === null) return null;
  const what = jobWhat(proc, str(d.hypertable));
  const error = str(d.lastError) ?? podCareText("podCare.job.noError");
  const lastOk = str(d.lastSuccessAt);
  const interval = num(d.intervalMs);
  const why = lastOk
    ? podCareText("podCare.job.why.since", {
        what,
        when: when(lastOk, now),
        every: interval === null ? "?" : formatDuration(interval),
        error,
      })
    : podCareText("podCare.job.why.never", {
        what,
        runs: num(d.totalRuns) ?? 0,
        error,
      });
  return {
    label: podCareText("podCare.job.label", { job: String(jobId) }),
    why,
    steps: [
      ...(extensionBehind ? [podCareText("podCare.job.step.extension")] : []),
      podCareText("podCare.job.step.doctor"),
      podCareText("podCare.job.step.runbook"),
      podCareText("podCare.notice.closes"),
    ],
  };
}

/** A scheduled pg-boss queue that keeps failing (the run ledger, 0532). */
function queueCard(r: ResourceReading, now: Date): NoticeCondition["card"] {
  const d = r.detail;
  const queue = str(d.queue);
  if (!queue) return null;
  const error = str(d.lastError) ?? podCareText("podCare.job.noError");
  const failures = num(d.consecutiveFailures) ?? 0;
  const lastOk = str(d.lastSuccessAt);
  const period = num(d.periodMs);
  const why = lastOk
    ? podCareText("podCare.queue.why.since", {
        queue,
        failures: String(failures),
        when: when(lastOk, now),
        every: period === null ? "?" : formatDuration(period),
        error,
      })
    : podCareText("podCare.queue.why.never", {
        queue,
        failures: String(failures),
        error,
      });
  return {
    label: podCareText("podCare.queue.label", { queue }),
    why,
    steps: [
      podCareText("podCare.queue.step.logs", { queue }),
      podCareText("podCare.queue.step.doctor"),
      podCareText("podCare.notice.closes"),
    ],
  };
}

function extensionCard(r: ResourceReading): NoticeCondition["card"] {
  const installed = str(r.detail.installed);
  const available = str(r.detail.available);
  if (!installed || !available) return null;
  return {
    label: podCareText("podCare.extension.label"),
    why: podCareText("podCare.extension.why", { installed, available }),
    steps: [
      podCareText("podCare.extension.step.enable"),
      podCareText("podCare.extension.step.update"),
      podCareText("podCare.notice.closes"),
    ],
  };
}

function vaultKeyCard(r: ResourceReading): NoticeCondition["card"] {
  const plain = num(r.detail.plain);
  if (plain === null) return null;
  return {
    label: podCareText("podCare.vaultKey.label"),
    why: podCareText("podCare.vaultKey.why", { count: String(plain) }),
    steps: [
      podCareText("podCare.vaultKey.step.update"),
      podCareText("podCare.vaultKey.step.manual"),
      podCareText("podCare.notice.closes"),
    ],
  };
}

function eventLogCard(r: ResourceReading): NoticeCondition["card"] {
  const rows = num(r.detail.rows);
  const bytes = r.value;
  const pct = num(r.detail.usedPct);
  if (rows === null || bytes === null || pct === null) return null;
  return {
    label: podCareText("podCare.events.label"),
    why: podCareText("podCare.events.why", {
      rows: formatNumber(rows),
      size: formatBytes(bytes),
      pct: String(pct),
    }),
    steps: [
      podCareText("podCare.events.step.decide"),
      podCareText("podCare.events.step.tell"),
    ],
  };
}

/** The notice conditions of an evaluation, with their cards' words. */
export function noticeConditionsOf(
  evaluation: Evaluation,
  now: Date
): NoticeCondition[] {
  const extensionBehind =
    evaluation.state.metrics[TIMESCALE_EXTENSION_METRIC]?.level === "warning";
  const out: NoticeCondition[] = [];
  for (const [metric, m] of Object.entries(evaluation.state.metrics)) {
    if (!isNoticeMetric(metric)) continue;
    const r = evaluation.readings.find((x) => x.key === metric);
    const card =
      m.level === "ok" || !r
        ? null
        : metric === "backup"
          ? backupCard(r, now)
          : metric === EVENT_LOG_METRIC
            ? eventLogCard(r)
            : metric === VAULT_KEY_METRIC
              ? vaultKeyCard(r)
              : metric === TIMESCALE_EXTENSION_METRIC
                ? extensionCard(r)
                : metric.startsWith(SCHEDULED_QUEUE_METRIC_PREFIX)
                  ? queueCard(r, now)
                  : jobCard(r, extensionBehind, now);
    out.push({
      metric,
      level: m.level,
      card: card && { ...card, why: clip(card.why, WHY_MAX_CHARS) },
    });
  }
  return out;
}

/** A card's why is at most the ask envelope's limit. */
const WHY_MAX_CHARS = ASK_LIMITS.whyMaxChars;
const clip = (s: string, max: number) =>
  s.length > max ? `${s.slice(0, max - 1)}…` : s;

/** The `act` ask of a notice card. */
export function noticeAsk(steps: string[]): Record<string, unknown> {
  return { mode: "act", steps };
}

/** What makes a notice a different question: its level and its steps. */
export function noticeSignature(level: AlertLevel, steps: string[]): string {
  return `${level}|${steps.join("\n")}`;
}
