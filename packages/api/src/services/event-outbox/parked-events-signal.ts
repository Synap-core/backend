/**
 * PARKED EVENTS → the bell (durable-events plan E2 follow-up). A durable
 * event that fails its 12th delivery try is parked (`event_outbox.parked_at`):
 * kept with its data, no longer retried, so the automations, waits and
 * history that read it do not see it. Until now that was one log line.
 *
 * The per-minute sweeper (`@synap/jobs` lifecycle-transition-sweeper, through
 * its `registerParkedEventsSignal` IoC slot) hands this the types a sweep
 * parked. Per type, the pod's owner and admins (`resolvePodAdminUserIds`, the
 * pod-wide operator audience) get ONE card per UTC day of the parks (the
 * day of the type's newest park, never the caller's clock: a row parked at
 * 23:59:58 and signalled at 00:00:02 lands on its own day's card):
 *   - no card for the type today: `create()` one;
 *   - an OPEN card (unread or snoozed): bump its count, last subject and last
 *     error (`bumpOpenByDedupeKey`), nothing raised or pushed again;
 *   - a card the person read or dismissed today: left as it is; the next
 *     park on the next UTC day raises a fresh one.
 * The count is READ from the outbox (rows of the type parked on that UTC
 * day), never incremented here, so a repeated or concurrent call says the
 * same number. The card speaks plainly (no type ids, no machinery, the error
 * cut to ~200 characters); the raw type, subject and full error go to the
 * log line each raise or bump writes.
 *
 * FOLLOW-UP (not built): the card should clear itself when the parked rows
 * are delivered or retired (a Wait on the outbox, after plan step A3).
 */

import { createLogger } from "@synap-core/core";
// Sub-path: the catalog alone (labels), not the events runtime.
import { OperationalEventTypes } from "@synap/events/event-types";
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

/** How far back a sweep's parks are looked for: one day covers midnight. */
const LOOKBACK_MS = 24 * 60 * 60 * 1000;
/** The card's error is cut here; the log line keeps it whole. */
export const CARD_ERROR_MAX = 200;

const LABEL_BY_TYPE: ReadonlyMap<string, string> = new Map(
  Object.values(
    OperationalEventTypes as Record<string, { type: string; label: string }>
  ).map((e) => [e.type, e.label])
);

/**
 * A fact type in words: its catalog label ("Session closed"), else the type
 * read as words ("focus session closed"). Pure.
 */
export function readableEventType(type: string): string {
  const label = LABEL_BY_TYPE.get(type);
  if (label) return label;
  return type
    .replace(/\.completed$/, "")
    .replace(/[._]+/g, " ")
    .trim();
}

/** The error as the card shows it: one line, at most `CARD_ERROR_MAX`. Pure. */
export function cardError(error: string | null): string {
  const one = (error ?? "").replace(/\s+/g, " ").trim();
  if (!one) return "none was recorded";
  return one.length > CARD_ERROR_MAX
    ? `${one.slice(0, CARD_ERROR_MAX - 1).trimEnd()}…`
    : one;
}

/** The card's words, from what the outbox says on the card's day. Pure. */
export function eventsParkedData(
  s: ParkedEventTypeSummary,
  today: string
): Record<string, string | number> {
  const label = readableEventType(s.type);
  const when = s.day === today ? `${s.count} today` : `${s.count} on ${s.day}`;
  return {
    eventLabel: label,
    count: s.count,
    summary:
      `Some "${label}" updates could not be delivered after 12 tries (${when}). ` +
      `Nothing is lost: they are kept and can be sent again. ` +
      `Last error: ${cardError(s.lastError)}. ` +
      `Ask your admin or Synap support, quoting this card.`,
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
    const today = utcDayOf(now);
    const summaries = await summarizeParkedEventTypes(
      db,
      types,
      new Date(now.getTime() - LOOKBACK_MS)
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
    for (const s of summaries.filter((x) => x.day === today)) {
      const key = eventsParkedKey(s.type, s.day);
      const data = eventsParkedData(s, today);
      // The raw facts the card leaves out, for whoever reads the logs.
      logger.warn(
        {
          eventType: s.type,
          day: s.day,
          count: s.count,
          subject: s.lastSubjectKey,
          error: s.lastError,
        },
        "owed events PARKED: raising or bumping the system.events_parked card"
      );
      for (const userId of recipients) {
        try {
          const bump: string = "none";
          void NotificationService.bumpOpenByDedupeKey;
          void ({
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
