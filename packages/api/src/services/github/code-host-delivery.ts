/**
 * The act of one stored code-host delivery (design fa4dc38b, slice BE4): a
 * GitHub App delivery the Control Plane forwarded to `POST /api/code-host/events`
 * (routers/code-host-events.ts), stored in `inbound_deliveries`
 * (`source = 'github-app'`) before the door answered, then acted on FROM the
 * row by the inbound dispatcher (`dispatchInboundDelivery`: the door's inline
 * attempt, then the sweeper's retries).
 *
 * The act: map the delivery through the map the installed package DECLARES
 * (`readDeclaredDeliveryFacts`, read by the generic evaluator; the pod holds
 * no table) and record the fact through the ONE observation writer
 * (`recordObservation`), after the same checks the automation step's door runs
 * (`checkObservationDoor`). With no declared map the delivery is stored only. The fact key dedupes it against the same fact from the org
 * webhook's automation, the backend workflow, or this door again.
 *
 * WHERE IT LANDS (default rule): an event for installation I lands ONCE FOR
 * EACH person with a `code_host_landings` row for I, as that person, in the
 * space they chose, and only while they can still write in that space. No
 * landing: stored only, "no space chosen". A person who lost write access is
 * skipped (named in the reason), never landed in a space they cannot write.
 *
 * Trust `asserted`, as the `github-pr-events` automation of a person records
 * its facts: no request grant and no acting agent. So a copy from either
 * door is a duplicate of the other, never a supersede (one fact, one event).
 *
 * Done-with-a-reason (returned, on the row's `last_error`, never retried): an
 * unmapped delivery (stored only) and a fact the door refuses. Thrown (left
 * owed for the sweeper): a failed write.
 */

import { z } from "zod";
import { TRPCError } from "@trpc/server";
import { db } from "@synap/database";

import {
  CODE_HOST_EVENTS_SOURCE,
  registerInboundSourceHandler,
  type StoredInboundDelivery,
} from "@synap/events";

import {
  mapDeclaredDelivery,
  recordMappedFact,
} from "../delivery-facts/apply-delivery-facts.js";
import { assertWorkspaceWrite } from "../../utils/workspace-write-access.js";
import { registerGithubWebhookDelivery } from "./github-webhook-delivery.js";
import { readLandingsOfInstallation } from "./code-host-landing.js";

/** The body the Control Plane posts (and the row stores), its contract. */
export const CodeHostDeliveryBodySchema = z.object({
  deliveryId: z.string().min(1).max(256),
  event: z.string().min(1).max(128),
  action: z.string().max(128).nullable(),
  installationId: z.string().min(1).max(64),
  payload: z.record(z.string(), z.unknown()),
});
export type CodeHostDeliveryBody = z.infer<typeof CodeHostDeliveryBodySchema>;

export async function actOnCodeHostDelivery(
  row: StoredInboundDelivery
): Promise<string | void> {
  const body = CodeHostDeliveryBodySchema.safeParse(row.payload);
  if (!body.success) return "the stored delivery is not the code-host contract";
  const { event, action, payload, installationId } = body.data;
  const mapping = await mapDeclaredDelivery(CODE_HOST_EVENTS_SOURCE, {
    event,
    action,
    payload,
  });
  // No declared map is NOT "nothing matched": the delivery stays in
  // `inbound_deliveries`, to be replayed once the package that owns the source
  // is installed (or repaired).
  if (mapping.status === "missing" || mapping.status === "unreadable") {
    return `${mapping.message}: stored only`;
  }
  if (mapping.status === "unmapped") return `${mapping.message}: stored only`;
  if (mapping.status === "refused") {
    return `${mapping.type} refused: ${mapping.reason}`;
  }
  const obs = mapping.obs;
  const landings = await readLandingsOfInstallation(installationId);
  if (landings.length === 0) {
    return `${mapping.type}: no space chosen for this GitHub account: stored only`;
  }
  let landed = 0;
  let skipped = 0;
  for (const landing of landings) {
    try {
      await assertWorkspaceWrite(db, landing.userId, {
        workspaceId: landing.workspaceId,
      });
    } catch (err) {
      // Only a refusal is "cannot write"; a failed read stays thrown (owed).
      if (err instanceof TRPCError && err.code === "FORBIDDEN") {
        skipped += 1;
        continue;
      }
      throw err;
    }
    await recordMappedFact(obs, landing);
    landed += 1;
  }
  if (skipped > 0) {
    return `${mapping.type} landed for ${landed}; ${skipped} skipped (cannot write in the chosen space any more)`;
  }
}

/**
 * Registered at boot in every process role (the sweeper's included). Also
 * registers the typed act of a source marked GitHub's (the direct webhook,
 * `github-webhook-delivery.ts`), so both GitHub doors boot together.
 */
export function registerCodeHostDeliveryHandler(): void {
  registerGithubWebhookDelivery();
  registerInboundSourceHandler(CODE_HOST_EVENTS_SOURCE, actOnCodeHostDelivery);
}
