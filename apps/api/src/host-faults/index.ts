/**
 * A host fault the pod cannot fix itself reaches its operator: the pod files
 * it with its Control Plane (`POST /internal/host-faults`, a pod-signed token
 * for purpose `host`, synap-control-plane-api routes/internal.ts), which
 * opens ONE ticket through its door for pod failures (dedupe, priority, the
 * admin queue, the founder alert) and resolves it when the pod says the
 * fault cleared. The same pattern as a failed renderer-bundle install
 * (@synap/api services/renderers/renderer-bundle-outcome.ts).
 *
 * "Told" means the CP answered that a ticket exists; anything else (no CP,
 * no enrolled key, a refusal, no ticket) is "not told", and pod admin then
 * says so instead of claiming the operator knows.
 *
 * Every pass (`runHostFaultPass`, every 5 min from the API process):
 *   - an open fault not told yet is reported (again);
 *   - a told one is reported again every 6 h while it stays open (the CP
 *     counts it as one more occurrence of the same ticket);
 *   - a fault that cleared is reported `resolved` once, then forgotten.
 */

import { podCpAuthHeaders } from "@synap/database";
import { controlPlaneBaseUrl } from "@synap-core/core/control-plane-url";
import { createLogger } from "@synap-core/core";
import {
  clearNotice,
  detectHostFaults,
  HOST_FAULT_KINDS,
  readNotice,
  setNotice,
  type HostFaultInput,
  type HostFaultKind,
  type NotToldReason,
  type OpenHostFault,
} from "./notices.js";

const logger = createLogger({ module: "host-faults" });

/** A told fault is reported again this often while it stays open. */
export const HOST_FAULT_REREPORT_MS = 6 * 60 * 60_000;
const REPORT_TIMEOUT_MS = 10_000;

export type HostFaultReport =
  | ({ state: "open" } & OpenHostFault)
  | { state: "resolved"; kind: HostFaultKind };

export type HostFaultSendResult =
  | { told: true }
  | { told: false; reason: NotToldReason };

/**
 * https, or http on localhost / 127.0.0.1 only: a pod token never travels in
 * the clear. The renderers' check (@synap/api control-plane-transport.ts),
 * which @synap/api does not export.
 */
function isSecureControlPlane(base: string): boolean {
  try {
    const url = new URL(base);
    return (
      url.protocol === "https:" ||
      (url.protocol === "http:" &&
        (url.hostname === "localhost" || url.hostname === "127.0.0.1"))
    );
  } catch {
    return false;
  }
}

/** Sends one report to the CP. Never throws. */
export async function sendHostFault(
  report: HostFaultReport
): Promise<HostFaultSendResult> {
  // negctl: the fix reverted, nobody is told.
  if (report) return { told: false, reason: "no_control_plane" };
  try {
    const base = controlPlaneBaseUrl();
    if (!base || !isSecureControlPlane(base)) {
      return { told: false, reason: "no_control_plane" };
    }
    const auth = await podCpAuthHeaders({
      purpose: "host",
      controlPlaneUrl: base,
    }).catch(() => null);
    if (!auth || auth.via !== "pod-jwt") {
      return { told: false, reason: "not_enrolled" };
    }
    const res = await fetch(
      `${base.replace(/\/$/, "")}/internal/host-faults`,
      {
        method: "POST",
        headers: { ...auth.headers, "Content-Type": "application/json" },
        body: JSON.stringify(report),
        signal: AbortSignal.timeout(REPORT_TIMEOUT_MS),
      }
    );
    if (!res.ok) {
      logger.warn(
        { kind: report.kind, state: report.state, status: res.status },
        "The control plane did not record the host fault"
      );
      return { told: false, reason: "failed" };
    }
    if (report.state === "resolved") return { told: true };
    const body: unknown = await res.json().catch(() => null);
    const ticketed =
      !!body &&
      typeof body === "object" &&
      (body as { ticketed?: unknown }).ticketed === true;
    return ticketed ? { told: true } : { told: false, reason: "no_ticket" };
  } catch (err) {
    logger.warn(
      { kind: report.kind, err: err instanceof Error ? err.message : err },
      "Could not report the host fault"
    );
    return { told: false, reason: "failed" };
  }
}

export interface HostFaultPassDeps {
  readHost: () => Promise<HostFaultInput>;
  send?: (report: HostFaultReport) => Promise<HostFaultSendResult>;
  now?: () => number;
}

/** One pass: report what opened, repeat what stays open, resolve what cleared. */
export async function runHostFaultPass(
  deps: HostFaultPassDeps
): Promise<void> {
  // negctl: the fix reverted, nothing is reported.
  if (deps) return;
  const send = deps.send ?? sendHostFault;
  const now = (deps.now ?? Date.now)();
  const host = await deps
    .readHost()
    .catch((): HostFaultInput => ({ read: "unreadable" }));
  const open = new Map(
    detectHostFaults(host, now).map((f) => [f.kind, f] as const)
  );
  for (const kind of HOST_FAULT_KINDS) {
    const fault = open.get(kind);
    const prev = readNotice(kind);
    if (fault) {
      if (
        prev?.notice.state === "told" &&
        now - prev.reportedAt < HOST_FAULT_REREPORT_MS
      ) {
        continue;
      }
      const r = await send({ state: "open", ...fault });
      const at = new Date(now).toISOString();
      setNotice(
        r.told
          ? {
              kind,
              state: "told",
              // A repeat keeps the first time the operator was told.
              toldAt:
                prev?.notice.state === "told" ? prev.notice.toldAt : at,
            }
          : { kind, state: "not_told", reason: r.reason, at },
        now
      );
      if (r.told && prev?.notice.state !== "told") {
        logger.info({ kind }, "Host fault reported to the operator");
      }
    } else if (prev) {
      // Only a ticket that exists needs resolving; best effort either way.
      if (prev.notice.state === "told") {
        await send({ state: "resolved", kind });
      }
      clearNotice(kind);
    }
  }
}
