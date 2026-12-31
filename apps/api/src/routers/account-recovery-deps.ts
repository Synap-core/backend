/**
 * Real dependencies for `createAccountRecoveryRouter` and the Kratos
 * Cloud-trust hooks. Every decision lives in `account-recovery.ts` /
 * `../account-recovery/policy.ts`; this file only talks to Postgres and the
 * Kratos ADMIN API (loopback / compose network only — never routed publicly).
 *
 * Nothing here logs a request or response body: the Kratos recovery answer
 * carries a one-time code.
 */

import { randomUUID } from "node:crypto";
import { courierStatus, kratosIdentityHasPodHeldCredential } from "@synap/auth";
import {
  appSessionMiddleware,
  assertPresenceForRequest,
  describeFault,
  hasProofFactor,
  isPodAdmin,
  kratosCredentialTime,
  recordServerFault,
  refuseGuestSession,
  runAsBrowserPerson,
} from "@synap/api";
import {
  PRESENCE_ENROLL_FRESH_SECONDS,
  presenceProofSchema,
} from "@synap-core/types/presence";
import { TRPCError } from "@trpc/server";
import {
  AccountRecoveryCodeRepository,
  EventRepository,
  drizzleSql,
  eq,
  getDb,
  sql,
} from "@synap/database";
import {
  podSettings,
  users,
  workspaceMembers,
  workspaces,
} from "@synap/database/schema";
import { createUnifiedEvent } from "@synap/jobs";
import { createLogger } from "@synap-core/core";
import type { CloudTrustMode } from "@synap-core/types/account-recovery";
import { readCloudTrust } from "../cloud-trust.js";
import { signedInAtPodWithin } from "../account-recovery/policy.js";
import {
  POD_ADMIN_ROLES,
  POD_ADMIN_SYSTEM_SLUG,
} from "@synap-core/types/console";
import { configuredPodAdminBase } from "../pod-admin-config.js";
import { readFederationOidcIssuer } from "./federation.js";
import {
  KRATOS_RECOVERY_EXPIRES_IN,
  type AccountRecoveryDeps,
  type KratosRecoveryLink,
  type NewCodesRefusal,
  type NewCodesSession,
  type PodAccount,
} from "./account-recovery.js";

const logger = createLogger({ module: "account-recovery" });

function kratosAdminUrl(): string {
  return (process.env.KRATOS_ADMIN_URL || "http://localhost:4434").replace(
    /\/$/,
    ""
  );
}

const KRATOS_TIMEOUT_MS = 8_000;

async function accountWhere(
  where: ReturnType<typeof drizzleSql>
): Promise<PodAccount | null> {
  const db = await getDb();
  const [row] = await db
    .select({ id: users.id, kratosIdentityId: users.kratosIdentityId })
    .from(users)
    .where(where)
    .limit(1);
  if (!row) return null;
  return { userId: row.id, identityId: row.kratosIdentityId || row.id };
}

/** `pod_settings.settings.accountRecovery` — the owner's Cloud trust choice. */
export { readCloudTrust };

async function writeCloudTrust(mode: CloudTrustMode): Promise<void> {
  const db = await getDb();
  const value = { cloudTrust: mode, updatedAt: new Date().toISOString() };
  const [existing] = await db
    .select({ id: podSettings.id })
    .from(podSettings)
    .orderBy(podSettings.createdAt)
    .limit(1);
  if (existing) {
    await db
      .update(podSettings)
      .set({
        settings: drizzleSql`jsonb_set(
          coalesce(${podSettings.settings}, '{}'::jsonb),
          '{accountRecovery}',
          ${JSON.stringify(value)}::jsonb,
          true
        )`,
        updatedAt: new Date(),
      })
      .where(eq(podSettings.id, existing.id));
  } else {
    await db
      .insert(podSettings)
      .values({ settings: { accountRecovery: value } });
  }
}

async function createKratosRecovery(
  identityId: string
): Promise<KratosRecoveryLink> {
  const res = await fetch(`${kratosAdminUrl()}/admin/recovery/code`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      identity_id: identityId,
      expires_in: KRATOS_RECOVERY_EXPIRES_IN,
      flow_type: "browser",
    }),
    signal: AbortSignal.timeout(KRATOS_TIMEOUT_MS),
  });
  // Status only — the body of a success carries the one-time code.
  if (res.status !== 201) {
    throw new Error(`Kratos recovery code failed: ${res.status}`);
  }
  const body = (await res.json()) as {
    recovery_link?: unknown;
    recovery_code?: unknown;
    expires_at?: unknown;
  };
  if (
    typeof body.recovery_link !== "string" ||
    typeof body.recovery_code !== "string"
  ) {
    throw new Error("Kratos recovery code answer is malformed");
  }
  return {
    recoveryLink: body.recovery_link,
    recoveryCode: body.recovery_code,
    expiresAt:
      typeof body.expires_at === "string"
        ? body.expires_at
        : new Date(Date.now() + 15 * 60 * 1000).toISOString(),
  };
}

async function revokeIdentitySessions(identityId: string): Promise<void> {
  const res = await fetch(
    `${kratosAdminUrl()}/admin/identities/${encodeURIComponent(identityId)}/sessions`,
    { method: "DELETE", signal: AbortSignal.timeout(KRATOS_TIMEOUT_MS) }
  );
  if (res.status !== 204) {
    throw new Error(`Kratos session revoke failed: ${res.status}`);
  }
}

// THE pod-admin predicate (`@synap/api`), re-exported for this file's siblings.
export { isPodAdmin };

/**
 * Owners (human pod admins: `owner` or `admin` of the live pod-admin space,
 * the `isPodAdmin` rule) with no password or passkey in Kratos. Throws on a
 * failed read: an unknown answer must never let Cloud sign-in be turned off.
 */
async function countCloudOnlyOwners(): Promise<number> {
  const db = await getDb();
  const owners = await db
    .selectDistinct({
      identityId: drizzleSql<string>`coalesce(${users.kratosIdentityId}, ${users.id})`,
    })
    .from(workspaceMembers)
    .innerJoin(workspaces, eq(workspaces.id, workspaceMembers.workspaceId))
    .innerJoin(users, eq(users.id, workspaceMembers.userId))
    .where(
      drizzleSql`${workspaces.systemSlug} = ${POD_ADMIN_SYSTEM_SLUG}
        and ${workspaces.archivedAt} is null
        and ${users.userType} = 'human'
        and ${workspaceMembers.role} in (${drizzleSql.join(
          POD_ADMIN_ROLES.map((role) => drizzleSql`${role}`),
          drizzleSql`, `
        )})`
    );
  let cloudOnly = 0;
  for (const owner of owners) {
    if (!(await kratosIdentityHasPodHeldCredential(owner.identityId))) {
      cloudOnly += 1;
    }
  }
  return cloudOnly;
}

/**
 * `users.update.completed` with `data.change` — visible in pod-admin Audit.
 * Never throws: most of these acts already happened outside the pod's tables
 * (a recovery link issued, a kit downloaded), and failing the answer would burn
 * a used code. A row that could not be written is a server fault instead, which
 * the pod's admins read in "Server errors".
 */
export async function audit(entry: {
  userId: string;
  change: string;
  data?: Record<string, unknown>;
}): Promise<void> {
  try {
    const event = createUnifiedEvent({
      subjectType: "users",
      action: "update",
      phase: "completed",
      subjectId: entry.userId,
      data: { change: entry.change, ...entry.data, userId: entry.userId },
      userId: entry.userId,
      source: "api",
    });
    await new EventRepository(sql).append({
      id: event.id,
      version: event.version,
      type: event.type,
      subjectId: event.subjectId,
      subjectType: event.subjectType,
      data: event.data as Record<string, unknown>,
      metadata: event.metadata as Record<string, unknown>,
      userId: event.userId,
      source: "api",
      timestamp: event.timestamp,
    });
  } catch (err) {
    logger.error(
      {
        err: err instanceof Error ? err.message : String(err),
        change: entry.change,
      },
      "[account-recovery] audit append failed"
    );
    await recordServerFault({
      errorId: randomUUID(),
      door: "rest",
      path: `/audit/${entry.change}`,
      status: 500,
      userId: entry.userId,
      fault: describeFault(err),
    });
  }
}

/**
 * New recovery codes by a person who already holds a proof factor: the
 * presence gate, for `recovery_codes:<user id>` (its modes and audit
 * included). A malformed proof is a refused one.
 */
async function presenceForNewCodes(
  userId: string,
  proof: unknown,
  session: NewCodesSession
): Promise<NewCodesRefusal | null> {
  if (!(await hasProofFactor(userId))) {
    // A FIRST factor (recovery codes prove presence): only on a credential
    // presented AT the pod within PRESENCE_ENROLL_FRESH_SECONDS, like
    // presence.totp.begin. A Synap Cloud (federated) sign-in is not one.
    if (
      !signedInAtPodWithin(
        session,
        (k) => kratosCredentialTime(k as never),
        new Date(),
        PRESENCE_ENROLL_FRESH_SECONDS
      )
    ) {
      return {
        error: "reauth_required",
        reasonCode: "STEP_UP_REQUIRED",
        message:
          "Sign in again on this pod with a passkey, your password or an email code, then create your codes within 10 minutes. A Synap Cloud sign-in does not count. With none of these yet, add a passkey first.",
      };
    }
    return null;
  }
  const parsed =
    proof === null || proof === undefined
      ? null
      : presenceProofSchema.safeParse(proof);
  if (parsed && !parsed.success) {
    return {
      error: "presence_required",
      reasonCode: "PRESENCE_INVALID",
      message: "This proof is malformed. Confirm it is you again.",
    };
  }
  const gate = () =>
    assertPresenceForRequest({
      userId,
      kind: "recovery_codes",
      id: userId,
      proof: parsed ? parsed.data : null,
      door: "account-recovery.codes",
    });
  try {
    // A typed code counts only in a person's browser session (pod admin).
    await (session.device ? gate() : runAsBrowserPerson(gate));
    return null;
  } catch (err) {
    if (err instanceof TRPCError && err.code === "FORBIDDEN") {
      const cause = err.cause as { reasonCode?: unknown } | undefined;
      return {
        error: "presence_required",
        reasonCode: String(cause?.reasonCode ?? "PRESENCE_REQUIRED"),
        message: err.message,
      };
    }
    throw err;
  }
}

const codes = new AccountRecoveryCodeRepository();

export const accountRecoveryDeps: AccountRecoveryDeps = {
  now: () => new Date(),
  sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
  logger,
  // Session doors serve pod participants; a guest has no account to recover here.
  // A Kratos session, or a Synap app's device token (the person, as on /trpc).
  authenticate: [appSessionMiddleware(), refuseGuestSession],
  findAccountByEmail: (email) =>
    accountWhere(
      drizzleSql`lower(${users.email}) = ${email} and ${users.userType} = 'human'`
    ),
  findAccountByIdentity: (identityId) =>
    accountWhere(
      drizzleSql`(${users.id} = ${identityId} or ${users.kratosIdentityId} = ${identityId}) and ${users.userType} = 'human'`
    ),
  codes: {
    listUnused: (userId) => codes.listUnused(userId),
    claim: (id, at) => codes.claim(id, at),
    release: (id, at) => codes.release(id, at),
    replaceBatch: (userId, batchId, hashes, at) =>
      codes.replaceBatch(userId, batchId, hashes, at),
    summary: (userId) => codes.summary(userId),
    anyUnused: () => codes.anyUnused(),
  },
  createKratosRecovery,
  revokeIdentitySessions,
  identityHasPodHeldCredential: kratosIdentityHasPodHeldCredential,
  readCloudTrust,
  writeCloudTrust,
  cloudSignInAvailable: async () => (await readFederationOidcIssuer()) !== null,
  courierStatus: () => courierStatus().status,
  podAdminConfig: () => configuredPodAdminBase(),
  isPodAdmin,
  countCloudOnlyOwners,
  presenceForNewCodes,
  audit,
};

/** Account `users` row by Kratos identity — shared with the Cloud-trust hooks. */
export const findAccountByIdentity = accountRecoveryDeps.findAccountByIdentity;
export const recoveryCodeSummary = (userId: string) => codes.summary(userId);
