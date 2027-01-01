/**
 * THE DURATIONS TABLE (time plan c083faca, T-durations): one typed home for
 * the units of time and the pod's NAMED windows (a lapse, a look-back, a
 * retention, a dedupe, a stale-after, a review-by), so a duration is changed
 * in one place and read by name, never typed again by hand.
 *
 * - The units: {@link SECOND_MS} ... {@link WEEK_MS} ({@link DAY_MS} is the
 *   calendar module's, `zone.ts`, re-exported by the time barrel). A day in
 *   ms is never written as a literal outside this module (tripwire
 *   `time-durations-one-table`, an exact ratchet of what is left).
 * - The named windows: {@link DURATIONS}, each `{ days | hours | minutes |
 *   seconds }`, read in ms through {@link windowMs}. A window joins the
 *   table when its owner moves onto it; groups move one PR at a time.
 */
import { DAY_MS } from "./zone.js";

export const SECOND_MS = 1_000;
export const MINUTE_MS = 60 * SECOND_MS;
export const HOUR_MS = 60 * MINUTE_MS;
export const WEEK_MS = 7 * DAY_MS;

/** A span of time, by its unit(s): `{ days: 30 }`, `{ hours: 26 }`. */
export interface Duration {
  days?: number;
  hours?: number;
  minutes?: number;
  seconds?: number;
}

/** A {@link Duration} in milliseconds. */
export function durationMs(d: Duration): number {
  return (
    (d.days ?? 0) * DAY_MS +
    (d.hours ?? 0) * HOUR_MS +
    (d.minutes ?? 0) * MINUTE_MS +
    (d.seconds ?? 0) * SECOND_MS
  );
}

/**
 * THE NAMED WINDOWS, each said once, with whose rule it is. A reader takes
 * the window by name ({@link windowMs}, or the unit it is said in, e.g.
 * `DURATIONS.historyReadWindow.days` for a message), never a copy.
 */
export const DURATIONS = {
  /**
   * A history read's or a page's default window when the caller names no
   * start (founder decision T5: 30 days, 50 a page, 200 at most).
   */
  historyReadWindow: { days: 30 },
  /**
   * How long messages, runs and receipts stay hot before archive and drop
   * (founder decision T6, 3ca4223e: 90 days).
   */
  hotRetention: { days: 90 },
  /**
   * How long an automation's person is not told again that it leaves out their
   * conversations: a daily one would be noise.
   */
  leftOutConversationTold: { days: 30 },
  /**
   * How long the notice that a pod key was made or replaced is kept from being
   * sent twice for the same fact: the reactions job retries a whole move, and
   * a retry must not ring again.
   */
  podKeyNoticeOnce: { days: 1 },
  /**
   * How long the pod's record must read no paused thing lacking a Wait
   * before hold-resume's evaluation may switch off (W-off, decision F3).
   */
  holdResumeOffClean: { days: 7 },
  /**
   * The longest silence between two readings of that record (a daily read,
   * at most one 15-minute tick late): a longer gap is not a 0.
   */
  holdResumeOffMaxGap: { hours: 26 },
  /** How long one process keeps hold-resume's switch answer. */
  holdResumeSwitchCache: { minutes: 10 },
  /** How far ahead the decision-timeout sweep binds a decision's Wait. */
  decisionTimeoutHorizon: { hours: 24 },
  /**
   * The time-read caps' widths (`TIME_READ_CAPS`, `cell-bridge/time-reads`):
   * the longest month, quarter (31 + 31 + 31) and year a window may span.
   */
  readCapMonth: { days: 31 },
  readCapQuarter: { days: 93 },
  readCapYear: { days: 366 },
  /** How far ahead a date in a page is still a calendar chip: three years. */
  libraryDateChipHorizon: { days: 3 * 366 },
  /**
   * A held session wait's floor poll (`wait-for-answers.ts`). A safety net
   * only: the row NOTIFY wakes it, and every (re)LISTEN wakes every waiter
   * once, so a lost NOTIFY is recovered without it (pollers plan b14ac588, Q1).
   */
  sessionWaitFallbackPoll: { seconds: 30 },
  /**
   * How often an IDLE pg-boss worker polls its queue. A safety net only: a
   * job's arrival is pushed (`pgboss_job_arrival`, packages/events
   * job-arrival.ts), so a lost NOTIFY, a delayed job or a retry waits at most
   * this long (pollers plan b14ac588, step 6, D5).
   */
  jobIdleFallbackPoll: { seconds: 30 },
  /**
   * How old an owed fact must be before the push listener delivers it (the
   * door's own inline dispatch, in owe order, normally wins in this time).
   * Well under the sweeper's 30 s grace, so the push still beats it.
   */
  freshOwedMinAge: { seconds: 2 },
  /**
   * How long a new goal's fact waits for the rest of its birth (its people,
   * its edges, a born-closed close). The start ends it as soon as the goal is
   * whole; it runs out only when the start died, and the goal is then told.
   */
  goalBirthHold: { minutes: 2 },
  /**
   * How often a process re-reads whether a chat turn it runs was asked to stop.
   * A safety net only: the stop is pushed (`chat-turn-stop-listener.ts`, api).
   */
  chatTurnStopFallbackCheck: { seconds: 15 },
  /** A conversation wait's floor poll (the bridge's push channel), same net. */
  conversationWaitFallbackPoll: { seconds: 60 },
  /**
   * A delayed job's own wake timer is kept only up to this far ahead
   * (job-arrival.ts); further out, the idle poll is the floor.
   */
  delayedWakeHorizon: { minutes: 5 },
  /** Slack added to a delayed job's wake timer, so it fires just after due. */
  delayedWakeSlack: { seconds: 0.05 },
  /** pg-boss records a failure just after the handler throws; read it after. */
  jobNextDueReadDelay: { seconds: 0.25 },
  /** How long a burst of NOTIFYs is coalesced before the listener acts. */
  notifyDebounce: { seconds: 0.05 },
  /** After a feed wait returns: the bridge's next one starts within this. */
  feedGapGrace: { seconds: 5 },
} as const satisfies Record<string, Duration>;

export type DurationName = keyof typeof DURATIONS;

/** A named window of {@link DURATIONS} in milliseconds. */
export function windowMs(name: DurationName): number {
  return durationMs(DURATIONS[name]);
}
