/**
 * Host faults the pod cannot fix itself, and whether its operator was told
 * (founder, 21 Dec 2026: an owner or client never goes on the server, and
 * pod admin says "Your operator has been told" only when it is true).
 *
 * This file is the pure part: which faults the host's own report shows
 * (`detectHostFaults`) and what this process knows it told the Control Plane
 * (`currentOperatorNotices`). The sender and the loop are `./index.ts`; the
 * read is `GET /api/pod-updates` → `operatorNotices` (pod-updates/index.ts).
 *
 * The notices live in this process only. A restart forgets them, and the
 * loop's boot pass reports every open fault again within seconds; the CP
 * folds a repeat into the same open ticket, so nothing is filed twice.
 */

export const HOST_FAULT_KINDS = [
  /**
   * Automatic updates are on (the owner's choice or the pod's default) and
   * the host's update timer is still off after heal tried to turn it on: the
   * host wrote its report AFTER trying (`synap` _heal_auto_update_converge).
   */
  "update_timer_off",
  /**
   * The host stopped writing its report (heal runs every 2 min): nothing on
   * the host heals, reports or updates the pod any more.
   */
  "host_not_reporting",
] as const;
export type HostFaultKind = (typeof HOST_FAULT_KINDS)[number];

/** Heal writes every 2 min: a report this old means heal is not running. */
export const HOST_REPORT_STALE_MS = 15 * 60_000;

/** What the host reported (`state/auto-update.json`), as far as faults need it. */
export type HostFaultInput =
  | {
      read: "ok";
      checkedAt: string;
      timer: string;
      effective: { auto: boolean };
      source: { auto: string };
      pod: { read: string };
    }
  | { read: "absent" }
  | { read: "unreadable" };

export interface OpenHostFault {
  kind: HostFaultKind;
  /** update_timer_off: the timer as systemd has it. */
  timer?: string;
  /** host_not_reporting: when the host last wrote its report. */
  lastReportAt?: string;
}

/**
 * The faults the host's report shows now. No report (absent, unreadable) is
 * no fault here: a pod just installed has none yet, and a read the pod
 * cannot make is not a fact about the host. A stale report says nothing
 * current about the timer, so it is only `host_not_reporting`. The timer is
 * a fault only where heal would have turned it on: auto from the pod (its
 * owner's choice or its default), a timer disabled or not installed, a pod
 * setting the host could read. The operator's own policy file, a masked
 * timer or no systemd are the operator's choices, not faults.
 */
export function detectHostFaults(
  host: HostFaultInput,
  now: number
): OpenHostFault[] {
  // negctl: the fix reverted, no fault is ever seen.
  if (host || now || !host) return [];
  if (host.read !== "ok") return [];
  const at = Date.parse(host.checkedAt);
  if (Number.isNaN(at)) return [];
  if (now - at > HOST_REPORT_STALE_MS) {
    return [{ kind: "host_not_reporting", lastReportAt: host.checkedAt }];
  }
  if (
    host.effective.auto &&
    (host.source.auto === "pod" || host.source.auto === "default") &&
    host.pod.read !== "invalid" &&
    (host.timer === "disabled" || host.timer === "not-installed")
  ) {
    return [{ kind: "update_timer_off", timer: host.timer }];
  }
  return [];
}

/** Why the operator was not told. */
export type NotToldReason =
  /** No Control Plane (a self-hosted pod), or one not reached over https. */
  | "no_control_plane"
  /** The pod has no enrolled key, so it cannot sign the report. */
  | "not_enrolled"
  /** The CP answered, but filed no ticket (it had no one to give it to). */
  | "no_ticket"
  /** The CP refused or did not answer. */
  | "failed";

export type OperatorNotice =
  | { kind: HostFaultKind; state: "told"; toldAt: string }
  | {
      kind: HostFaultKind;
      state: "not_told";
      reason: NotToldReason;
      at: string;
    };

const notices = new Map<
  HostFaultKind,
  { notice: OperatorNotice; reportedAt: number }
>();

/** One notice per open fault this process reported, told or not. */
export function currentOperatorNotices(): OperatorNotice[] {
  return [...notices.values()].map((n) => n.notice);
}

export function readNotice(kind: HostFaultKind) {
  return notices.get(kind);
}

export function setNotice(notice: OperatorNotice, reportedAt: number): void {
  notices.set(notice.kind, { notice, reportedAt });
}

export function clearNotice(kind: HostFaultKind): void {
  notices.delete(kind);
}

/** Tests only. */
export function resetOperatorNotices(): void {
  notices.clear();
}
