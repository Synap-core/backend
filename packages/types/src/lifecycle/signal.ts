/**
 * STATUS SIGNALS (status-flow plan W6) — what the hourly watcher notices about
 * a thing that stands still, and raises once per episode as the derived event
 * `<subjectType>.signal.completed`:
 *
 *   stuck            — longer in its step than the step's `stuckAfterDays`;
 *   late             — the date its step is bound to (`dateBinding`) passed;
 *   approaching      — that date is at most {@link DATE_APPROACHING_DAYS} ahead;
 *   hold_review_due  — its pause's `reviewBy` passed and it is still paused.
 *
 * And three about DEV WORK (plan 5513a09a P4.1), raised on the session that
 * owns it (`api/services/status/dev-signals.ts`, read from the newest
 * `dev.repo_snapshot` of each repo):
 *
 *   pr_green_unmerged — a ready PR's checks are green and it was left
 *                       unmerged;
 *   pr_red_idle       — a ready PR's checks are red (its own red, not main's)
 *                       and nothing was pushed since;
 *   main_red_unowned  — a repo's main is red and nobody owns the fix (no
 *                       active `main red: <repo> …` session started since
 *                       it turned red, no fix PR named), told to the session
 *                       of the PR that turned it red.
 *
 * Calendar time only (plan Q3.1): no business days. A date is cut in the
 * thing's owner's day (time plan T1): the caller passes the owner's zone, UTC
 * when none is known. Pure: imports only the time vocabulary.
 */

import { DEFAULT_TIME_ZONE, dueAtIn } from "../time/zone.js";

export const STATUS_SIGNALS = [
  "stuck",
  "late",
  "approaching",
  "hold_review_due",
  "pr_green_unmerged",
  "pr_red_idle",
  "main_red_unowned",
] as const;
export type StatusSignal = (typeof STATUS_SIGNALS)[number];

/** True when `value` is a status signal this build knows. */
export function isStatusSignal(value: unknown): value is StatusSignal {
  return (
    typeof value === "string" &&
    (STATUS_SIGNALS as readonly string[]).includes(value)
  );
}

/** "Approaching": the bound date is due within this many days. One default. */
export const DATE_APPROACHING_DAYS = 3;

const DAY_MS = 86_400_000;

/**
 * When a bound date falls DUE, in ms, for an owner in `timeZone`: THE due rule
 * (`dueAtIn`, `@synap-core/types/time`), the one repeating items' "past due"
 * asks too. A date (`2026-10-20`, or that date at midnight UTC) at the END of
 * that day in the zone, so a thing due on the 20th is late from the owner's
 * 21st; a timestamp at that instant. `null` when the value is not a date.
 */
export function dateDueAt(
  value: unknown,
  timeZone: string = DEFAULT_TIME_ZONE
): number | null {
  return dueAtIn(value, timeZone);
}

/**
 * The date signal of a thing standing in a step bound to `value`: late once it
 * is due, approaching within {@link DATE_APPROACHING_DAYS} before, else null.
 * `beganAt` = when that state began (ISO): the due moment, or the start of
 * the approaching window. `timeZone` = the thing's owner's zone.
 */
export function dateSignalOf(
  value: unknown,
  now: number = Date.now(),
  timeZone: string = DEFAULT_TIME_ZONE
): {
  signal: "late" | "approaching";
  dueAt: string;
  beganAt: string;
} | null {
  const due = dateDueAt(value, timeZone);
  if (due === null) return null;
  const dueAt = new Date(due).toISOString();
  if (due <= now) return { signal: "late", dueAt, beganAt: dueAt };
  const windowMs = DATE_APPROACHING_DAYS * DAY_MS;
  if (due - now <= windowMs) {
    return {
      signal: "approaching",
      dueAt,
      beganAt: new Date(due - windowMs).toISOString(),
    };
  }
  return null;
}
