/**
 * Tell a person that the provider this pod federates with asked for a
 * one-time link to set (or reset) their password (contract b64cc9f4, Pod
 * item 4: `POST /api/federation/account-access`, apps/api
 * `routers/federation-account-access.ts`). Every device hears it, so a link
 * nobody asked for is seen while it still works, and the owner can turn the
 * provider's recovery off in pod admin, Security.
 *
 * ONE door: `NotificationService.create`. The link itself never reaches this
 * file: only the intent.
 */

import { createLogger } from "@synap-core/core";
import type { AccountAccessIntent } from "@synap-core/types/account-recovery";
import { NotificationService } from "./NotificationService.js";

const logger = createLogger({ module: "provider-account-link-notice" });

export async function notifyProviderAccountLink(args: {
  userId: string;
  intent: AccountAccessIntent;
  /** The assertion's `commandId`: one notice per request. */
  commandId: string;
}): Promise<void> {
  try {
    await NotificationService.create({
      type: "security.provider_link_issued",
      userId: args.userId,
      sourceType: "system",
      sourceId: args.commandId,
      data: { intent: args.intent },
    });
  } catch (err) {
    logger.error(
      { err, userId: args.userId, intent: args.intent },
      "a provider account link was issued, but the person could not be notified"
    );
  }
}
