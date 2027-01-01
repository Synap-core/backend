/**
 * A LIVE API key: active, not revoked, not expired. What the auth door admits a
 * key on (`ApiKeyService.getApiKeyStatus`), as a predicate over `api_keys`, for
 * whoever reads a key's row without holding its secret.
 */
import { and, eq, gt, isNull, or, type SQL } from "drizzle-orm";
import { apiKeys } from "../schema/api-keys.js";

export function liveKeyWhere(): SQL {
  return and(
    eq(apiKeys.isActive, true),
    isNull(apiKeys.revokedAt),
    or(isNull(apiKeys.expiresAt), gt(apiKeys.expiresAt, new Date()))
  )!;
}
