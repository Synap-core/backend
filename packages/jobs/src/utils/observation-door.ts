/**
 * The IoC slot that reaches the ONE observation writer (@synap/api
 * `recordObservation`) from an automation's `record_observation` output step:
 * a flow that reads an outside service's webhook records what happened there
 * (`dev.pr_merged`, `ci.finished`) as an observation, in process — the same
 * event, trigger hop and pod consumers as a producer's fact posted to
 * `observations.append`, never a self-POST to the pod's own URL.
 *
 * WHY A SLOT: `@synap/api` depends on `@synap/jobs`, so jobs never imports
 * api (the `stage-advance.ts` / `session-close.ts` inversion). apps/api fills
 * it at boot with api's `recordObservationFromAutomation`, which runs the
 * observation door's own checks (type namespace and phase, reserved subject
 * types, the dev-loop payload contract) before it writes.
 *
 * FAIL-CLOSED: unfilled, it THROWS — a step that could not reach the writer
 * fails visibly instead of reporting a fact it never recorded.
 */
import type { AutomationChainCause } from "@synap-core/types/lifecycle";
import { observationTrustClass } from "@synap/database";

export interface AutomationObservation {
  /** `<namespace>.<rest>` (`dev.pr_merged`), refused like the door refuses it. */
  type: string;
  /** What it is about, as the outside service names it (`owner/name#12`). */
  subjectId: string;
  subjectType?: string;
  data: Record<string, unknown>;
  occurredAt?: string;
  /** The automation's OWNER: the person the fact is recorded for. */
  ownerId: string;
  /** The automation's own workspace — never a value read from the config. */
  workspaceId: string | null;
  /**
   * The run's trigger came from a source that proved only a shared secret
   * (`triggerIsUnverifiedSource`): the fact is recorded `asserted`, whoever
   * owns the automation.
   */
  unverifiedSource?: true;
  /** The recording run's chain, so the trigger hop's cycle guard sees it. */
  automationContext: AutomationChainCause & {
    /** The authoring agent, null for a person's own. */
    actorAgentUserId?: string | null;
  };
}

/**
 * Did this run's trigger come from a source that holds only a shared secret?
 * Read off the trigger payload's TOP LEVEL, where the pod stamps it, never off
 * the sender's body (`payload.body`, `payload.data`):
 *   - an inbound webhook delivery: `type: "webhook"` with the delivering
 *     subscription (`webhookSubscriptionId`), or an event run on an
 *     `external_webhook.*` event (the HMAC-verified ingress's own event);
 *   - a fact the pod itself holds as `asserted` (`trust`), so a chain of
 *     automations cannot launder it into a stronger one.
 */
export function triggerIsUnverifiedSource(
  payload: Record<string, unknown> | null | undefined
): boolean {
  if (!payload) return false;
  if (
    payload.type === "webhook" &&
    typeof payload.webhookSubscriptionId === "string"
  ) {
    return true;
  }
  if (
    typeof payload.eventType === "string" &&
    payload.eventType.startsWith("external_webhook.")
  ) {
    return true;
  }
  // The allow-list, not `=== "asserted"`: a level the pod does not know is
  // unverified too (it fails closed).
  return (
    typeof payload.trust === "string" &&
    observationTrustClass(payload.trust) === "asserted"
  );
}

export type ObservationDoor = (
  input: AutomationObservation
) => Promise<{ id: string }>;

let door: ObservationDoor | null = null;

export function registerObservationDoor(d: ObservationDoor): void {
  door = d;
}

/** Test seam: forget the registered door. */
export function resetObservationDoorForTests(): void {
  door = null;
}

/** The registered door. Throws when unfilled — see FAIL-CLOSED above. */
export function observationDoor(): ObservationDoor {
  if (!door) {
    throw new Error(
      "observation door unregistered — refusing to report an observation the " +
        "pod could not record (apps/api fills this slot at boot)"
    );
  }
  return door;
}
