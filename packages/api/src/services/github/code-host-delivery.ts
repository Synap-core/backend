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
 * Trust `asserted`, as the `github-pr-events` automation of a person records
 * its facts: no request grant and no acting agent. So a copy from either
 * door is a duplicate of the other, never a supersede (one fact, one event).
 *
 * Done-with-a-reason (returned, on the row's `last_error`, never retried): an
 * unmapped delivery (stored only) and a fact the door refuses. Thrown (left
 * owed for the sweeper): a failed write.
 */

import { z } from "zod";

import {
  CODE_HOST_EVENTS_SOURCE,
  registerInboundSourceHandler,
  type StoredInboundDelivery,
} from "@synap/events";

import { mapDeliveryToFact } from "../delivery-facts/evaluate-delivery-facts.js";
import { readDeclaredDeliveryFacts } from "../delivery-facts/read-declared-delivery-facts.js";
import { recordObservation } from "../observations/record-observation.js";
import { checkObservationDoor } from "../observations/record-observation-from-automation.js";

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
  const { event, action, payload } = body.data;
  const declared = await readDeclaredDeliveryFacts(CODE_HOST_EVENTS_SOURCE);
  // No declared map is NOT "nothing matched": the delivery stays in
  // `inbound_deliveries`, to be replayed once the package that owns the source
  // is installed (or repaired).
  if (declared.status !== "declared") {
    return `${declared.message}: stored only`;
  }
  const mapped = mapDeliveryToFact(declared.map, event, action, payload);
  if (!mapped) {
    return `${event}${action ? ` ${action}` : ""} maps to no fact: stored only`;
  }
  const checked = checkObservationDoor({
    type: mapped.type,
    subjectId: mapped.subjectRef,
    subjectType: mapped.subjectType,
    data: mapped.data,
    occurredAt: mapped.occurredAt,
  });
  if (!checked.ok) return `${mapped.type} refused: ${checked.reason}`;
  const obs = checked.obs;
  await recordObservation({
    type: obs.type,
    subjectRef: obs.subjectId,
    subjectType: obs.subjectType,
    data: obs.data,
    userId: row.userId,
    trust: "asserted",
    ...(obs.occurredAt ? { occurredAt: obs.occurredAt } : {}),
  });
}

/** Registered at boot in every process role (the sweeper's included). */
export function registerCodeHostDeliveryHandler(): void {
  registerInboundSourceHandler(CODE_HOST_EVENTS_SOURCE, actOnCodeHostDelivery);
}
