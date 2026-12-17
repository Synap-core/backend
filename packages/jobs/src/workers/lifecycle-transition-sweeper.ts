/**
 * Lifecycle transition sweeper (review D8).
 *
 * A status move writes the event it owes into `lifecycle_transition_outbox`
 * in the same transaction as the compare-and-set, then dispatches it inline.
 * When that delivery fails (queue down, log append error, a process dying
 * mid-dispatch), the row stays owed with a backoff. This cron delivers every
 * owed row whose backoff has lapsed — so history, triggers and goals never
 * miss a move. The state machine and the delivery live in
 * `@synap/database` (transition-outbox.ts) and `@synap/events`
 * (`dispatchDueLifecycleTransitions`); this is only the clock. It is also
 * the event outbox's clock (`dispatchDueOwedEvents`, 0502), and it hands the
 * types a sweep PARKED to the parked-events signal (an IoC slot apps/api
 * fills: the bell notice lives in @synap/api, which jobs cannot import).
 */
import {
  dispatchDueLifecycleTransitions,
  dispatchDueOwedEvents,
} from "@synap/events";
import { createLogger } from "@synap-core/core";

const logger = createLogger({ module: "lifecycle-transition-sweeper" });

export const LIFECYCLE_TRANSITION_SWEEPER_QUEUE =
  "lifecycle-transition-sweeper";
/** Every minute: an owed event waits at most its backoff plus a minute. */
export const LIFECYCLE_TRANSITION_SWEEPER_CRON = "* * * * *";

/** Raise the parked-events signal for these types (never throws). */
export type ParkedEventsSignal = (types: readonly string[]) => Promise<void>;

let parkedEventsSignal: ParkedEventsSignal | null = null;

/** Filled by apps/api at boot (`raiseParkedEventSignals`, @synap/api). */
export function registerParkedEventsSignal(fn: ParkedEventsSignal): void {
  parkedEventsSignal = fn;
}

export async function handleLifecycleTransitionSweeper(): Promise<void> {
  const { due, delivered } = await dispatchDueLifecycleTransitions();
  if (due > 0) {
    logger.info({ due, delivered }, "Swept owed lifecycle transitions");
  }
  // The event outbox (0502, durable-events plan E2) rides the same clock: a
  // fact a door owed and could not deliver inline goes out within its
  // backoff plus a minute; delivered rows past retention are pruned.
  const owed = await dispatchDueOwedEvents();
  if (owed.due > 0 || owed.pruned > 0) {
    logger.info(owed, "Swept owed events");
  }
  // A park is said to the pod's owner and admins, once per type per UTC day
  // (the count grows on the same notice). Best-effort: the rows stay parked
  // and counted whatever the notice does.
  if (owed.parkedTypes.length > 0) {
    if (!parkedEventsSignal) {
      logger.error(
        { parkedTypes: owed.parkedTypes },
        "parked events signal not registered — apps/api must call registerParkedEventsSignal() at boot"
      );
      return;
    }
    try {
      await parkedEventsSignal(owed.parkedTypes);
    } catch (err) {
      logger.warn(
        { err, parkedTypes: owed.parkedTypes },
        "parked events signal failed — the rows stay parked"
      );
    }
  }
}
