/**
 * Tell the pod's owner that a key for the pod was made or replaced (`keyType:
 * system`, `apiKeys.createSystemKey` and `apiKeys.rotate`): a pod admin other
 * than the owner may make one, and it keeps working on its own. The words of
 * the built-in rule `builtin:pod-key-told`, sent by the `notify` effect, in-app
 * and push, once per fact.
 *
 * The facts (`apiKey.create`, `apiKey.rotate`) carry no key and no type, so the
 * notice is read again from the key's row: its name and its type, never the
 * key, its prefix or its hash. Another kind of key says nothing.
 */
import { apiKeys, db, eq } from "@synap/database";
import { resolvePodOwnerUserId } from "../services/capabilities/pod-owner.js";
import type { ReactionNoticeBuilder } from "../services/reactions/notify-effect.js";

/** Lowercase name first: the producer allowlist scans for it. */
const notificationType = "security.pod_key_created" as const;
export const POD_KEY_NOTIFICATION_TYPE = notificationType;

export const podKeyNotice: ReactionNoticeBuilder = async ({ target }) => {
  if (target.subjectType !== "apiKey") return null;
  const [key] = await db
    .select({ keyType: apiKeys.keyType, keyName: apiKeys.keyName })
    .from(apiKeys)
    .where(eq(apiKeys.id, target.subjectId))
    .limit(1);
  if (key?.keyType !== "system") return null;
  const to = await resolvePodOwnerUserId();
  if (!to) return null;
  return {
    to,
    sourceType: "system",
    sourceId: target.subjectId,
    data: { keyName: key.keyName },
  };
};
