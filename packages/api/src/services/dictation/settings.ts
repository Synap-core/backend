/**
 * The dictation engines' order and cloud switch — the pod-settings access
 * (WP6 S1). One read, one locked read-modify-write, the same shape as the
 * marketplace sources (`@synap/database` `utils/marketplace-sources.ts`).
 *
 * Storage: the singleton `pod_settings.settings.transcription`. The write
 * replaces only that key, so it can never clobber a setting written beside
 * it. The shape and its reading rules are `@synap-core/types/dictation`.
 */

import { db, drizzleSql, eq } from "@synap/database";
import { podSettings } from "@synap/database/schema";
import {
  readTranscriptionSettings,
  type TranscriptionSetting,
  type TranscriptionSettings,
} from "@synap-core/types/dictation";

export interface TranscriptionSettingsState extends TranscriptionSettings {
  /** Who last changed it, and when; null while it is the default. */
  changedBy: string | null;
  changedAt: string | null;
}

function stateOf(stored: TranscriptionSetting | undefined) {
  return {
    ...readTranscriptionSettings(stored),
    changedBy: stored?.changedBy ?? null,
    changedAt: stored?.changedAt ?? null,
  };
}

/** Read the setting. A failed read THROWS — never "no order". */
export async function readTranscriptionSettingsState(): Promise<TranscriptionSettingsState> {
  const [row] = await db
    .select({ settings: podSettings.settings })
    .from(podSettings)
    .orderBy(podSettings.createdAt)
    .limit(1);
  return stateOf(row?.settings?.transcription);
}

/**
 * Change the setting atomically: the singleton row is locked, `mutate` sees
 * the CURRENT setting and returns the next one. The caller has checked the
 * pod admin; this only stores.
 */
export async function updateTranscriptionSettings(
  changedBy: string,
  mutate: (current: TranscriptionSettings) => TranscriptionSettings
): Promise<TranscriptionSettingsState> {
  return db.transaction(async (tx) => {
    const [row] = await tx
      .select({ id: podSettings.id, settings: podSettings.settings })
      .from(podSettings)
      .orderBy(podSettings.createdAt)
      .limit(1)
      .for("update");
    const next = readTranscriptionSettings(
      mutate(readTranscriptionSettings(row?.settings?.transcription))
    );
    const stored: TranscriptionSetting = {
      ...next,
      changedBy,
      changedAt: new Date().toISOString(),
    };
    const patch = { transcription: stored };
    if (row) {
      await tx
        .update(podSettings)
        .set({
          settings: drizzleSql`coalesce(${podSettings.settings}, '{}'::jsonb) || ${JSON.stringify(patch)}::jsonb`,
          updatedAt: new Date(),
        })
        .where(eq(podSettings.id, row.id));
    } else {
      await tx.insert(podSettings).values({ settings: patch });
    }
    return stateOf(stored);
  });
}
