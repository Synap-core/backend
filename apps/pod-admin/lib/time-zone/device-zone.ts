/**
 * Filling in a person's time zone from their device, the pure half of
 * `device-zone-sync.tsx` (time dimension plan 298c8e20, section 2.5).
 *
 * NAMED DEFAULT (lane timezone, session 3ecef672; the founder may override):
 * on sign-in, pod admin sends the browser's zone ONCE when the stored zone
 * is still the default UTC, the person never chose one, and the browser's
 * zone differs. The server re-checks the same conditions in one UPDATE
 * (`users.setTimeZone` source `device`), so a zone the person set is never
 * overwritten, UTC included.
 */

import { DEFAULT_TIME_ZONE, isTimeZone } from "@synap-core/types/time";

/**
 * The zone to send for this `users.me` answer, or `null` to send nothing:
 * the read has not answered, the person chose a zone, the stored zone is not
 * the default, or the device's zone is the default, unknown or the same.
 */
export function deviceZoneToSend(
  me:
    | { timezone?: string | null; timezoneChosen?: boolean | null }
    | null
    | undefined,
  deviceZone: string | null | undefined
): string | null {
  if (!me || me.timezoneChosen) return null;
  if ((me.timezone ?? DEFAULT_TIME_ZONE) !== DEFAULT_TIME_ZONE) return null;
  if (!isTimeZone(deviceZone) || deviceZone === DEFAULT_TIME_ZONE) return null;
  return deviceZone;
}
