/**
 * When the CP linked the person to Synap Cloud itself, at their accept of a pod
 * invite (`user_preferences.ui_preferences.cloudLinkRecordedAt`). The invite's
 * Done screen reads it back: a Synap Cloud join returns to the page after the
 * accept, so it never sees the accept's result.
 *
 * Owner row only: the key is the user id of the person who accepted, never a
 * request field.
 */

import { db, drizzleSql } from "@synap/database";
import { userPreferences } from "@synap/database/schema";

/** Merged into the stored object in one statement: the other keys are kept. */
export async function markCloudLinked(userId: string): Promise<void> {
  const now = new Date();
  const mark = { cloudLinkRecordedAt: now.toISOString() };
  await db
    .insert(userPreferences)
    .values({ userId, uiPreferences: mark, updatedAt: now })
    .onConflictDoUpdate({
      target: userPreferences.userId,
      set: {
        uiPreferences: drizzleSql`coalesce(${userPreferences.uiPreferences}, '{}'::jsonb) || ${JSON.stringify(mark)}::jsonb`,
        updatedAt: now,
      },
    });
}
