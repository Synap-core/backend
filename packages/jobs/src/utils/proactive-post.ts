/**
 * What holds a proactive post back: the person's kill switch and their snooze.
 * Posting itself is `DeliveryService` / `routeSignal` (@synap/api).
 */

import type { ProactiveAiPreferences } from "@synap/database/schema";

/**
 * Every proactive type a producer can route to a notification: the api's
 * `notifications-one-write-door` tripwire reads this union from this file and
 * requires a registry row for each.
 */
export type ProactiveMessageType =
  | "morning_briefing"
  | "weekly_digest"
  | "health_check"
  | "nudge"
  | "insight"
  | "suggestion"
  | "alert";

/**
 * Why the person's proactive settings hold a proactive post back, or `null`
 * when nothing does: the kill switch, then an active snooze (`mutedUntil`).
 * The ONE reading of those two settings — the morning brief applies it too.
 */
export function proactivePostHeldBy(
  prefs: ProactiveAiPreferences,
  now: Date = new Date()
): "proactive_ai_disabled" | "muted_until_active" | null {
  if (!prefs.enabled) return "proactive_ai_disabled";
  if (prefs.mutedUntil) {
    const mutedUntilDate = new Date(prefs.mutedUntil);
    if (!isNaN(mutedUntilDate.getTime()) && mutedUntilDate > now) {
      return "muted_until_active";
    }
  }
  return null;
}
