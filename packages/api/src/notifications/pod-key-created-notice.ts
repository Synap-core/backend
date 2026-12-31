/**
 * Tell the pod's owner that a key for the pod was created (`keyType: system`,
 * `apiKeys.createSystemKey`): a pod admin other than the owner may make one,
 * and it keeps working on its own. Sent once per key, in-app and push.
 *
 * ONE door: `NotificationService.create`. A failure to notify never undoes the
 * key: it is logged. The key itself never reaches this file.
 */

import { createLogger } from "@synap-core/core";
import { resolvePodOwnerUserId } from "../services/capabilities/pod-owner.js";
import { NotificationService } from "./NotificationService.js";

const logger = createLogger({ module: "pod-key-created-notice" });

export async function notifyPodKeyCreated(args: {
  apiKeyId: string;
  /** The key's name: a person's words, shown as written. */
  keyName: string;
}): Promise<void> {
  try {
    const ownerUserId = await resolvePodOwnerUserId();
    if (!ownerUserId) return;
    await NotificationService.create({
      type: "security.pod_key_created",
      userId: ownerUserId,
      sourceType: "system",
      sourceId: args.apiKeyId,
      data: { keyName: args.keyName },
    });
  } catch (err) {
    logger.error(
      { err, apiKeyId: args.apiKeyId },
      "a pod key was created, but the pod's owner could not be notified"
    );
  }
}
