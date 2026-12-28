/**
 * recordObservationFromAutomation — what an automation's `record_observation`
 * step reaches (jobs `steps/output.ts` → the `utils/observation-door.ts`
 * slot, filled at boot). The observation door's OWN checks, then the ONE
 * writer (`recordObservation`):
 *   - `ObservationSchema` (routers/hub-protocol/observations.ts): the type's
 *     shape, registered namespace and reserved phases, the reserved subject
 *     types, `occurredAt`;
 *   - `checkDevLoopPayload`: a type the pod acts on carries its contract.
 * A refusal THROWS, so the step fails with the reason and nothing is recorded.
 *
 * The fact is recorded for the automation's OWNER in the automation's own
 * workspace (no workspace is read from the config). The run's chain rides the
 * trigger hop, so an automation recording the type it listens to never fires
 * itself again, and the owner is named as the hop's producer, as
 * the fan-out names the actor of every governed event.
 *
 * An agent-authored automation (`actorAgentUserId`) names that agent on the
 * event and as the hop's producer, so the sweep runs governed as it; a
 * person's own leaves it unset.
 */

import { z } from "zod";
import { checkDevLoopPayload } from "@synap-core/types";
import type { AutomationObservation } from "@synap/jobs/utils/observation-door.js";

import { ObservationSchema } from "../../routers/hub-protocol/observations.js";
import { recordObservation } from "./record-observation.js";

/**
 * The observation door's own checks, shared by every door that records a fact
 * it was told of (the automation step here, the delivery door): the schema,
 * then the contract of a type the pod acts on. The reason, never a throw.
 */
export function checkObservationDoor(input: {
  type: string;
  subjectId: string;
  subjectType?: string;
  data: unknown;
  occurredAt?: unknown;
}):
  | { ok: true; obs: z.infer<typeof ObservationSchema> }
  | { ok: false; reason: string } {
  const parsed = ObservationSchema.safeParse({
    type: input.type,
    subjectId: input.subjectId,
    subjectType: input.subjectType,
    data: input.data,
    occurredAt: input.occurredAt,
  });
  if (!parsed.success) {
    return {
      ok: false,
      reason: parsed.error.issues
        .map((i) => `${i.path.join(".") || "observation"}: ${i.message}`)
        .join("; "),
    };
  }
  const obs = parsed.data;
  const contract = checkDevLoopPayload(obs.type, obs.data);
  if (contract.contract && !contract.ok) {
    return { ok: false, reason: contract.error };
  }
  return { ok: true, obs };
}

export async function recordObservationFromAutomation(
  input: AutomationObservation
): Promise<{ id: string; duplicate?: true }> {
  const checked = checkObservationDoor(input);
  if (!checked.ok) {
    throw new Error(`record_observation refused: ${checked.reason}`);
  }
  const obs = checked.obs;
  const actorAgentUserId = input.automationContext.actorAgentUserId ?? null;
  return recordObservation({
    type: obs.type,
    subjectRef: obs.subjectId,
    subjectType: obs.subjectType,
    data: obs.data,
    userId: input.ownerId,
    ...(actorAgentUserId ? { agentUserId: actorAgentUserId } : {}),
    // A human-owned automation proves nothing about what it was told: its
    // step has neither a key's grant nor an acting agent. An agent-owned one
    // acts as that agent (`keyed`), UNLESS its trigger came from a source that
    // holds only a shared secret (a webhook delivery, or an `asserted` fact):
    // the agent owning the flow does not vouch for what the sender said.
    trust: actorAgentUserId && !input.unverifiedSource ? "keyed" : "asserted",
    workspaceId: input.workspaceId ?? undefined,
    ...(obs.occurredAt ? { occurredAt: obs.occurredAt } : {}),
    automationContext: input.automationContext,
    triggerProducerUserId: actorAgentUserId ?? input.ownerId,
  });
}
