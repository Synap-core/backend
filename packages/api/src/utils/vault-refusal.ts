/**
 * The one refusal a door gives when it is handed a key to keep and this pod's
 * vault has no server key: typed (`PRECONDITION_FAILED`) and naming the fix,
 * in the words `provisionInboundWebhook` uses for its signing secret. Checked
 * BEFORE anything is written, so a refused request leaves nothing behind.
 */
import { TRPCError } from "@trpc/server";
import { isServerVaultAvailable } from "@synap/database";

export const NO_VAULT_KEY_MESSAGE =
  "This pod's vault has no server key, so it cannot keep this key. Set VAULT_SERVER_KEY and try again.";

/** Throws the refusal when a key is given and the vault cannot keep it. */
export function refuseKeyWithoutVault(hasKey: boolean): void {
  if (hasKey && !isServerVaultAvailable()) {
    throw new TRPCError({
      code: "PRECONDITION_FAILED",
      message: NO_VAULT_KEY_MESSAGE,
    });
  }
}
