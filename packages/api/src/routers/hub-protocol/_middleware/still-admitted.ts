/**
 * May a request that stays open (a stream) go on? The credential it came with
 * is asked what it was asked at the door, as the realtime server asks its open
 * sockets (`stillAuthenticated`, packages/realtime/src/presence-sweep.ts): a
 * key, whether it still works for whoever it acts for; an AI turn and a device,
 * whether their person holds access to the pod. A person's own browser session
 * is not judged here: at the door it is reported, not refused
 * (`access/pod-access.ts`).
 *
 * true / false, or null when the check could not run: no verdict, so the
 * stream goes on until the next one.
 */
import type { Context } from "hono";
import { createLogger } from "@synap-core/core";
import { and, apiKeys, db, eq, liveKeyWhere } from "@synap/database";
import {
  actingAccessOf,
  keyActsForNobodyHere,
} from "../../../access/pod-access.js";
import type { HubVariables } from "../rest/_shared.js";

const logger = createLogger({ module: "hub-still-admitted" });

export async function stillAdmitted(
  c: Context<{ Variables: HubVariables }>
): Promise<boolean | null> {
  try {
    const keyId = c.get("apiKeyId");
    if (keyId) {
      const [key] = await db
        .select({
          userId: apiKeys.userId,
          linkedUserId: apiKeys.linkedUserId,
          parentKeyId: apiKeys.parentKeyId,
        })
        .from(apiKeys)
        .where(and(eq(apiKeys.id, keyId), liveKeyWhere()))
        .limit(1);
      if (!key || (await keyActsForNobodyHere(key))) return false;
      // The AI service's own key reads for the person it names.
      const names =
        c.get("keyType") === "is_internal" &&
        c.req.header("x-delegated-operator-id");
      if (!names) return true;
    } else if (!c.req.header("authorization")) {
      return true;
    }
    return (await actingAccessOf(c.get("userId"))) === "member";
  } catch (err) {
    logger.warn({ err }, "an open stream could not be asked again");
    return null;
  }
}
