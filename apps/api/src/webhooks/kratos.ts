/**
 * Kratos Webhook Handler
 *
 * Mounted at /api/webhooks/kratos (apps/api/src/index.ts).
 *
 *   POST /                       identity.updated sync (settings hook)
 *   POST /registration/gate      blocking registration gate (pre-persist)
 *   POST /registration/complete  Cloud owner claim / invite accept (post-persist, oidc only)
 *   POST /settings/guard         Cloud-trust guard on credential changes (pre-persist)
 *   POST /login/cloud            Cloud sign-in gate (owner set Cloud trust "off")
 *
 * The registration routes live in `./kratos-registration-gate.ts`; the real
 * dependencies are wired below.
 */

import { Hono } from "hono";
import {
  acceptInviteFor,
  ensureUserRow,
  findInviteByToken,
  isKnownInviteType,
  readPageInviteSubject,
  normalizeIssuerUrl,
  syncUserFromKratos,
} from "@synap/api";
import { createLogger } from "@synap-core/core";
import { fanOutSideEffects } from "@synap/events";
import { eq, getDb, TrustedIssuerService } from "@synap/database";
import { users } from "@synap/database/schema";
import {
  claimPodOwnerFromCloudSignIn,
  deleteKratosIdentity,
  hasDifferentHumanPodOwner,
  readFederationOidcIssuer,
} from "../routers/federation.js";
import { createRegistrationGateRouter } from "./kratos-registration-gate.js";
import { createKratosIdentitySyncRouter } from "./kratos-identity-sync.js";
import {
  accountHasPodHeldFactor,
  getKratosSession,
  kratosIdentityHasPodHeldCredential,
} from "@synap/auth";
import { createCloudTrustHookRouter } from "./kratos-cloud-trust.js";
import {
  hasProofFactor,
  notifyFactorChanged,
  redeemPasskeyChangeGrant,
} from "@synap/api";
import {
  findAccountByIdentity,
  readCloudTrust,
  recoveryCodeSummary,
} from "../routers/account-recovery-deps.js";

const logger = createLogger({ module: "kratos-webhook" });

export const kratosWebhookRouter = new Hono();

// identity.updated sync: answers 5xx when the sync fails, so Kratos retries
// (decision E7; `kratos-identity-sync.ts`).
kratosWebhookRouter.route(
  "/",
  createKratosIdentitySyncRouter({
    secret: () => process.env.KRATOS_WEBHOOK_SECRET,
    syncUser: async (identityId) => {
      await syncUserFromKratos(identityId);
    },
    emitUpdated: (identityId) =>
      fanOutSideEffects({
        subjectType: "user",
        action: "updated",
        subjectId: identityId,
        userId: identityId,
      }),
  })
);

function kratosAdminUrl(): string {
  return process.env.KRATOS_ADMIN_URL || "http://localhost:4434";
}

kratosWebhookRouter.route(
  "/registration",
  createRegistrationGateRouter({
    readCloudTrust,
    readFederationIssuer: readFederationOidcIssuer,
    normalizeIssuerUrl,
    async hasDifferentHumanOwner(issuerUrl, sub) {
      const issuer = await new TrustedIssuerService().getByUrl(issuerUrl);
      return hasDifferentHumanPodOwner(issuer?.id, sub);
    },
    async kratosEmailExists(email) {
      const res = await fetch(
        `${kratosAdminUrl()}/admin/identities?credentials_identifier=${encodeURIComponent(email)}`,
        { signal: AbortSignal.timeout(8_000) }
      );
      if (!res.ok) {
        throw new Error(`Kratos admin identity lookup failed: ${res.status}`);
      }
      const identities = (await res.json()) as unknown;
      return Array.isArray(identities) && identities.length > 0;
    },
    async podUserExists(identityId) {
      const db = await getDb();
      const row = await db.query.users.findFirst({
        where: eq(users.id, identityId),
        columns: { id: true },
      });
      return Boolean(row);
    },
    claimOwner: claimPodOwnerFromCloudSignIn,
    deleteKratosIdentity: (identityId) =>
      deleteKratosIdentity(kratosAdminUrl(), identityId),
    async findInvite(token) {
      const invite = await findInviteByToken(token);
      // A type this version does not know opens no registration.
      // Nor does a page whose share is over: there is nothing left to join.
      return invite &&
        isKnownInviteType(invite.type) &&
        (invite.type !== "page" || (await readPageInviteSubject(invite)))
        ? { email: invite.email, expiresAt: invite.expiresAt }
        : null;
    },
    async acceptInvite({ token, kratosIdentityId, email, name }) {
      const invite = await findInviteByToken(token);
      if (!invite || invite.expiresAt < new Date()) return "gone";
      // The same two steps as the console's "Create account and join"
      // (`/setup/accept-invite`): the pod user row, then the one accept door.
      // A page's accept needs no user row and may find its share ended: it goes
      // first, so a failed one leaves no row behind (the caller removes the
      // identity).
      const isPage = invite.type === "page";
      if (!isPage) await ensureUserRow(kratosIdentityId, email, name);
      await acceptInviteFor(invite, { id: kratosIdentityId, email });
      if (isPage) await ensureUserRow(kratosIdentityId, email, name);
      return "accepted";
    },
  })
);

kratosWebhookRouter.route(
  "/",
  createCloudTrustHookRouter({
    readCloudTrust,
    resolveSession: (cookieValue) =>
      getKratosSession(`ory_kratos_session=${cookieValue}`),
    accountHasPodHeldFactor: (identityId) =>
      accountHasPodHeldFactor(identityId, {
        podHeldCredential: kratosIdentityHasPodHeldCredential,
        // Recovery codes are kept per Pod account: no account, no codes.
        unusedRecoveryCodes: async () => {
          const account = await findAccountByIdentity(identityId);
          return account
            ? (await recoveryCodeSummary(account.userId)).remaining
            : 0;
        },
      }),
    passkeyChange: {
      hasProofFactor,
      redeemGrant: redeemPasskeyChangeGrant,
      notify: (identityId) =>
        notifyFactorChanged({
          userId: identityId,
          change: "changed",
          factor: "passkey",
          label: null,
          id: identityId,
        }),
    },
    logger,
  })
);
