/**
 * diagnose `type: "work"` / `type: "reactions"` — a pod health SECTION
 * (plan 8e355eba §2.1, wave W1): the newest stored reading of each metric
 * the registry lists for the section (`services/health/metrics/registry.ts`,
 * the ONE registry), each with its daily trend, and the section's mark
 * (`sectionMark`: the worst judged mark, neutral never counts; founder
 * decision 565e991e: a mark per section, no single score).
 *
 * Readings come from `health_snapshots`, written by the 15-min health tick.
 * A metric with no stored reading yet (a fresh pod, a metric added since the
 * last tick), or whose newest one is STALE (older than `STORED_FRESH_MS` of
 * its cadence: the tick stopped), is read LIVE here through `readMetric`,
 * never stored by this read, and the report says `source: "live"`. Its
 * `prepare` is never called (a read path writes nothing). A live read that
 * has not answered after `LIVE_READ_TIMEOUT_MS` says so.
 *
 * Pod health is pod-wide: only the pod's owner and admins read it (plan Q4,
 * the same floor as type `usage`). A key the grant fences is refused before
 * this (`fenced-modes.ts`).
 *
 * `readHealthSection` is the same read for the capability verb
 * `pod_health.read_section` (pod health W2, lane G): a playbook run on the
 * pod's own AI names a verb, never `synap_diagnose`. It answers a key the
 * grant fences with a typed `withheld` (which sections, and why), never a
 * crash and never an empty "ok". A fenced key reads the sections once it holds
 * the named permission `health.read` (Approvals v2 wave 1); without it the
 * `withheld` names that permission and carries the access request it filed.
 */

import { TRPCError } from "@trpc/server";
import {
  db as defaultDb,
  getRequestGrant,
  type KeyGrant,
} from "@synap/database";
import { isPodAdmin } from "../../utils/workspace-role.js";
import { isFencedGrant } from "../../access/grant-door-fence.js";
import { HEALTH_READ_PERMISSION } from "../access-requests/decider.js";
import {
  REFUSAL_WAIT_MS,
  noteAccessRefusal,
  withinMs,
} from "../access-requests/refusals.js";
import {
  filedRequestSentence,
  refusalRequestOf,
  type RefusalRequest,
} from "../access-requests/refusal-envelope.js";
import { FENCED_CLASS_MODES, holdsHealthRead } from "./fenced-modes.js";
import {
  judgeSection,
  metricsOf,
  readMetric,
  sectionMark,
  sectionTrend,
} from "../health/metrics/registry.js";
import {
  HEALTH_SECTIONS,
  type HealthSectionKey,
  type HealthSectionReport,
  type MetricDefinition,
  type MetricReading,
} from "../health/metrics/types.js";
import {
  isFresh,
  readLatestReadings,
  readTrends,
  TREND_DAYS,
} from "../health/snapshots.js";
import type { ClassReport, HealthStatus } from "./types.js";

type Database = typeof defaultDb;

/** A live read on this door gives up after this (a default, INFER). */
export const LIVE_READ_TIMEOUT_MS = 20_000;

export const HEALTH_FORBIDDEN_MESSAGE =
  "Pod health is pod-wide: only the pod's owner and admins can read it.";

/** A section's name, in the person's words. */
export const HEALTH_SECTION_NAMES: Record<HealthSectionKey, string> = {
  work: "Work",
  reactions: "Reactions and automations",
};

/**
 * A section mark in words, lower case for a sentence. The same words as pod
 * admin's status pill (`HEALTH_PILL`: All good / Worth a look / Act now);
 * there is no shared door for `HealthStatus` words yet.
 */
export const HEALTH_MARK_WORDS: Record<HealthStatus, string> = {
  ok: "all good",
  attention: "worth a look",
  degraded: "act now",
};

export interface HealthSectionDeps {
  isPodAdmin?: (userId: string) => Promise<boolean>;
  /** Default: the registry's metrics of the section. */
  metrics?: readonly MetricDefinition[];
  database?: Database;
  now?: Date;
}

/** PURE: the report's one-line summary ("Work: worth a look. <reason>"). */
export function healthSectionSummary(
  section: HealthSectionKey,
  status: HealthStatus,
  reason: string
): string {
  return `${HEALTH_SECTION_NAMES[section]}: ${HEALTH_MARK_WORDS[status]}. ${reason}`;
}

export async function diagnoseHealthSection(
  userId: string,
  section: HealthSectionKey,
  deps: HealthSectionDeps = {}
): Promise<ClassReport | { error: string }> {
  if (!(await (deps.isPodAdmin ?? isPodAdmin)(userId))) {
    return { error: HEALTH_FORBIDDEN_MESSAGE };
  }
  const now = deps.now ?? new Date();
  const database = deps.database ?? defaultDb;
  const metrics = (deps.metrics ?? metricsOf(section)).filter(
    (m) => m.section === section
  );
  const keys = metrics.map((m) => m.key);

  const [latest, trends] = await Promise.all([
    readLatestReadings(keys, now, database),
    readTrends(keys, now, TREND_DAYS, database),
  ]);
  // No stored reading, or a stale one: read it live.
  const missing = metrics.filter((m) => {
    const stored = latest.get(m.key);
    return !stored || !isFresh(m.cadence, stored, now);
  });
  const live = new Map<string, MetricReading>(
    (
      await Promise.all(
        missing.map((m) =>
          readMetric(m, { now }, { timeoutMs: LIVE_READ_TIMEOUT_MS })
        )
      )
    ).map((r) => [r.key, r])
  );

  const readings = metrics.map((m) => live.get(m.key) ?? latest.get(m.key)!);
  const { status, reason } = sectionMark(readings);
  const { measured } = judgeSection(readings);
  const checkedAt = readings.reduce<string | null>(
    (newest, r) => (newest === null || r.at > newest ? r.at : newest),
    null
  );
  const report: HealthSectionReport = {
    section,
    status,
    reason,
    checkedAt,
    source: missing.length > 0 ? "live" : "stored",
    measured,
    trend: sectionTrend(
      keys.map((k) => trends.get(k) ?? []),
      now,
      TREND_DAYS
    ),
    metrics: readings.map((r) => ({ ...r, trend: trends.get(r.key) ?? [] })),
  };
  return {
    mode: "class",
    type: section,
    summary: healthSectionSummary(section, status, reason),
    detail: report as unknown as Record<string, unknown>,
  };
}

// ── pod_health.read_section: the verb's read ────────────────────────────────

/**
 * What `pod_health.read_section` answers. `ok` carries the report EXACTLY as
 * `synap_diagnose type:<section>` returns it (`diagnoseHealthSection`, the
 * same function). `withheld` is a read this caller may not make, said as such:
 * which sections it may read (`allowed`, possibly none) and why.
 */
export type HealthSectionRead =
  | { status: "ok"; section: HealthSectionKey; report: ClassReport }
  | {
      status: "withheld";
      section: HealthSectionKey;
      reason: string;
      allowed: HealthSectionKey[];
      /** The named permission that opens it: the one to ask the person for. */
      permission: typeof HEALTH_READ_PERMISSION;
      /** The access request this refusal filed for the key; null = none in time. */
      request: RefusalRequest | null;
    };

/**
 * The sections a key the grant fences may read: every one when it holds the
 * named permission `health.read` ({@link holdsHealthRead}), else those the ONE
 * fenced table allows (`FENCED_CLASS_MODES`), none today.
 */
export function fencedHealthSections(
  grant?: KeyGrant | null
): HealthSectionKey[] {
  if (grant && holdsHealthRead(grant)) return [...HEALTH_SECTIONS];
  return HEALTH_SECTIONS.filter((s) => FENCED_CLASS_MODES[s].allowed);
}

/**
 * PURE: why a fenced key is not given a section, in the person's words, and
 * what opens it: the permission to ask for, with the request already filed
 * when there is one. Never "full access", never a settings page.
 */
export function healthSectionWithheldReason(
  section: HealthSectionKey,
  request: RefusalRequest | null = null
): string {
  const mode = FENCED_CLASS_MODES[section];
  const reads = mode.allowed ? "pod-wide health numbers" : mode.reads;
  const ask = request
    ? filedRequestSentence(request)
    : `Ask the person for '${HEALTH_READ_PERMISSION}': one approval widens this same key.`;
  return `${HEALTH_SECTION_NAMES[section]} reads ${reads}. This key does not hold '${HEALTH_READ_PERMISSION}', so the section is withheld (this is not "all good"). ${ask}`;
}

/**
 * Read one health section for the verb. Same rule as diagnose: the pod owner
 * or an admin (`isPodAdmin` on the caller, the person an agent acts for), with
 * no grant narrower than full access. A plain member is refused (FORBIDDEN),
 * with or without a narrowed key. A failed read throws: never an empty "ok".
 */
export async function readHealthSection(
  userId: string,
  section: HealthSectionKey,
  deps: HealthSectionDeps & {
    /** Default: the request's grant (`getRequestGrant`); null = none. */
    grant?: KeyGrant | null;
    /**
     * Record the refusal and file the key's access request for the
     * permission (Access P3). Default: `noteAccessRefusal` for the calling
     * key, waited for at most `REFUSAL_WAIT_MS`. Resolves to the request's id.
     */
    fileRequest?: (permission: string) => Promise<string | null>;
  } = {}
): Promise<HealthSectionRead> {
  const grant = deps.grant === undefined ? getRequestGrant() : deps.grant;
  if (isFencedGrant(grant)) {
    const allowed = fencedHealthSections(grant);
    if (!allowed.includes(section)) {
      // A member learns nothing from "withheld", but is told the real rule.
      if (!(await (deps.isPodAdmin ?? isPodAdmin)(userId)))
        throw new TRPCError({
          code: "FORBIDDEN",
          message: HEALTH_FORBIDDEN_MESSAGE,
        });
      // The refusal names the permission and carries the request it filed
      // (Approvals v2 wave 1): the agent hands the person one link.
      const fileRequest =
        deps.fileRequest ??
        ((permission: string) =>
          withinMs(
            noteAccessRefusal({
              keyId: undefined,
              permissions: [permission],
              door: "pod_health.read_section",
              app: !!grant?.clientId,
            }),
            REFUSAL_WAIT_MS
          ));
      const requestId = await fileRequest(HEALTH_READ_PERMISSION).catch(
        () => null
      );
      const request = requestId ? refusalRequestOf(requestId) : null;
      return {
        status: "withheld",
        section,
        reason: healthSectionWithheldReason(section, request),
        allowed,
        permission: HEALTH_READ_PERMISSION,
        request,
      };
    }
  }
  const report = await diagnoseHealthSection(userId, section, deps);
  if ("error" in report)
    throw new TRPCError({ code: "FORBIDDEN", message: report.error });
  return { status: "ok", section, report };
}

// ── pod.health: the frame read (frame contract 28) ──────────────────────────

/** PURE: whether `v` names a health section. */
export function isHealthSection(v: unknown): v is HealthSectionKey {
  return (
    typeof v === "string" && (HEALTH_SECTIONS as readonly string[]).includes(v)
  );
}

/**
 * The frame read `pod.health` (pod health W3), before its allowlist
 * (`podHealthAnswer`). No `section`: the index, the registry's sections and
 * their names, with no metric read. A `section`: that section through
 * `readHealthSection`, the ONE read diagnose and the verb make, said as the
 * frame reads it (its mark, measured count and 14-day strip from the report).
 * A pod admin's read: anyone else gets FORBIDDEN; a section the registry does
 * not list is the caller's error (BAD_REQUEST); a read that fails throws,
 * never an empty "ok".
 */
export async function readPodHealthForFrame(
  userId: string,
  section: string | undefined,
  deps: Parameters<typeof readHealthSection>[2] = {}
): Promise<unknown> {
  if (section === undefined) {
    if (!(await (deps.isPodAdmin ?? isPodAdmin)(userId))) {
      throw new TRPCError({
        code: "FORBIDDEN",
        message: HEALTH_FORBIDDEN_MESSAGE,
      });
    }
    return {
      kind: "index",
      sections: HEALTH_SECTIONS.map((key) => ({
        key,
        name: HEALTH_SECTION_NAMES[key],
      })),
    };
  }
  if (!isHealthSection(section)) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: `"${section}" is not a health section (${HEALTH_SECTIONS.join(", ")}).`,
    });
  }
  const read = await readHealthSection(userId, section, deps);
  if (read.status === "withheld") {
    return {
      kind: "section",
      status: "withheld",
      section,
      name: HEALTH_SECTION_NAMES[section],
      reason: read.reason,
    };
  }
  const report = read.report.detail as unknown as HealthSectionReport;
  return {
    kind: "section",
    status: "ok",
    section,
    name: HEALTH_SECTION_NAMES[section],
    mark: report.status,
    reason: report.reason,
    checkedAt: report.checkedAt,
    source: report.source,
    measured: report.measured,
    trend: report.trend,
    metrics: report.metrics,
  };
}
