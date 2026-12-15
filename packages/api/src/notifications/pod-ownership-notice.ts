/**
 * Tell the old owner that their pod was handed over ("Change the owner",
 * founder 15 Dec 2026): the person they invited accepted, now owns the pod,
 * and they stay as an admin. Sent once, after the hand-over committed
 * (`acceptInviteFor`), in-app.
 *
 * ONE door: `NotificationService.create`. A failure to notify never undoes
 * the hand-over: it is logged.
 */

import { createLogger } from "@synap-core/core";
import { NotificationService } from "./NotificationService.js";

const logger = createLogger({ module: "pod-ownership-notice" });

/** Spelled as `type:` so the producer tripwire sees this file produce it. */
const handedOver = { type: "pod.ownership_transferred" } as const;
export const POD_OWNERSHIP_TRANSFERRED_NOTIFICATION_TYPE = handedOver.type;

export async function notifyPodOwnershipHandedOver(args: {
  oldOwnerUserId: string;
  /** The new owner's name (or email): a person's words, shown as written. */
  ownerName: string;
  /** The ownership invite: one notice per hand-over. */
  inviteId: string;
}): Promise<void> {
  try {
    await NotificationService.create({
      type: handedOver.type,
      userId: args.oldOwnerUserId,
      sourceType: "system",
      sourceId: args.inviteId,
      data: { ownerName: args.ownerName },
    });
  } catch (err) {
    logger.error(
      { err, userId: args.oldOwnerUserId },
      "the pod was handed over, but its old owner could not be notified"
    );
  }
}
