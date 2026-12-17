/**
 * Diagnose's `resources` section — the pod's host and database resources
 * against their alert thresholds (plan P3, G10). It reads the SAME dry-run
 * evaluation the Pod health page reads (`services/pod-health`), so the row
 * on pod admin Home and the page it opens can never disagree.
 *
 * Pod admins only: host readings are the operator's, and a member's diagnose
 * gets no section at all (absent = not computed, never "fine").
 */

import { isPodAdmin } from "../../utils/workspace-role.js";
import {
  describeResourceAlert,
  openResourceAlerts,
  readPodHealth,
  type AlertLevel,
  type HostReadingsState,
} from "../pod-health/index.js";
import type { HealthSection } from "./types.js";

export type ResourcesSignal =
  | {
      available: true;
      level: AlertLevel;
      hostState: HostReadingsState;
      alerts: Array<{
        metric: string;
        level: Exclude<AlertLevel, "ok">;
        since: string | null;
        value: number | null;
      }>;
      /**
       * The console failing page renders right now (its reading is a
       * warning): the count and the last error's digest. Null otherwise;
       * a console that cannot be read is not said here (the Pod health page
       * shows it as unavailable), and is never read as "all good" either.
       */
      consoleRenderErrors: {
        renderLast60s: number;
        lastDigest: string | null;
      } | null;
    }
  | { available: false };

/** Null = not computed (the caller is not a pod admin). Never throws. */
export async function gatherResourcesSignal(params: {
  userId: string;
}): Promise<ResourcesSignal | null> {
  try {
    if (!(await isPodAdmin(params.userId))) return null;
    const { evaluation } = await readPodHealth();
    const cons = evaluation.readings.find((r) => r.kind === "console");
    return {
      available: true,
      level: evaluation.level,
      hostState: evaluation.hostState,
      alerts: openResourceAlerts(evaluation),
      consoleRenderErrors:
        cons?.mark === "warning" && typeof cons.value === "number"
          ? {
              renderLast60s: cons.value,
              lastDigest:
                typeof cons.detail.lastDigest === "string"
                  ? cons.detail.lastDigest
                  : null,
            }
          : null,
    };
  } catch {
    return { available: false };
  }
}

/** PURE: the section for a computed signal. */
export function summarizeResources(signal: ResourcesSignal): HealthSection {
  if (!signal.available) {
    return {
      key: "resources",
      status: "attention",
      headline: "Couldn’t read the pod’s resources",
      detail: { available: false },
    };
  }
  const levelStatus =
    signal.level === "critical"
      ? "degraded"
      : signal.level === "warning"
        ? "attention"
        : "ok";
  const status =
    levelStatus === "ok" && signal.consoleRenderErrors
      ? "attention"
      : levelStatus;
  const consoleSentence = signal.consoleRenderErrors
    ? `The console is failing page renders (${signal.consoleRenderErrors.renderLast60s} in the last minute${
        signal.consoleRenderErrors.lastDigest
          ? `, last error digest ${signal.consoleRenderErrors.lastDigest}`
          : ""
      })`
    : null;
  const headline =
    signal.alerts.length === 0
      ? signal.hostState === "absent"
        ? // No host sampler yet: only the database was measured, and the
          // headline says so rather than vouching for memory and disks.
          "Database connections are within their limits; this pod’s host does not report memory or disks yet"
        : "Memory, disks and database connections are within their limits"
      : signal.alerts
          .map((a) => describeResourceAlert(a.metric, a.level))
          .join("; ");
  return {
    key: "resources",
    status,
    headline: consoleSentence
      ? signal.alerts.length === 0
        ? consoleSentence
        : `${headline}; ${consoleSentence}`
      : headline,
    detail: {
      available: true,
      level: signal.level,
      hostState: signal.hostState,
      alerts: signal.alerts,
      consoleRenderErrors: signal.consoleRenderErrors,
    },
  };
}
