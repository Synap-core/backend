/**
 * Pod account recovery — the wire contract every surface builds against
 * (pod-admin, Relay, the desktop app). The pod's `apps/api`
 * `routers/account-recovery.ts` is the ONE implementation; this module only
 * names its shapes, so a client and the pod can never disagree on a field.
 *
 * Endpoints (all under the pod's public API origin):
 *
 *   GET  /api/account-recovery/doors        unauthenticated → {@link RecoveryDoors}
 *   POST /api/account-recovery/redeem       unauthenticated, {@link RedeemRecoveryCodeRequest}
 *                                           → 200 {@link RedeemRecoveryCodeSuccess}
 *                                           | 401/429/503 {@link AccountRecoveryError}
 *   GET  /api/account-recovery/status       session → {@link AccountRecoveryStatus}
 *   POST /api/account-recovery/codes        session, privileged, {@link GenerateRecoveryCodesRequest}
 *                                           (a proof of presence when the person holds a factor)
 *                                           → {@link GeneratedRecoveryCodes}
 *   PUT  /api/account-recovery/cloud-trust  session, privileged, pod admin,
 *                                           {@link SetCloudTrustRequest} → {@link AccountRecoveryStatus}
 *   POST /api/federation/account-access     issuer assertion → {@link AccountAccessSuccess}
 *                                           | {@link AccountAccessError}
 *
 * Pure + dependency-free — safe in browser, React Native, Node and Next.js.
 */

/**
 * What Synap Cloud (the Kratos `cp` OIDC provider) may do on this pod. Owner
 * set: sign-in by default, recovery opt-in.
 *
 *   off              — "Continue with Synap Cloud" is refused at login.
 *   sign_in          — Cloud signs you in, but a Cloud-only session cannot
 *                      change a sign-in method or recovery codes.
 *   sign_in_recovery — Cloud signs you in AND can recover the account.
 */
export const CLOUD_TRUST_MODES = [
  "off",
  "sign_in",
  "sign_in_recovery",
] as const;
export type CloudTrustMode = (typeof CLOUD_TRUST_MODES)[number];
export const DEFAULT_CLOUD_TRUST: CloudTrustMode = "sign_in";

export function isCloudTrustMode(value: unknown): value is CloudTrustMode {
  return (
    typeof value === "string" &&
    (CLOUD_TRUST_MODES as readonly string[]).includes(value)
  );
}

/**
 * The ONE label set for Cloud trust (pod-admin, Relay, the desktop app):
 * a short label and the consequence, in the order a picker shows them.
 */
export const CLOUD_TRUST_OPTIONS: ReadonlyArray<{
  mode: CloudTrustMode;
  label: string;
  detail: string;
}> = [
  {
    mode: "off",
    label: "Off",
    detail:
      'Synap Cloud can\'t sign anyone in to this pod, and invitations no longer offer "Continue with Synap Cloud".',
  },
  {
    mode: "sign_in",
    label: "Sign in",
    detail:
      "Synap Cloud signs you in. Changing a password or recovery codes needs this pod's own sign-in.",
  },
  {
    mode: "sign_in_recovery",
    label: "Sign in and recover",
    detail:
      "Synap Cloud can also recover accounts here. Whoever controls your Synap Cloud account can take over this one.",
  },
];

/** Ten codes per batch; regenerating replaces the whole batch. */
export const RECOVERY_CODE_COUNT = 10;
/** 16 Crockford base32 symbols = 80 bits of entropy per code. */
export const RECOVERY_CODE_LENGTH = 16;
/** Crockford base32: no I, L, O, U — read aloud and typed without confusion. */
export const CROCKFORD_ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

/**
 * Canonical form of a typed code: upper-case, separators dropped, and the
 * Crockford look-alikes folded (I/L → 1, O → 0). Returns null for anything
 * that cannot be a code, so a client can refuse it before a round-trip.
 */
export function normalizeRecoveryCode(input: string): string | null {
  const folded = input
    .toUpperCase()
    .replace(/[\s-]/g, "")
    .replace(/[IL]/g, "1")
    .replace(/O/g, "0");
  if (folded.length !== RECOVERY_CODE_LENGTH) return null;
  for (const ch of folded) {
    if (!CROCKFORD_ALPHABET.includes(ch)) return null;
  }
  return folded;
}

/** Display form: `XXXX-XXXX-XXXX-XXXX`. */
export function formatRecoveryCode(code: string): string {
  return code.replace(/(.{4})(?=.)/g, "$1-");
}

/** Which "Can't sign in?" doors work on THIS pod (unauthenticated read). */
export interface RecoveryDoors {
  /** At least one account on this pod holds unused recovery codes. */
  recoveryCode: boolean;
  /** The pod's mail courier is a real relay, so "Email me a code" delivers. */
  email: boolean;
  /** The owner lets Synap Cloud recover accounts AND Cloud sign-in is wired. */
  cloud: boolean;
  /**
   * Synap Cloud sign-in is wired here and the owner has not turned it off
   * (`cloudTrust` is not `off`), whether or not it may also recover. With no
   * door above, a person whose account has no password yet signs in with
   * Synap Cloud and sets one in Security (contract b64cc9f4, Pod item 6).
   * Optional: older pods omit it (read as false).
   */
  cloudSignIn?: boolean;
  /**
   * THE Pod Console origin (`POD_ADMIN_URL`, validated), e.g.
   * `https://pod-admin.example.org` — no trailing slash. It is the origin of
   * EVERY client door into the console, not only recovery: read it with
   * `publishedConsoleOrigin` and build links with `consoleHref`
   * (`@synap-core/types/console`), e.g. `/recovery` (the hub),
   * `/settings/security`, `/review?type=access&focus=<id>`.
   * ABSENT when the pod has no valid admin URL configured: never guessed, and
   * its absence never fails `/doors`. Older pods omit it too. No origin → the
   * client shows no console link.
   */
  podAdminUrl?: string;
}

export interface RedeemRecoveryCodeRequest {
  email: string;
  /** As typed — the pod normalizes with {@link normalizeRecoveryCode}. */
  code: string;
}

export interface RedeemRecoveryCodeSuccess {
  ok: true;
  /**
   * Open this in a browser (Relay: the system auth session). It is pod-admin's
   * `/recovery?flow=<id>#code=<one-time code>`: the page reads the fragment,
   * completes the Kratos recovery flow, and lands in a privileged
   * `/settings/security` to set a new password. Single use, short-lived.
   */
  continueUrl: string;
  /** When the one-time Kratos recovery flow behind `continueUrl` expires. */
  expiresAt: string;
  /** The account's other sessions were signed out before this answer. */
  sessionsRevoked: boolean;
}

/**
 * `invalid_code` is the ONE answer for a wrong email, a wrong code, a used code
 * and an account with no codes — never distinguish them (enumeration).
 */
export type AccountRecoveryErrorCode =
  | "invalid_code"
  | "rate_limited"
  | "recovery_unavailable"
  | "invalid_request"
  | "unauthorized"
  | "reauth_required"
  | "cloud_session_not_allowed"
  | "forbidden"
  /** Turning Cloud sign-in off would lock out an owner who signs in only with Synap Cloud. */
  | "owner_needs_pod_sign_in"
  /**
   * New recovery codes when the person already holds a proof factor: they
   * prove presence (`@synap-core/types/presence`, request `recovery_codes`,
   * id = their user id) and send it as `presence` in the body. `reasonCode`
   * says which presence refusal it is.
   */
  | "presence_required";

export interface AccountRecoveryError {
  ok: false;
  error: AccountRecoveryErrorCode;
  message: string;
  /** With `presence_required`: the presence refusal (`PRESENCE_REQUIRED`, `PRESENCE_INVALID`, …). */
  reasonCode?: string;
}

/** `POST /api/account-recovery/codes`'s body. */
export interface GenerateRecoveryCodesRequest {
  /** A proof of presence for `recovery_codes:<user id>`, when the person holds a factor. */
  presence?: unknown;
}

export interface AccountRecoveryStatus {
  recoveryCodes: {
    /** An unused batch exists for the signed-in account. */
    set: boolean;
    remaining: number;
    total: number;
    /** ISO timestamp of the current batch; null when none was ever made. */
    createdAt: string | null;
  };
  courier: {
    /** Mail actually leaves the pod (a real SMTP relay, not the catch-all). */
    configured: boolean;
    status: "configured" | "catchall" | "unknown";
  };
  cloud: {
    trust: CloudTrustMode;
    /** Synap Cloud sign-in is wired on this pod (a CP OIDC client exists). */
    available: boolean;
    /** The caller may change `trust` (pod admin). */
    canEdit: boolean;
  };
  session: {
    /** Signed in within Kratos' privileged window (15 min). */
    privileged: boolean;
    /** This session was proven by Synap Cloud alone (no pod-held factor). */
    cloudOnly: boolean;
    /** The caller may create codes / change trust right now. */
    canManage: boolean;
  };
  /**
   * The signed-in ACCOUNT, whatever proved this session: does it hold a
   * pod-held way in (a password someone set, a passkey, unused recovery
   * codes; the one rule `accountHasPodHeldFactor`)? `false` = its only way
   * in is Synap Cloud: pod admin offers a passkey right after that sign-in.
   * Absent from a pod older than this field: read as unknown.
   */
  account?: {
    podHeldFactor: boolean;
  };
}

export interface GeneratedRecoveryCodes {
  ok: true;
  /** Shown ONCE, display-formatted. The pod keeps only hashes. */
  codes: string[];
  createdAt: string;
}

export interface SetCloudTrustRequest {
  mode: CloudTrustMode;
}

/**
 * Provider account access — `POST /api/federation/account-access` (pod
 * contract b64cc9f4, item 4). The issuer this pod federates with (the
 * provider behind "Continue with …") asks the pod for a one-time recovery
 * link for ONE person, found only by its federated identity link (issuer +
 * `sub`). Allowed only while the owner's trust is `sign_in_recovery`.
 *
 *   Authorization: Bearer <issuer assertion>, claims `iss`, `sub`, `aud`,
 *   `jti`, `iat`, `exp` (at most 5 minutes), `type: "federated_assertion"`,
 *   `purpose`: {@link ACCOUNT_ACCESS_PURPOSE}, `intent`:
 *   {@link AccountAccessIntent}, `commandId`.
 *
 *   200 {@link AccountAccessSuccess}
 *   401 / 404 / 409 / 429 / 503 {@link AccountAccessError}
 *
 * A pod older than this door answers 404 with no JSON `ok`: a caller reads a
 * 404 without `ok: false` as "pod too old".
 */
export const ACCOUNT_ACCESS_PURPOSE = "account-access" as const;

/** `setup`: a first password; `recover`: a person who lost theirs. */
export const ACCOUNT_ACCESS_INTENTS = ["setup", "recover"] as const;
export type AccountAccessIntent = (typeof ACCOUNT_ACCESS_INTENTS)[number];

export function isAccountAccessIntent(
  value: unknown
): value is AccountAccessIntent {
  return (
    typeof value === "string" &&
    (ACCOUNT_ACCESS_INTENTS as readonly string[]).includes(value)
  );
}

export interface AccountAccessSuccess {
  ok: true;
  /**
   * Pod admin's `/recovery?flow=<id>#code=<one-time code>` (the same shape as
   * {@link RedeemRecoveryCodeSuccess.continueUrl}): it lands in a privileged
   * `/settings/security`. Single use; never log or store it.
   */
  continueUrl: string;
  /** When the one-time Kratos recovery flow behind `continueUrl` expires. */
  expiresAt: string;
}

/**
 *   invalid_assertion    401  bad, expired or replayed assertion
 *   issuer_not_trusted   401  not an approved issuer, or not the issuer this
 *                             pod federates with
 *   recovery_not_allowed 409  the owner's trust is not `sign_in_recovery`
 *   unknown_account      404  no person linked to this issuer subject
 *   rate_limited         429  too many links for this person
 *   recovery_unavailable 503  the pod could not answer (retry later)
 */
export type AccountAccessErrorCode =
  | "invalid_assertion"
  | "issuer_not_trusted"
  | "recovery_not_allowed"
  | "unknown_account"
  | "rate_limited"
  | "recovery_unavailable";

export interface AccountAccessError {
  ok: false;
  error: AccountAccessErrorCode;
  message: string;
}

export * from "./marks.js";
