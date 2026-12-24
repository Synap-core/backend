/**
 * The owner's Synap Cloud trust (`pod_settings.settings.accountRecovery.
 * cloudTrust`): the ONE reader. `off` is the pod-wide "Allow sign-in with
 * Synap Cloud" switch turned off (ADDENDUM 2026-10-23). Read by the
 * account-recovery routes, the Kratos hooks (registration gate, login, settings
 * guard) and sign-in discovery, so they can never disagree. Its own module so
 * a reader does not pull the account-recovery dependencies in. A failed read
 * THROWS; an absent or unknown value is the default.
 */
import { and, drizzleSql, eq, getDb } from "@synap/database";
import { podSettings } from "@synap/database/schema";
import {
  DEFAULT_CLOUD_TRUST,
  isCloudTrustMode,
  type CloudTrustMode,
} from "@synap-core/types/account-recovery";

export async function readCloudTrust(): Promise<CloudTrustMode> {
  return (await readCloudSignInSettings()).trust;
}

/**
 * The Cloud trust and the pod's Synap Cloud issuer (the CP-pushed
 * `federationOidcClient.issuer`), from ONE read of the settings row: a door
 * that takes a Synap Cloud assertion (the identity-link ceremony) refuses it
 * when the owner turned Synap Cloud off. A failed read THROWS.
 */
export async function readCloudSignInSettings(): Promise<{
  trust: CloudTrustMode;
  federationIssuer: string | null;
}> {
  const db = await getDb();
  const [row] = await db
    .select({ settings: podSettings.settings })
    .from(podSettings)
    .orderBy(podSettings.createdAt)
    .limit(1);
  const settings = row?.settings as
    | {
        accountRecovery?: { cloudTrust?: unknown };
        federationOidcClient?: { issuer?: unknown };
      }
    | undefined;
  const value = settings?.accountRecovery?.cloudTrust;
  const issuer = settings?.federationOidcClient?.issuer;
  return {
    trust: isCloudTrustMode(value) ? value : DEFAULT_CLOUD_TRUST,
    federationIssuer:
      typeof issuer === "string" && issuer.trim() ? issuer : null,
  };
}

/**
 * The bootstrap's recovery choice (contract b64cc9f4, Pod item 3): the
 * issuer's `initial-owner-bootstrap` assertion may carry `cloudTrust`; it is
 * written ONLY when the pod has no Cloud trust stored yet, so it never
 * overrides the owner's own choice (and a retried bootstrap after the owner
 * changed it changes nothing). The guard is in the UPDATE itself. Returns
 * whether it wrote. A failed write THROWS.
 */
export async function writeCloudTrustIfUnset(
  mode: CloudTrustMode,
  now: Date = new Date()
): Promise<boolean> {
  const db = await getDb();
  const value = JSON.stringify({
    cloudTrust: mode,
    updatedAt: now.toISOString(),
  });
  const [existing] = await db
    .select({ id: podSettings.id })
    .from(podSettings)
    .orderBy(podSettings.createdAt)
    .limit(1);
  if (!existing) {
    await db
      .insert(podSettings)
      .values({ settings: { accountRecovery: JSON.parse(value) } });
    return true;
  }
  const written = await db
    .update(podSettings)
    .set({
      settings: drizzleSql`jsonb_set(
        coalesce(${podSettings.settings}, '{}'::jsonb),
        '{accountRecovery}',
        coalesce(${podSettings.settings} -> 'accountRecovery', '{}'::jsonb) || ${value}::jsonb,
        true
      )`,
      updatedAt: now,
    })
    .where(
      and(
        eq(podSettings.id, existing.id),
        drizzleSql`(${podSettings.settings} -> 'accountRecovery' ->> 'cloudTrust') is null`
      )
    )
    .returning({ id: podSettings.id });
  return written.length > 0;
}
