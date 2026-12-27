/**
 * The panel's words for a recipe's KEYS (`recipe.ts` declares keys only).
 * A type, template, setting or option with no words fails
 * `personalize-model.test.ts`.
 */
import type { TFunction } from "@synap-core/types/i18n";
import type {
  PageSettingField,
  PageTemplate,
  PageType,
} from "../object/content/made-page";
import type { PersonalizeKey, en } from "./copy";

export type PanelT = TFunction<typeof en>;

export const typeWord = (t: PanelT, type: PageType): string =>
  t(`type.${type}`);

export const templateWord = (t: PanelT, template: PageTemplate): string =>
  t(`template.${template}`);

type SettingWord = Extract<PersonalizeKey, `setting.${string}`>;

export const settingKey = (field: PageSettingField) =>
  `setting.${field.key}` as SettingWord;

export const optionKey = (field: PageSettingField, option: string) =>
  `setting.${field.key}.${option}` as SettingWord;
