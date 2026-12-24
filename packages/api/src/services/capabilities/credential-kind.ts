/**
 * Which kind of credential a capability registry row (`secrets`) is, read
 * without decrypting it. A LEAF module on purpose: the dispatcher's way-to-
 * connect pick (`connectors/ways-to-connect.ts`) reads it, and importing it
 * from `capability-connections.ts` pulled that module's service graph into
 * `external-dispatch.ts` and closed an import cycle (`REGISTRY` read before
 * initialization in `sync-kind-registry.ts`).
 */

import { isSourceAccountHint } from "./source-account-hint.js";

/**
 * kind heuristic — determined WITHOUT decrypting the value (a list must stay
 * cheap and must never touch plaintext). A Nango credential is the one that
 * delegates its secret to a provider connection: it carries a
 * `provider_integration_id` FK or an `account_hint` (the 1-of-N account
 * selector). A source carries a source account hint and no provider
 * integration (a `provider_integration_id` always wins: that row is Nango).
 * Everything else is a direct vault key.
 */
export function credentialKind(row: {
  providerIntegrationId: string | null;
  accountHint: string | null;
}): "nango" | "vault" | "source" {
  if (row.providerIntegrationId != null) return "nango";
  if (row.accountHint == null) return "vault";
  return isSourceAccountHint(row.accountHint) ? "source" : "nango";
}
