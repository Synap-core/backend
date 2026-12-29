/**
 * The "Display" card of Profile and security: the person's language and
 * their light or dark choice, as catalogs (`@synap-core/types/i18n`): English
 * is the source and the type. A language is named in its own words in every
 * catalog ("Français", "English"). DRAFT French ("vous"), awaiting the
 * founder's review.
 */
import type { Catalog } from "@synap-core/types/i18n";

export const en = {
  "display.title": "Language and theme",
  "display.hint": "Only for you",
  "language.title": "Language",
  "language.hint":
    "The language this site speaks to you, wherever you sign in.",
  "language.en": "English",
  "language.fr": "Français",
  "language.failed": "Couldn’t change the language",
  "language.failedHint": "Nothing changed. Try again.",
  "mode.title": "Light or dark",
  "mode.hint": "Only on this device. System follows your device.",
  "mode.system": "System",
  "mode.light": "Light",
  "mode.dark": "Dark",
} as const;

export const fr: Catalog<typeof en> = {
  "display.title": "Langue et thème",
  "display.hint": "Pour vous seulement",
  "language.title": "Langue",
  "language.hint": "La langue de ce site, partout où vous vous connectez.",
  "language.en": "English",
  "language.fr": "Français",
  "language.failed": "Impossible de changer la langue",
  "language.failedHint": "Rien n’a changé. Réessayez.",
  "mode.title": "Clair ou sombre",
  "mode.hint": "Uniquement sur cet appareil. Système suit votre appareil.",
  "mode.system": "Système",
  "mode.light": "Clair",
  "mode.dark": "Sombre",
};
