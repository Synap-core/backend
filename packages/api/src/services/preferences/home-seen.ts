/**
 * The person's "last seen" marker (`user_preferences.home_last_seen_at`): ONE
 * per person, shared by pod admin's Home (`preferences.markHomeSeen`, tRPC) and
 * an app on the person's connection (`GET|PUT /api/hub/users/me/seen`), so
 * "what moved since you left" follows the person across devices.
 *
 * Owner row only (the key is the caller's own user id, never a request field).
 * The marker never moves backwards: a write keeps the later of the stored and
 * the given time, in one statement, so two devices racing cannot lose the later.
 */

import { db, eq, drizzleSql } from "@synap/database";
import { userPreferences } from "@synap/database/schema";

/** How far ahead of the server clock a given time may be (device clock skew). */
export const HOME_SEEN_MAX_FUTURE_SKEW_MS = 5 * 60_000;

/** The stored marker as ISO, or null when it was never stamped. */
export async function readHomeSeenAt(userId: string): Promise<string | null> {
  const [row] = await db
    .select({ at: userPreferences.homeLastSeenAt })
    .from(userPreferences)
    .where(eq(userPreferences.userId, userId))
    .limit(1);
  return row?.at ? row.at.toISOString() : null;
}

/**
 * Stamp the marker at `at` (default now) and return what is stored: the later
 * of the old and the new value. The caller has already refused a time in the
 * future (`homeSeenFutureRefusal`).
 */
export async function markHomeSeen(
  userId: string,
  at: Date = new Date()
): Promise<string> {
  const now = new Date();
  const [row] = await db
    .insert(userPreferences)
    .values({ userId, homeLastSeenAt: at, updatedAt: now })
    .onConflictDoUpdate({
      target: userPreferences.userId,
      set: {
        homeLastSeenAt: drizzleSql`GREATEST(COALESCE(${userPreferences.homeLastSeenAt}, ${at.toISOString()}::timestamptz), ${at.toISOString()}::timestamptz)`,
        updatedAt: now,
      },
    })
    .returning({ at: userPreferences.homeLastSeenAt });
  return (row?.at ?? at).toISOString();
}

/** A time too far in the future to be a clock skew, or null when it is fine. */
export function homeSeenFutureRefusal(
  at: Date,
  nowMs = Date.now()
): string | null {
  return at.getTime() > nowMs + HOME_SEEN_MAX_FUTURE_SKEW_MS
    ? "`at` is in the future. The seen marker is the time you last looked, never later than now."
    : null;
}
