/**
 * The ONE act of a delivery that a package's declared map types (design
 * fa4dc38b, slice BE4; Sources v3 lane B): read the map the installed package
 * declares, map one delivery (event + action + payload) to its fact, run the
 * observation door's checks, and record the fact through the ONE observation
 * writer. Shared by the two doors a GitHub delivery reaches the pod through:
 * the Control Plane's forward (`services/github/code-host-delivery.ts`) and an
 * inbound webhook source marked GitHub's (`services/github/github-webhook-
 * delivery.ts`). Neither holds a second copy of the steps.
 *
 * The split is `mapDeclaredDelivery` (no write: read, map, check) then
 * `recordMappedFact` (the write, per person and space the caller lands it in),
 * because the code-host door lands ONE delivery for SEVERAL people.
 *
 * Trust `asserted`, as the `github-pr-events` automation of a person records
 * its facts: no request grant and no acting agent, so a copy from either door
 * is a duplicate of the other, never a supersede (one fact, one event).
 *
 * `missing` / `unreadable` are FAILED READS of the map, never "nothing
 * matched" (an EMPTY result and a FAILED read are different facts): callers
 * keep the delivery and say so.
 */
import { recordObservation } from "../observations/record-observation.js";
import { checkObservationDoor } from "../observations/record-observation-from-automation.js";
import { mapDeliveryToFact } from "./evaluate-delivery-facts.js";
import { readDeclaredDeliveryFacts } from "./read-declared-delivery-facts.js";

export type CheckedObservation = Extract<
  ReturnType<typeof checkObservationDoor>,
  { ok: true }
>["obs"];

export type DeclaredDeliveryMapping =
  /** The map could not be read: `missing` (no package declares it) or `unreadable`. */
  | { status: "missing"; message: string }
  | { status: "unreadable"; message: string }
  /** The map is read and says this delivery is no fact. */
  | { status: "unmapped"; message: string }
  /** The map gave a fact the observation door refuses. */
  | { status: "refused"; type: string; reason: string }
  | { status: "mapped"; type: string; obs: CheckedObservation };

/** Read the declared map of `source` and map one delivery to a checked fact. */
export async function mapDeclaredDelivery(
  source: string,
  delivery: {
    event: string;
    action: string | null;
    payload: Record<string, unknown>;
  }
): Promise<DeclaredDeliveryMapping> {
  const declared = await readDeclaredDeliveryFacts(source);
  if (declared.status !== "declared") {
    return { status: declared.status, message: declared.message };
  }
  const { event, action, payload } = delivery;
  const mapped = mapDeliveryToFact(declared.map, event, action, payload);
  if (!mapped) {
    return {
      status: "unmapped",
      message: `${event}${action ? ` ${action}` : ""} maps to no fact`,
    };
  }
  const checked = checkObservationDoor({
    type: mapped.type,
    subjectId: mapped.subjectRef,
    subjectType: mapped.subjectType,
    data: mapped.data,
    occurredAt: mapped.occurredAt,
  });
  if (!checked.ok) {
    return { status: "refused", type: mapped.type, reason: checked.reason };
  }
  return { status: "mapped", type: mapped.type, obs: checked.obs };
}

/** Record a checked fact as `userId`, in `workspaceId`, `asserted`. */
export function recordMappedFact(
  obs: CheckedObservation,
  landing: { userId: string; workspaceId: string }
): ReturnType<typeof recordObservation> {
  return recordObservation({
    type: obs.type,
    subjectRef: obs.subjectId,
    subjectType: obs.subjectType,
    data: obs.data,
    userId: landing.userId,
    workspaceId: landing.workspaceId,
    trust: "asserted",
    ...(obs.occurredAt ? { occurredAt: obs.occurredAt } : {}),
  });
}
