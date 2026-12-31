/**
 * The panel's words for a recipe's KEYS (`recipe.ts` declares keys only).
 * A type, template, setting or option with no words fails
 * `personalize-model.test.ts`.
 */
import type { TFunction } from "@synap-core/types/i18n";
import { useConsoleLocale, useT } from "../../../lib/i18n/locale-provider";
import type {
  PageLanguage,
  PageRecipe,
  PageSettingField,
  PageTemplate,
  PageType,
} from "../object/content/made-page";
import { PERSONALIZE_CATALOGS, type PersonalizeKey, type en } from "./copy";
import type { MadePage } from "./personalize-model";

export type PanelT = TFunction<typeof en>;

export const typeWord = (t: PanelT, type: PageType): string =>
  t(`type.${type}`);

export const templateWord = (t: PanelT, template: PageTemplate): string =>
  t(`template.${template}`);

/** The language a page is made in: the console's, where a template has it. */
export function usePageLanguage(): PageLanguage {
  return useConsoleLocale() === "fr" ? "fr" : "en";
}

/** What a made page is called: "Slides · Pitch". */
export const pageName = (t: PanelT, recipe: PageRecipe): string =>
  `${typeWord(t, recipe.type)} · ${templateWord(t, recipe.template)}`;

/** What tells a made page from another of its name, and who can open it. */
export function usePageLine(): (page: MadePage) => string {
  const t = useT(PERSONALIZE_CATALOGS);
  const lang = usePageLanguage();
  // With the time: two made the same day are told apart.
  const when = new Intl.DateTimeFormat(lang === "fr" ? "fr-FR" : "en-GB", {
    dateStyle: "medium",
    timeStyle: "short",
  });
  return (p) =>
    [
      when.format(p.changedAt),
      p.pdf ? t("start.pdf") : null,
      p.mine ? null : t("start.others"),
      p.public === "live"
        ? t("start.public")
        : p.public === "unknown"
          ? t("start.unknown")
          : null,
    ]
      .filter(Boolean)
      .join(" · ");
}

type SettingWord = Extract<PersonalizeKey, `setting.${string}`>;

export const settingKey = (field: PageSettingField) =>
  `setting.${field.key}` as SettingWord;

export const optionKey = (field: PageSettingField, option: string) =>
  `setting.${field.key}.${option}` as SettingWord;
