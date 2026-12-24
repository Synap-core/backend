/**
 * A GitHub webhook posted STRAIGHT to the pod (founder, 24 Dec 2026: GitHub
 * events go to each pod, never through the Control Plane; Sources v3 lane B)
 * becomes the same typed facts the GitHub package declares.
 *
 * The door is the generic inbound one (`routers/webhooks-inbound.ts`): it
 * checks the signature and stores the delivery once (GitHub's
 * `X-GitHub-Delivery` is the row's delivery id, unique per source), and the
 * dispatcher fans the automation event out as it always did. A source MARKED
 * GitHub's (`webhook_subscriptions.service = 'github'`) is additionally acted
 * on here, FROM the stored row (the dispatcher's typed act), so the door's
 * inline attempt and the sweeper's retry do the same:
 *
 *   map the delivery through the map the installed GitHub package declares
 *   (`mapDeclaredDelivery`, the one the Control Plane's door reads, source key
 *   `github-app`: the payload is GitHub's own, identical on both paths) and
 *   record the fact (`recordMappedFact`) in the SOURCE'S space as the source's
 *   OWNER, after the same write check the code-host door runs.
 *
 * What the delivery became is returned (`InboundArrival`) and kept on the row:
 *  - `fact`: type, subject, link (a redelivery of the same fact, from here or
 *    from the Control Plane's door, is `duplicate`: one fact, one event);
 *  - `not_used`: the map does not cover the event: kept, "not used yet";
 *  - `failed`: a map that is missing or unreadable is a FAILED read, never
 *    "nothing matched": it is retried (`retry`), so the delivery is typed once
 *    the package is installed or repaired. A fact the observation door refuses,
 *    a source with no space or an owner who can no longer write there is
 *    final.
 *
 * A source not marked GitHub's returns null: nothing is typed.
 */
import { TRPCError } from "@trpc/server";
import {
  db,
  eq,
  webhookSubscriptions,
  type InboundArrival,
} from "@synap/database";
import {
  CODE_HOST_EVENTS_SOURCE,
  registerInboundSubscriptionAct,
  type StoredInboundDelivery,
} from "@synap/events";

import {
  mapDeclaredDelivery,
  recordMappedFact,
} from "../delivery-facts/apply-delivery-facts.js";
import { assertWorkspaceWrite } from "../../utils/workspace-write-access.js";

/** The map's source key for a GitHub payload, whichever door it came through. */
const GITHUB_MAP_SOURCE = CODE_HOST_EVENTS_SOURCE;

export async function typeGithubWebhookDelivery(
  row: StoredInboundDelivery
): Promise<InboundArrival | null> {
  if (!row.subscriptionId || row.subscriptionId) return null;
  const [source] = await db
    .select({ service: webhookSubscriptions.service })
    .from(webhookSubscriptions)
    .where(eq(webhookSubscriptions.id, row.subscriptionId))
    .limit(1);
  if (source?.service !== "github") return null;

  if (!row.event) {
    return {
      kind: "not_used",
      reason: "no X-GitHub-Event header: not used yet",
    };
  }
  const payload = row.payload;
  if (
    typeof payload !== "object" ||
    payload === null ||
    Array.isArray(payload)
  ) {
    return {
      kind: "not_used",
      reason: `${row.event} body is not a JSON object: not used yet`,
    };
  }
  const body = payload as Record<string, unknown>;
  const action = typeof body.action === "string" ? body.action : null;
  const mapping = await mapDeclaredDelivery(GITHUB_MAP_SOURCE, {
    event: row.event,
    action,
    payload: body,
  });
  switch (mapping.status) {
    case "missing":
    case "unreadable":
      return { kind: "failed", reason: mapping.message, retry: true };
    case "unmapped":
      return { kind: "not_used", reason: `${mapping.message}: not used yet` };
    case "refused":
      return {
        kind: "failed",
        reason: `${mapping.type} refused: ${mapping.reason}`,
        retry: false,
      };
    case "mapped":
      break;
  }
  if (!row.workspaceId) {
    return {
      kind: "failed",
      reason: `${mapping.type}: the source has no space to record it in`,
      retry: false,
    };
  }
  try {
    await assertWorkspaceWrite(db, row.userId, {
      workspaceId: row.workspaceId,
    });
  } catch (err) {
    // Only a refusal is "cannot write"; a failed read stays thrown (owed).
    if (err instanceof TRPCError && err.code === "FORBIDDEN") {
      return {
        kind: "failed",
        reason: `${mapping.type}: the source's owner cannot write in its space any more`,
        retry: false,
      };
    }
    throw err;
  }
  const recorded = await recordMappedFact(mapping.obs, {
    userId: row.userId,
    workspaceId: row.workspaceId,
  });
  const url = mapping.obs.data.url;
  return {
    kind: "fact",
    type: mapping.obs.type,
    subjectType: mapping.obs.subjectType ?? "",
    subjectRef: mapping.obs.subjectId,
    link: typeof url === "string" ? url : null,
    ...(recorded.duplicate ? { duplicate: true as const } : {}),
  };
}

/** Registered at boot in every process role (the sweeper's included). */
export function registerGithubWebhookDelivery(): void {
  registerInboundSubscriptionAct(typeGithubWebhookDelivery);
}
