/**
 * The session marks every privileged door rules on: was this session proven by
 * a factor the POD holds (not Synap Cloud alone), and did its person sign in
 * within the privileged window (15 min, Kratos'
 * `privileged_session_max_age`)? Moved here from apps/api's
 * account-recovery/policy.ts (which re-exports it unchanged) so a tRPC door in
 * this package asks the SAME rule as the recovery kit and account recovery
 * (backups.setPlan's weakening moves, W2a), never a second copy.
 *
 * Pure.
 */

/** Kratos v1.3.1 `session.authentication_methods[]` (session/session.go). */
export interface KratosAuthenticationMethod {
  method?: string;
  provider?: string;
  completed_at?: string;
}

export interface KratosSessionLike {
  /** The Kratos session id: what a passkey grant is bound to (`presenceSessionKey`). */
  id?: string;
  active?: boolean;
  authenticated_at?: string;
  authentication_methods?: KratosAuthenticationMethod[] | null;
  identity?: { id?: string; traits?: { email?: string } } | null;
}

/**
 * Factors the POD holds (identity/credentials.go CredentialsType values). An
 * `oidc` method is the Cloud; anything not listed is treated as not pod-held.
 */
const POD_HELD_METHODS = new Set([
  "password",
  "passkey",
  "webauthn",
  "totp",
  "lookup_secret",
  "code",
  "code_recovery",
  "link_recovery",
]);

/**
 * True when nothing in this session was proven by a pod-held factor. A session
 * with no recorded methods is treated as Cloud-only: it cannot prove otherwise.
 */
export function sessionIsCloudOnly(session: KratosSessionLike): boolean {
  const methods = session.authentication_methods ?? [];
  return !methods.some((m) => POD_HELD_METHODS.has(m.method ?? ""));
}

/** Kratos' `selfservice.flows.settings.privileged_session_max_age` (synap: 15m). */
export const PRIVILEGED_SESSION_MAX_AGE_MS = 15 * 60 * 1000;

export function sessionIsPrivileged(
  session: KratosSessionLike,
  now: Date,
  maxAgeMs: number = PRIVILEGED_SESSION_MAX_AGE_MS
): boolean {
  const at = session.authenticated_at
    ? Date.parse(session.authenticated_at)
    : NaN;
  if (!Number.isFinite(at)) return false;
  return now.getTime() - at <= maxAgeMs;
}

/**
 * A Synap app's DEVICE session (`appSessionMiddleware`, a `synap_pd_…` token).
 * It carries no Kratos methods; its `device.authTime` is when its person last
 * presented a credential AT this pod (`kratosCredentialTime` at consent: never
 * a federated Synap Cloud sign-in), moved only by a step-up, never by a
 * refresh.
 */
export interface DeviceSessionLike {
  device?: { authTime?: Date | string | null } | null;
}

/**
 * The two marks the recovery doors rule on, for a Kratos session or a
 * device session. A device's honest equivalents, from its step-up clock:
 *   - privileged: that clock is within `PRIVILEGED_SESSION_MAX_AGE_MS`, the
 *     window a Kratos session gets (a stale device answers `reauth_required`;
 *     the app steps up — `/authorize` with `prompt=login` — and retries);
 *   - Cloud-only: it has no such clock (its consenting session was proven by
 *     Synap Cloud alone), since the clock is only ever a pod credential's time.
 */
export function sessionMarks(
  session: KratosSessionLike & DeviceSessionLike,
  now: Date,
  maxAgeMs: number = PRIVILEGED_SESSION_MAX_AGE_MS
): { privileged: boolean; cloudOnly: boolean } {
  if (!session.device) {
    return {
      privileged: sessionIsPrivileged(session, now, maxAgeMs),
      cloudOnly: sessionIsCloudOnly(session),
    };
  }
  const at = session.device.authTime
    ? new Date(session.device.authTime).getTime()
    : NaN;
  if (!Number.isFinite(at)) return { privileged: false, cloudOnly: true };
  const age = now.getTime() - at;
  return { privileged: age >= 0 && age <= maxAgeMs, cloudOnly: false };
}
