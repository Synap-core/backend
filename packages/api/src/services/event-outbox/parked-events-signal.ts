/**
 * PARKED EVENTS → the bell (durable-events plan E2 follow-up). A durable
 * event that fails its 12th delivery try is parked (`event_outbox.parked_at`):
 * kept with its data, no longer retried, so the automations, waits and
 * history that read it do not see it. Until now that was one log line.
 *
 * The per-minute sweeper (`@synap/jobs` lifecycle-transition-sweeper, through
 * its `registerParkedEventsSignal` IoC slot) hands this the types a sweep
 * parked. Per type, the pod's owner and admins (`resolvePodAdminUserIds`, the
 * pod-wide operator audience) get ONE card a UTC day:
 *   - no card for the type today: `create()` one;
 *   - an OPEN card (unread or snoozed): bump its count, last subject and last
 *     error (`bumpOpenByDedupeKey`), nothing raised or pushed again;
 *   - a card the person read or dismissed today: left as it is; the next
 *     park on the next UTC day raises a fresh one.
 * The count is READ from the outbox (rows of the type parked since the start
 * of the UTC day), never incremented here, so a repeated or concurrent call
 * says the same number.
 *
 * FOLLOW-UP (not built): the card should clear itself when the parked rows
 * are delivered or retired (a Wait on the outbox, after plan step A3).
 */

import { createLogger } from "@synap-core/core";
import {
  db,
  summarizeParkedEventTypes,
  type ParkedEventTypeSummary,
} from "@synap/database";
import { NotificationService } from "../../notifications/NotificationService.js";
import { resolvePodAdminUserIds } from "../capabilities/pod-owner.js";

const logger = createLogger({ module: "parked-events-signal" });

/** Spelled as `type:` so the producer tripwire sees this file produce it. */
const parkedNotice = { type: "system.events_parked" } as const;
export const EVENTS_PARKED_NOTIFICATION_TYPE = parkedNotice.type;

/** The UTC day of `at`, `YYYY-MM-DD`. Pure. */
export function utcDayOf(at: Date): string {
  return at.toISOString().slice(0, 10);
}

/** One card per parked type per UTC day: its groupKey, and so its dedupe key. Pure. */
export function eventsParkedKey(eventType: string, day: string): string {
  return `pod:${EVENTS_PARKED_NOTIFICATION_TYPE}:${eventType}:${day}`;
}

/** The card's words, from what the outbox says today. Pure. */
export function eventsParkedData(
  s: ParkedEventTypeSummary
): Record<string, string | number> {
  const how = s.count === 1 ? "1 event" : `${s.count} events`;
  const error = s.lastError?.trim() || "no error was recorded";
  return {
    eventType: s.type,
    count: s.count,
    subject: s.lastSubjectKey,
    lastError: error,
    summary:
      `${how} of type ${s.type} could not be delivered today after 12 tries. ` +
      `The latest is about ${s.lastSubjectKey}; its last error: ${error}. ` +
      `Nothing is lost: each one is kept in the event outbox with its data, ` +
      `but it is not retried any more, so the automations and waits that ` +
      `listen for it have not seen it. To find the cause, look for ` +
      `"owed event PARKED" in the pod's logs.`,
  };
}

export interface ParkedSignalResult {
  raised: number;
  bumped: number;
  /** Read or dismissed today: left as it is. */
  closed: number;
}

/**
 * Raise or bump the card of each parked type, for every pod admin. Never
 * throws: one type's or one person's failure is logged and the rest go on.
 */
export async function raiseParkedEventSignals(
  types: readonly string[],
  deps: { now?: Date; recipients?: () => Promise<string[]> } = {}
): Promise<ParkedSignalResult> {
  const result: ParkedSignalResult = { raised: 0, bumped: 0, closed: 0 };
  try {
    const now = deps.now ?? new Date();
    const day = utcDayOf(now);
    const summaries = await summarizeParkedEventTypes(
      db,
      types,
      new Date(`${day}T00:00:00.000Z`)
    );
    if (summaries.length === 0) return result;
    const recipients = await (deps.recipients ?? resolvePodAdminUserIds)();
    if (recipients.length === 0) {
      logger.warn(
        { types },
        "parked events: no pod owner or admin to tell (pre-bootstrap pod)"
      );
      return result;
    }
    for (const s of summaries) {
      const key = eventsParkedKey(s.type, day);
      const data = eventsParkedData(s);
      for (const userId of recipients) {
        try {
          const bump = await NotificationService.bumpOpenByDedupeKey({
            userId,
            type: EVENTS_PARKED_NOTIFICATION_TYPE,
            dedupeKey: key,
            data,
          });
          if (bump === "bumped") result.bumped++;
          else if (bump === "closed") result.closed++;
          else if (
            await NotificationService.create({
              type: EVENTS_PARKED_NOTIFICATION_TYPE,
              userId,
              workspaceId: null,
              sourceType: "system",
              groupKey: key,
              data,
            })
          )
            result.raised++;
        } catch (err) {
          logger.warn(
            { err, eventType: s.type, userId },
            "parked events: card not raised or bumped"
          );
        }
      }
    }
  } catch (err) {
    logger.warn({ err, types }, "parked events: signal failed");
  }
  return result;
}
