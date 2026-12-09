/**
 * Who may change how an account signs in — founder decision R1 (2026-10-04):
 * Synap Cloud may SIGN IN by default; RECOVERY is opt-in by the owner.
 *
 * "Recovery" here means changing a sign-in method: a password, a passkey, the
 * account's email, or its recovery codes. A session proven by Synap Cloud
 * alone (Kratos `oidc` provider `cp`) may do that only when:
 *   - the owner set Cloud trust to `sign_in_recovery`, or
 *   - the account holds NO pod-held way in yet (no password, passkey or
 *     recovery codes). Most owners first arrive through Synap Cloud; refusing
 *     them their FIRST pod-held factor would leave them nothing to recover
 *     with, and grants Cloud nothing it does not already have.
 *
 * Pure — the Kratos settings hook (`webhooks/kratos-cloud-trust.ts`) and the
 * pod's own endpoints (`routers/account-recovery.ts`) share it, so the two
 * doors can never disagree.
 */

import type { CloudTrustMode } from "@synap-core/types/account-recovery";

// The session marks (Cloud-only, privileged, the 15-min window) live in
// @synap/api (account-recovery/session-marks.ts, subpath export
// `@synap/api/session-marks`) so a tRPC door asks the same rule; re-exported
// here so every caller of this file stays as it was.
import type {
  DeviceSessionLike,
  KratosSessionLike,
} from "@synap/api/session-marks";
export {
  PRIVILEGED_SESSION_MAX_AGE_MS,
  sessionIsCloudOnly,
  sessionIsPrivileged,
  sessionMarks,
  type DeviceSessionLike,
  type KratosAuthenticationMethod,
  type KratosSessionLike,
} from "@synap/api/session-marks";

export type CredentialChangeDecision =
  | { allow: true; via: "pod_factor" | "cloud_trusted" | "first_factor" }
  | { allow: false; reason: "cloud_session_not_allowed" };

export function decideCredentialChange(input: {
  trust: CloudTrustMode;
  cloudOnly: boolean;
  accountHasPodHeldFactor: boolean;
}): CredentialChangeDecision {
  if (!input.cloudOnly) return { allow: true, via: "pod_factor" };
  if (input.trust === "sign_in_recovery") {
    return { allow: true, via: "cloud_trusted" };
  }
  if (!input.accountHasPodHeldFactor) {
    return { allow: true, via: "first_factor" };
  }
  return { allow: false, reason: "cloud_session_not_allowed" };
}

/**
 * May this session READ a secret the pod holds for its owner (the restic
 * recovery kit, which opens every backup)? Same Cloud rule as a credential
 * change, minus the `first_factor` exception: handing a Cloud-only session
 * its first pod factor gives the Cloud nothing it did not have, but handing
 * it the kit would let the Control Plane read the backups it must never read.
 * With `sign_in_recovery` the owner already trusts the Cloud to take the
 * account over, so the kit adds nothing.
 */
export function decideOwnerSecretRead(input: {
  trust: CloudTrustMode;
  cloudOnly: boolean;
}): { allow: true } | { allow: false; reason: "cloud_session_not_allowed" } {
  if (!input.cloudOnly || input.trust === "sign_in_recovery") {
    return { allow: true };
  }
  return { allow: false, reason: "cloud_session_not_allowed" };
}

/**
 * Did the person present a credential AT this pod within `seconds` (the
 * recovery ladder: what a FIRST proof factor rests on, like
 * presence.totp.begin)? A Synap app's device answers with its step-up clock
 * (set only by a real pod sign-in); a Kratos session with `credentialTime`
 * (`kratosCredentialTime`: never a federated Synap Cloud sign-in, whose
 * `authenticated_at` a silent re-login moves).
 */
export function signedInAtPodWithin(
  session: KratosSessionLike & DeviceSessionLike,
  credentialTime: (session: KratosSessionLike) => Date | null,
  now: Date,
  seconds: number
): boolean {
  const at = session.device
    ? session.device.authTime
      ? new Date(session.device.authTime)
      : null
    : credentialTime(session);
  if (!at || Number.isNaN(at.getTime())) return false;
  return now.getTime() - at.getTime() <= seconds * 1000;
}
