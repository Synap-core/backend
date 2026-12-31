/**
 * The pod's content language: the ONE language the names of its kinds, fields,
 * statuses, views and playbooks are written in, for every person and every AI
 * (language packs, founder decision 1, 29 Dec 2026: one content language per
 * pod). A person's own screen language is separate (`users.locale`).
 *
 * Stored in `pod_settings.settings.contentLanguage`. Absent means English:
 * a pod made before the setting existed keeps its names until its owner
 * chooses (decision D2). A fresh pod takes its owner's language when its
 * general space is made (`ensureGeneralSpace`).
 *
 *   contentLanguageOf      the language a settings blob says (pure)
 *   readPodContentLanguage the ONE reader every pass asks
 *   claimPodContentLanguage set it once, only while it is unset (a fresh pod)
 *
 * The write door a person uses is the api's `podContentLanguage.set`
 * (pod admins signed in in person).
 */
import { DEFAULT_LOCALE, isLocale, type Locale } from "@synap-core/types/i18n";
import { asc, eq, sql as drizzleSql } from "drizzle-orm";
import { podSettings } from "../schema/pod-settings.js";

// Either the pod's client or a transaction of it.
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- any drizzle handle (db / tx)
type Executor = any;

/** The key in `pod_settings.settings`. */
export const POD_CONTENT_LANGUAGE_SETTING = "contentLanguage";

/** The language a settings blob says; English when unset or not a supported one. */
export function contentLanguageOf(settings: unknown): Locale {
  const value =
    settings && typeof settings === "object"
      ? (settings as Record<string, unknown>)[POD_CONTENT_LANGUAGE_SETTING]
      : undefined;
  return isLocale(value) ? value : DEFAULT_LOCALE;
}

/** Whether a settings blob holds a content language at all. */
export function contentLanguageIsSet(settings: unknown): boolean {
  return (
    !!settings &&
    typeof settings === "object" &&
    isLocale(
      (settings as Record<string, unknown>)[POD_CONTENT_LANGUAGE_SETTING]
    )
  );
}

async function singleton(
  executor: Executor
): Promise<{ id: string; settings: unknown } | undefined> {
  const [row] = await executor
    .select({ id: podSettings.id, settings: podSettings.settings })
    .from(podSettings)
    .orderBy(asc(podSettings.createdAt))
    .limit(1);
  return row;
}

/** The pod's content language. English when the pod never chose one. */
export async function readPodContentLanguage(
  executor: Executor
): Promise<Locale> {
  return contentLanguageOf((await singleton(executor))?.settings);
}

/**
 * The pod's content language, set to `language` first when it is unset. Never
 * changes a language already chosen: only a person changes it, through the
 * api's door. Returns the language the pod now has.
 */
export async function claimPodContentLanguage(
  executor: Executor,
  language: Locale
): Promise<Locale> {
  const row = await singleton(executor);
  if (row && contentLanguageIsSet(row.settings))
    return contentLanguageOf(row.settings);
  const patch = { [POD_CONTENT_LANGUAGE_SETTING]: language };
  if (!row) {
    await executor.insert(podSettings).values({ settings: patch });
    return language;
  }
  await executor
    .update(podSettings)
    .set({
      settings: drizzleSql`coalesce(${podSettings.settings}, '{}'::jsonb) || ${JSON.stringify(patch)}::jsonb`,
      updatedAt: new Date(),
    })
    .where(eq(podSettings.id, row.id));
  return language;
}
