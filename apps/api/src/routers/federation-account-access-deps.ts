/**
 * Real dependencies for `createAccountAccessRouter` (contract b64cc9f4, Pod
 * item 4). Every decision lives in `federation-account-access.ts`; this file
 * only reuses the existing doors: the trusted-issuer verifier and registry,
 * the durable replay receipt, the one Cloud-trust reader, the federated
 * identity links, and the account-recovery Kratos, account and audit deps.
 */

import { createLogger } from "@synap-core/core";
import {
  and,
  consumeFederatedAssertionReceipt,
  CONTROL_PLANE_ISSUER_SCOPES,
  eq,
  getDb,
  TrustedIssuerService,
} from "@synap/database";
import { federatedIdentityLinks } from "@synap/database/schema";
import {
  normalizeIssuerUrl,
  notifyProviderAccountLink,
  podAudience,
  verifyTrustedIssuerJwt,
} from "@synap/api";
import { readCloudSignInSettings } from "../cloud-trust.js";
import { accountRecoveryDeps } from "./account-recovery-deps.js";
import { decodeShortLivedAssertion } from "./federation.js";
import type { AccountAccessDeps } from "./federation-account-access.js";

const logger = createLogger({ module: "federation-account-access" });

export const accountAccessDeps: AccountAccessDeps = {
  logger,
  audience: podAudience,
  decodeShortLived: decodeShortLivedAssertion,
  normalizeIssuerUrl,
  findIssuer: (issuerUrl) => new TrustedIssuerService().getByUrl(issuerUrl),
  // The issuer this pod approved as its Control Plane (the ONE scope set).
  requiredScopes: () => CONTROL_PLANE_ISSUER_SCOPES,
  verify: (token, issuerUrl, audience) =>
    verifyTrustedIssuerJwt<Record<string, unknown>>(token, {
      pinnedIssuer: issuerUrl,
      audience,
      requiredScope: CONTROL_PLANE_ISSUER_SCOPES,
      expectedType: "federated_assertion",
      // The route records the durable receipt itself, after verification.
      consumeJti: false,
    }),
  consumeJti: (issuerId, jti, expiresAt) =>
    consumeFederatedAssertionReceipt({ issuerId, jti, expiresAt }),
  readCloudSignInSettings,
  findLinkedUserId: async (issuerId, issuerSubject) => {
    const db = await getDb();
    const link = await db.query.federatedIdentityLinks.findFirst({
      where: and(
        eq(federatedIdentityLinks.issuerId, issuerId),
        eq(federatedIdentityLinks.issuerSubject, issuerSubject)
      ),
      columns: { userId: true },
    });
    return link?.userId ?? null;
  },
  findAccountByIdentity: accountRecoveryDeps.findAccountByIdentity,
  createKratosRecovery: accountRecoveryDeps.createKratosRecovery,
  audit: accountRecoveryDeps.audit,
  notify: notifyProviderAccountLink,
};
