/**
 * Provider account access — `POST /api/federation/account-access`
 * (contract b64cc9f4, Pod item 4; types in `@synap-core/types/account-recovery`).
 *
 * The issuer this pod federates with (the provider behind "Continue with …",
 * the CP-pushed `federationOidcClient.issuer`) asks for a one-time Kratos
 * recovery link for ONE person, so they can set a first password or recover
 * a lost one. This file holds every decision; real dependencies are wired in
 * `federation-account-access-deps.ts`, so the tests drive the real route with
 * fake ones.
 *
 *   Authorization: Bearer <issuer assertion>
 *   claims: iss, sub, aud, jti, iat, exp (≤ 300 s), type "federated_assertion",
 *           purpose "account-access", intent "setup" | "recover", commandId
 *
 * Refused unless, in this order:
 *   1. the assertion is short-lived and its issuer is an APPROVED trusted
 *      issuer holding the Control Plane scopes, AND that issuer IS this pod's
 *      federation issuer (compared in canonical form) → else
 *      `issuer_not_trusted` 401;
 *   2. its signature, audience and claims verify → else `invalid_assertion`;
 *   3. its JTI was never used (durable receipt) → else `invalid_assertion`;
 *   4. the owner's Cloud trust is `sign_in_recovery` → else
 *      `recovery_not_allowed` 409;
 *   5. a person is linked to (issuer, `sub`) — NEVER looked up by email →
 *      else `unknown_account` 404;
 *   6. that person is under the per-identity rate limit → else `rate_limited`.
 * Then: a Kratos browser recovery code for that identity, audited
 * (`account_recovery.provider_link_issued`, intent + issuer, never the link),
 * the person notified, 200 `{ ok, continueUrl, expiresAt }`.
 *
 * The link is a live credential: it is never logged, stored or audited.
 */

import { Hono, type Context } from "hono";
import { z } from "zod";
import {
  ACCOUNT_ACCESS_INTENTS,
  ACCOUNT_ACCESS_PURPOSE,
  type AccountAccessError,
  type AccountAccessErrorCode,
  type AccountAccessIntent,
  type AccountAccessSuccess,
  type CloudTrustMode,
} from "@synap-core/types/account-recovery";
import { FixedWindowLimiter } from "../account-recovery/rate-limit.js";
import {
  buildContinueUrl,
  type KratosRecoveryLink,
  type PodAccount,
  type RecoveryLogger,
} from "./account-recovery.js";

/** At most this many provider links per person per window. */
export const ACCOUNT_ACCESS_PER_IDENTITY = {
  limit: 5,
  windowMs: 60 * 60 * 1000,
};

export interface AccountAccessIssuer {
  id: string;
  /** The registry's canonical issuer URL. */
  issuerUrl: string;
  status: string;
  allowedScopes: string[];
}

export interface AccountAccessDeps {
  logger: RecoveryLogger;
  /** This pod's token audience (`PUBLIC_URL`), or null when unset. */
  audience(): string | null;
  /**
   * The short-lived shape check run before anything else (`exp - iat` ≤ 300 s,
   * a `jti`); returns the UNVERIFIED claims, used only as lookup keys.
   */
  decodeShortLived(token: string): Record<string, unknown> | null;
  /** An issuer URL's canonical form (`normalizeIssuerUrl`), or null. */
  normalizeIssuerUrl(value: string): string | null;
  /** The registry row for a canonical issuer URL. Throws on a failed read. */
  findIssuer(issuerUrl: string): Promise<AccountAccessIssuer | null>;
  /** The scopes that mark "the issuer this pod approved as its Control Plane". */
  requiredScopes(): readonly string[];
  /**
   * Signature, `iss` = `issuerUrl`, `aud`, approved registry entry. The JTI is
   * NOT consumed here. null = refused.
   */
  verify(
    token: string,
    issuerUrl: string,
    audience: string
  ): Promise<Record<string, unknown> | null>;
  /** The durable single-use receipt for this issuer's JTI. Throws on failure. */
  consumeJti(
    issuerId: string,
    jti: string,
    expiresAt: Date
  ): Promise<"consumed" | "recovered" | "replayed" | "expired" | string>;
  /** Cloud trust + the CP-pushed federation issuer (one read). Throws on failure. */
  readCloudSignInSettings(): Promise<{
    trust: CloudTrustMode;
    federationIssuer: string | null;
  }>;
  /** `federated_identity_links` (issuer, subject) → `users.id`. Throws on failure. */
  findLinkedUserId(
    issuerId: string,
    issuerSubject: string
  ): Promise<string | null>;
  /** The human pod account for a user / identity id. Throws on failure. */
  findAccountByIdentity(identityId: string): Promise<PodAccount | null>;
  /** Kratos admin `POST /admin/recovery/code` (browser flow). Throws on failure. */
  createKratosRecovery(identityId: string): Promise<KratosRecoveryLink>;
  /** Best-effort audit append. Never receives the link. */
  audit(entry: {
    userId: string;
    change: string;
    data?: Record<string, unknown>;
  }): Promise<void>;
  /** Best-effort: tell the person. Never receives the link. */
  notify(entry: {
    userId: string;
    intent: AccountAccessIntent;
    commandId: string;
  }): Promise<void>;
}

const claimsSchema = z.object({
  iat: z.number().int().nonnegative(),
  exp: z.number().int().positive(),
  jti: z.string().min(1).max(512),
  iss: z.string().url(),
  sub: z.string().min(1).max(512),
  type: z.literal("federated_assertion"),
  purpose: z.literal(ACCOUNT_ACCESS_PURPOSE),
  intent: z.enum(ACCOUNT_ACCESS_INTENTS),
  commandId: z.string().min(1).max(512),
});

const MESSAGES: Record<AccountAccessErrorCode, string> = {
  invalid_assertion: "The assertion is invalid, expired or already used.",
  issuer_not_trusted: "This issuer is not the one this pod signs in with.",
  recovery_not_allowed:
    "The pod's owner does not let this provider recover accounts.",
  unknown_account: "No account on this pod is linked to this person.",
  rate_limited: "Too many links for this account. Try again later.",
  recovery_unavailable:
    "The pod could not make a link right now. Try again in a few minutes.",
};

const STATUS: Record<AccountAccessErrorCode, 401 | 404 | 409 | 429 | 503> = {
  invalid_assertion: 401,
  issuer_not_trusted: 401,
  recovery_not_allowed: 409,
  unknown_account: 404,
  rate_limited: 429,
  recovery_unavailable: 503,
};

function refuse(c: Context, code: AccountAccessErrorCode) {
  const body: AccountAccessError = {
    ok: false,
    error: code,
    message: MESSAGES[code],
  };
  return c.json(body, STATUS[code]);
}

export function defaultAccountAccessLimiter(now: () => number = Date.now) {
  return new FixedWindowLimiter(
    ACCOUNT_ACCESS_PER_IDENTITY.limit,
    ACCOUNT_ACCESS_PER_IDENTITY.windowMs,
    now
  );
}

export function createAccountAccessRouter(
  deps: AccountAccessDeps,
  limiter: FixedWindowLimiter = defaultAccountAccessLimiter()
) {
  const router = new Hono();
  const { logger } = deps;

  router.post("/account-access", async (c) => {
    const header = c.req.header("Authorization") ?? "";
    const token = header.startsWith("Bearer ") ? header.slice(7).trim() : "";
    const decoded = token ? deps.decodeShortLived(token) : null;
    if (!decoded) return refuse(c, "invalid_assertion");

    const audience = deps.audience();
    if (!audience) {
      logger.error({}, "[account-access] PUBLIC_URL is not set");
      return refuse(c, "recovery_unavailable");
    }

    // 1. The issuer: approved, Control Plane scopes, and THIS pod's federation
    //    issuer. The unverified `iss` is only a lookup key here.
    // The claim must already be spelled canonically (the registry key), like
    // every other federation door; the pushed setting is normalized, as
    // discovery and the identity-link refusal read it.
    const issuerUrl =
      typeof decoded.iss === "string" &&
      deps.normalizeIssuerUrl(decoded.iss) === decoded.iss
        ? decoded.iss
        : null;
    if (!issuerUrl) return refuse(c, "invalid_assertion");
    let issuer: AccountAccessIssuer | null;
    let settings: { trust: CloudTrustMode; federationIssuer: string | null };
    try {
      [issuer, settings] = await Promise.all([
        deps.findIssuer(issuerUrl),
        deps.readCloudSignInSettings(),
      ]);
    } catch (err) {
      logger.error({ err }, "[account-access] issuer or settings read failed");
      return refuse(c, "recovery_unavailable");
    }
    const federationIssuer = settings.federationIssuer
      ? deps.normalizeIssuerUrl(settings.federationIssuer)
      : null;
    if (
      !issuer ||
      issuer.status !== "approved" ||
      !deps
        .requiredScopes()
        .every((scope) => issuer!.allowedScopes.includes(scope)) ||
      federationIssuer === null ||
      federationIssuer !== issuerUrl
    ) {
      logger.warn(
        { issuerUrl, federationIssuerSet: federationIssuer !== null },
        "[account-access] refused: not this pod's approved federation issuer"
      );
      return refuse(c, "issuer_not_trusted");
    }

    // 2. Signature, audience, claims.
    const payload = await deps.verify(token, issuerUrl, audience);
    const claims = claimsSchema.safeParse(payload);
    if (!payload || !claims.success || claims.data.iss !== issuerUrl) {
      logger.warn({ issuerUrl }, "[account-access] refused: invalid assertion");
      return refuse(c, "invalid_assertion");
    }

    // 3. Single use, before anything else can be learned or done.
    let receipt: string;
    try {
      receipt = await deps.consumeJti(
        issuer.id,
        claims.data.jti,
        new Date(claims.data.exp * 1_000)
      );
    } catch (err) {
      logger.error({ err }, "[account-access] replay receipt unavailable");
      return refuse(c, "recovery_unavailable");
    }
    if (receipt !== "consumed" && receipt !== "recovered") {
      logger.warn(
        { issuerUrl, receipt },
        "[account-access] refused: assertion replayed or expired"
      );
      return refuse(c, "invalid_assertion");
    }

    // 4. The owner's choice.
    if (settings.trust !== "sign_in_recovery") {
      return refuse(c, "recovery_not_allowed");
    }

    // 5. The person, by the federated link only.
    let account: PodAccount | null;
    try {
      const userId = await deps.findLinkedUserId(issuer.id, claims.data.sub);
      account = userId ? await deps.findAccountByIdentity(userId) : null;
    } catch (err) {
      logger.error({ err }, "[account-access] account read failed");
      return refuse(c, "recovery_unavailable");
    }
    if (!account) return refuse(c, "unknown_account");

    // 6. Per identity.
    if (!limiter.hit(account.identityId)) {
      logger.warn(
        { userId: account.userId },
        "[account-access] refused: rate limited"
      );
      return refuse(c, "rate_limited");
    }

    let link: KratosRecoveryLink;
    try {
      link = await deps.createKratosRecovery(account.identityId);
    } catch (err) {
      logger.error(
        { err: err instanceof Error ? err.message : String(err) },
        "[account-access] Kratos recovery failed"
      );
      return refuse(c, "recovery_unavailable");
    }

    await deps.audit({
      userId: account.userId,
      change: "account_recovery.provider_link_issued",
      data: {
        intent: claims.data.intent,
        issuer: issuerUrl,
        commandId: claims.data.commandId,
      },
    });
    await deps.notify({
      userId: account.userId,
      intent: claims.data.intent,
      commandId: claims.data.commandId,
    });
    logger.info(
      { userId: account.userId, intent: claims.data.intent, issuerUrl },
      "[account-access] provider link issued"
    );

    const body: AccountAccessSuccess = {
      ok: true,
      continueUrl: buildContinueUrl(link),
      expiresAt: link.expiresAt,
    };
    c.header("Cache-Control", "no-store");
    return c.json(body);
  });

  return router;
}
