/**
 * Two facts about HOW a person signs in, for the caller only
 * (`presence.factors`): do they hold a password they set, and is their
 * account linked to Synap Cloud. Pod admin's "Keep your access" asks for a
 * password backup exactly when the person signs in with Synap Cloud and has
 * none.
 *
 * Both come from the person's Kratos identity (the one place credentials
 * live):
 *   - `hasPassword` follows the ONE rule the pod already uses for "a password
 *     someone set" (`passwordNeverSet`, `@synap/auth`): a Synap Cloud joiner
 *     carries a random password nobody knows, which is NOT a password;
 *   - `cloudLinked` is an `oidc` credential of the Synap Cloud provider.
 *
 * Nothing secret leaves this file: the password hash is read to be compared,
 * never returned or logged. A failed read throws; it is never "no password"
 * and never "has one".
 */
import { kratosAdmin, passwordNeverSet } from "@synap/auth";

/** The Kratos OIDC provider id of Synap Cloud sign-in (`kratos/oidc.cp.jsonnet`). */
const CP_OIDC_PROVIDER = "cp";

export interface SignInFacts {
  /** A password the person set (not the random one a Cloud join creates). */
  hasPassword: boolean;
  /** The account signs in with Synap Cloud. */
  cloudLinked: boolean;
}

/**
 * What `presence.factors` returns: the same two facts, or null when the
 * Kratos read failed (unmeasured, never false).
 */
export interface SignInFactsRead {
  hasPassword: boolean | null;
  cloudLinked: boolean | null;
}

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/**
 * A Kratos admin identity body (read with `include_credential=password` and
 * `oidc`) → the two facts. Pure.
 */
export function signInFactsFromIdentity(identity: unknown): SignInFacts {
  const credentials = record(record(identity)?.credentials);
  const hasPassword =
    credentials?.password !== undefined && !passwordNeverSet(identity);

  const oidc = record(credentials?.oidc);
  const providers = record(oidc?.config)?.providers;
  const identifiers = oidc?.identifiers;
  const cloudLinked =
    (Array.isArray(providers) &&
      providers.some((p) => record(p)?.provider === CP_OIDC_PROVIDER)) ||
    (Array.isArray(identifiers) &&
      identifiers.some(
        (i) => typeof i === "string" && i.startsWith(`${CP_OIDC_PROVIDER}:`)
      ));
  return { hasPassword, cloudLinked };
}

/** The caller's two facts, read from Kratos. Throws on a failed read. */
export async function readSignInFacts(userId: string): Promise<SignInFacts> {
  const { data } = await kratosAdmin.getIdentity({
    id: userId,
    includeCredential: ["password", "oidc"],
  });
  return signInFactsFromIdentity(data);
}
