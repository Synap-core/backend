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
import type {
  AutomationChainCause,
  AutomationChainHop,
} from "@synap-core/types/lifecycle";
import { observationTrustClass } from "@synap/database";
import { nextRunCause } from "./automation-start.js";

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

/**
 * Was this run fired DIRECTLY by the inbound webhook its own automation is
 * bound to? The one unverified run whose own steps write: its person chose
 * that source and what follows from it, and the ingress checked the delivery's
 * signature. All of it is read from what the pod stamps:
 *   - the automation is a webhook one, bound to this subscription now;
 *   - the run's payload is the matcher's webhook form, naming it at the TOP
 *     LEVEL (never the sender's `body`);
 *   - the run begins its chain: no event, fact or parent run came before it.
 *
 * Answers only "may this run's own steps write". The chain keeps its
 * unverified mark, so what the run causes, and a fact it records, stay
 * unverified.
 * Amends decisions bc17d17f and 351ef851 (founder, 1 Jan 2027).
 */
export function firedByItsOwnWebhook(
  automation: { triggerType: string; triggerConfig: unknown },
  payload: Record<string, unknown> | null | undefined,
  chain: AutomationChainHop
): boolean {
  const bound = (
    automation.triggerConfig as { webhookSubscriptionId?: unknown } | null
  )?.webhookSubscriptionId;
  return (
    automation.triggerType === "webhook" &&
    typeof bound === "string" &&
    bound !== "" &&
    payload?.type === "webhook" &&
    payload.webhookSubscriptionId === bound &&
    chain.rootRunId === chain.automationRunId &&
    // No deeper than a first link: a reaction's hop shows in the depth alone.
    chain.chainDepth <=
      nextRunCause(null, chain.automationRunId, chain.automationId).depth &&
    chain.chainAutomationIds.length === 1 &&
    chain.chainAutomationIds[0] === chain.automationId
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
