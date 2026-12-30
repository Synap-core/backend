/**
 * THE WRITE DOOR of the pod's content language (language packs, W2a): the ONE
 * language the names of kinds, fields, statuses, views and playbooks are
 * written in, for everyone and every AI. The reader is
 * `readPodContentLanguage` (@synap/database); absent means English.
 *
 *  - Only a pod admin who is a signed-in PERSON writes it (the router checks
 *    both): an agent, a key or a Hub call never changes the pod's language.
 *  - Who changed it, when and from what is stored IN THE SAME UPDATE as the
 *    value (`contentLanguageChange`), under a row lock, and logged.
 *  - Setting it renames nothing by itself: each space's next update review
 *    offers its template's names in that language (W2b), never forced.
 */
import { randomUUID } from "node:crypto";
import {
  db,
  drizzleSql,
  eq,
  POD_CONTENT_LANGUAGE_SETTING,
  contentLanguageIsSet,
  contentLanguageOf,
} from "@synap/database";
import { podSettings } from "@synap/database/schema";
import type { Locale } from "@synap-core/types/i18n";
import { createLogger } from "@synap-core/core";

const logger = createLogger({ module: "pod-content-language" });

/** Stored beside the value, in the same update. */
export const POD_CONTENT_LANGUAGE_CHANGE_SETTING = "contentLanguageChange";

export interface PodContentLanguageChange {
  by: string;
  at: string;
  from: Locale;
  to: Locale;
}

export interface PodContentLanguageState {
  /** The language the pod's names are in (English when never chosen). */
  language: Locale;
  /** Whether someone chose it (false: the English default of an older pod). */
  chosen: boolean;
  /** The last change through this door; null when never changed here. */
  lastChange: PodContentLanguageChange | null;
}

function stateOf(settings: unknown): PodContentLanguageState {
  const change = (settings as Record<string, unknown> | null | undefined)?.[
    POD_CONTENT_LANGUAGE_CHANGE_SETTING
  ] as PodContentLanguageChange | undefined;
  return {
    language: contentLanguageOf(settings),
    chosen: contentLanguageIsSet(settings),
    lastChange: change && typeof change.by === "string" ? change : null,
  };
}

export async function readPodContentLanguageState(): Promise<PodContentLanguageState> {
  const [row] = await db
    .select({ settings: podSettings.settings })
    .from(podSettings)
    .orderBy(podSettings.createdAt)
    .limit(1);
  return stateOf(row?.settings);
}

/**
 * Set the pod's content language. The caller (`podContentLanguage.set`) has
 * checked the pod admin and the signed-in person.
 */
export async function setPodContentLanguage(input: {
  userId: string;
  language: Locale;
  now?: Date;
}): Promise<PodContentLanguageState> {
  const at = (input.now ?? new Date()).toISOString();
  const state = await db.transaction(async (tx) => {
    const [row] = await tx
      .select({ id: podSettings.id, settings: podSettings.settings })
      .from(podSettings)
      .orderBy(podSettings.createdAt)
      .limit(1)
      .for("update");
    const from = contentLanguageOf(row?.settings);
    const change: PodContentLanguageChange = {
      by: input.userId,
      at,
      from,
      to: input.language,
    };
    const patch = {
      [POD_CONTENT_LANGUAGE_SETTING]: input.language,
      [POD_CONTENT_LANGUAGE_CHANGE_SETTING]: change,
    };
    if (row) {
      await tx
        .update(podSettings)
        .set({
          settings: drizzleSql`coalesce(${podSettings.settings}, '{}'::jsonb) || ${JSON.stringify(patch)}::jsonb`,
          updatedAt: input.now ?? new Date(),
        })
        .where(eq(podSettings.id, row.id));
    } else {
      await tx
        .insert(podSettings)
        .values({ id: randomUUID(), settings: patch });
    }
    return stateOf({ ...((row?.settings as object) ?? {}), ...patch });
  });
  logger.info(
    {
      userId: input.userId,
      from: state.lastChange?.from,
      to: input.language,
    },
    "pod content language: set"
  );
  return state;
}
