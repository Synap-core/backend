/**
 * Does an account hold a POD-HELD way in — a password or a passkey on its
 * Kratos identity, or an unused recovery code — as opposed to signing in only
 * through Synap Cloud (`oidc`)? ONE rule (`accountHasPodHeldFactor`) for
 * account recovery (apps/api `routers/account-recovery.ts`), the Kratos
 * settings hook (apps/api `webhooks/kratos.ts`) and the unlink confirm
 * (@synap/api `unlinkImpacts`), so they can never disagree.
 *
 * A password NOBODY EVER SET is not a way in (contract b64cc9f4, Pod item 2):
 * a federated identity is created with a random, unguessable password
 * (`resolveOrCreateKratosIdentity`, apps/api `routers/federation.ts`) because
 * the identity schema makes the email a login identifier only of the password
 * credential. Nobody knows that password, so it must not make the account
 * look like it has a pod-held factor. Two layers, both failing closed (when
 * in doubt, the password COUNTS):
 *
 *   (A) Identities created from Nov 2026 on carry, in `metadata_admin`, a
 *       fingerprint of the bootstrap password hash
 *       (`recordBootstrapPasswordFingerprint`). "Never set" = the current
 *       `hashed_password` still has that fingerprint. A person who sets a
 *       password changes the hash (new salt); the CP OIDC attach re-imports
 *       the SAME hash string (Kratos v1.3.1 `importPasswordCredentials` stores
 *       `hashed_password` as given), so it does not.
 *   (B) Identities with no fingerprint (created before (A)): created by a
 *       federated door (`metadata_public.createdVia`), AND the password
 *       credential was created within 60 s of the identity, AND it was never
 *       updated since (`updated_at` = `created_at` ± 1 s). Kratos v1.3.1
 *       re-inserts every credential row on ANY identity update, keeping a
 *       loaded `created_at` and moving `updated_at` (persister
 *       `UpdateIdentity` → `batch.Create`), so any later change to the
 *       identity — a password a person set included — fails (B) closed.
 */

import { createHash } from "node:crypto";

const kratosAdminUrl = () =>
  (process.env.KRATOS_ADMIN_URL || "http://localhost:4434").replace(/\/$/, "");

const KRATOS_TIMEOUT_MS = 8_000;

/** Kratos identity credential types that are a pod-held way in. */
const POD_HELD_CREDENTIAL_TYPES = new Set(["password", "passkey", "webauthn"]);

/**
 * `metadata_public.createdVia` of the identities the federation doors create
 * with a random password (apps/api `routers/federation.ts`).
 */
export const FEDERATED_IDENTITY_CREATED_VIA: ReadonlySet<string> = new Set([
  "federated-access-grant",
  "federated-initial-owner-bootstrap",
  "federated-initial-admin-bootstrap",
]);

/** The `metadata_admin` key holding the bootstrap password's fingerprint. */
export const BOOTSTRAP_PASSWORD_METADATA_KEY = "synapBootstrapPassword";

/** (B): the password credential was created this close to the identity. */
export const BOOTSTRAP_PASSWORD_CREATED_WITHIN_MS = 60_000;
/** (B): `updated_at` this close to `created_at` = never updated. */
const NEVER_UPDATED_TOLERANCE_MS = 1_000;
/**
 * (B) only reaches identities created BEFORE this instant. One residual path
 * remains in (B): an identity created without the cp attach, a person setting
 * a real password, then a later attach PUT (which re-imports the password and
 * resets both its timestamps), all inside one minute of the creation. Bounding
 * (B) to identities created before every pod writes (A) fingerprints (pods
 * update nightly) means the path can only ever concern an identity whose
 * history is already written, never a new one; after it, an identity with no
 * fingerprint (e.g. its fingerprint write failed) keeps its password counted.
 */
export const BOOTSTRAP_PASSWORD_FALLBACK_BEFORE_MS = Date.parse(
  "2027-01-01T00:00:00Z"
);

/** The fingerprint of a Kratos `hashed_password`: never the hash itself. */
export function passwordHashFingerprint(hashedPassword: string): string {
  return `sha256:${createHash("sha256").update(hashedPassword).digest("hex")}`;
}

type KratosIdentityBody = {
  created_at?: unknown;
  metadata_public?: unknown;
  metadata_admin?: unknown;
  credentials?: Record<string, unknown>;
};

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function time(value: unknown): number | null {
  if (typeof value !== "string") return null;
  const t = Date.parse(value);
  return Number.isFinite(t) ? t : null;
}

/**
 * Is the identity's password the random one a federated door created, never
 * set by anyone since? Needs the identity read WITH `include_credential=
 * password` for (A). Anything missing or unreadable answers false: the
 * password then counts as a pod-held factor.
 */
export function passwordNeverSet(identity: unknown): boolean {
  const body = record(identity) as KratosIdentityBody | null;
  const password = record(body?.credentials?.password);
  if (!body || !password) return false;

  const marker = record(body.metadata_admin)?.[BOOTSTRAP_PASSWORD_METADATA_KEY];
  if (marker !== undefined) {
    // (A) A marker exists: it alone decides, never the (B) fallback.
    const recorded = record(marker)?.fingerprint;
    const hashed = record(password.config)?.hashed_password;
    return (
      typeof recorded === "string" &&
      typeof hashed === "string" &&
      hashed.length > 0 &&
      passwordHashFingerprint(hashed) === recorded
    );
  }

  // (B) An identity created before (A).
  const createdVia = record(body.metadata_public)?.createdVia;
  if (
    typeof createdVia !== "string" ||
    !FEDERATED_IDENTITY_CREATED_VIA.has(createdVia)
  ) {
    return false;
  }
  const identityCreated = time(body.created_at);
  const passwordCreated = time(password.created_at);
  const passwordUpdated = time(password.updated_at);
  if (
    identityCreated === null ||
    passwordCreated === null ||
    passwordUpdated === null ||
    identityCreated >= BOOTSTRAP_PASSWORD_FALLBACK_BEFORE_MS
  ) {
    return false;
  }
  return (
    Math.abs(passwordCreated - identityCreated) <=
      BOOTSTRAP_PASSWORD_CREATED_WITHIN_MS &&
    Math.abs(passwordUpdated - passwordCreated) <= NEVER_UPDATED_TOLERANCE_MS
  );
}

/**
 * From a Kratos admin `GET /admin/identities/{id}?include_credential=password`
 * body: does the identity hold a pod-held credential? (`credentials` is a map
 * keyed by type.) A password nobody ever set ({@link passwordNeverSet}) does
 * not count.
 */
export function identityHasPodHeldCredential(identity: unknown): boolean {
  const creds = (identity as { credentials?: Record<string, unknown> } | null)
    ?.credentials;
  if (!creds || typeof creds !== "object") return false;
  return Object.keys(creds).some(
    (type) =>
      POD_HELD_CREDENTIAL_TYPES.has(type) &&
      !(type === "password" && passwordNeverSet(identity))
  );
}

/**
 * Kratos admin identity read → does it hold a password / passkey? Reads the
 * password credential's config (`include_credential=password`: its hash, for
 * the never-set rule); nothing here logs or returns it. Throws on a failed
 * read.
 */
export async function kratosIdentityHasPodHeldCredential(
  identityId: string
): Promise<boolean> {
  const res = await fetch(
    `${kratosAdminUrl()}/admin/identities/${encodeURIComponent(identityId)}?include_credential=password`,
    { signal: AbortSignal.timeout(KRATOS_TIMEOUT_MS) }
  );
  if (res.status === 404) return false;
  if (!res.ok) throw new Error(`Kratos identity read failed: ${res.status}`);
  return identityHasPodHeldCredential(await res.json());
}

/**
 * Right after a federated door CREATED an identity with its random password:
 * record that password's fingerprint in `metadata_admin` (layer (A) of
 * {@link passwordNeverSet}). Kratos admin read of the hash, then a JSON-patch
 * of `metadata_admin` (which keeps the credentials). Best-effort: never
 * throws; on failure the identity simply falls back to layer (B).
 */
export async function recordBootstrapPasswordFingerprint(
  identityId: string,
  now: Date = new Date()
): Promise<{ ok: true } | { ok: false; reason: string }> {
  const base = `${kratosAdminUrl()}/admin/identities/${encodeURIComponent(identityId)}`;
  try {
    const read = await fetch(`${base}?include_credential=password`, {
      signal: AbortSignal.timeout(KRATOS_TIMEOUT_MS),
    });
    if (!read.ok) return { ok: false, reason: `read:${read.status}` };
    const body = record(await read.json().catch(() => null));
    const hashed = record(
      record(record(body?.credentials)?.password)?.config
    )?.hashed_password;
    if (typeof hashed !== "string" || hashed.length === 0) {
      return { ok: false, reason: "no-password-hash" };
    }
    const metadataAdmin = record(body?.metadata_admin) ?? {};
    const patch = await fetch(base, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify([
        {
          op: "add",
          path: "/metadata_admin",
          value: {
            ...metadataAdmin,
            [BOOTSTRAP_PASSWORD_METADATA_KEY]: {
              fingerprint: passwordHashFingerprint(hashed),
              recordedAt: now.toISOString(),
            },
          },
        },
      ]),
      signal: AbortSignal.timeout(KRATOS_TIMEOUT_MS),
    });
    if (!patch.ok) return { ok: false, reason: `patch:${patch.status}` };
    return { ok: true };
  } catch {
    return { ok: false, reason: "network" };
  }
}

/**
 * THE pod-held-factor rule: a password or passkey on the Kratos identity, or
 * an unused recovery code. The credential is read first and answers on its
 * own; the codes are read only without one. The codes read is injected:
 * recovery codes live in @synap/database (per Pod account), which this package
 * does not import. A failed read throws — "could not tell" is never "no
 * factor".
 */
export async function accountHasPodHeldFactor(
  identityId: string,
  reads: {
    podHeldCredential(identityId: string): Promise<boolean>;
    /** This identity's Pod account's unused codes (0 without an account). */
    unusedRecoveryCodes(): Promise<number>;
  }
): Promise<boolean> {
  if (await reads.podHeldCredential(identityId)) return true;
  return (await reads.unusedRecoveryCodes()) > 0;
}
