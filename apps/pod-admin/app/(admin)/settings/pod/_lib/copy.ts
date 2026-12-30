/**
 * "Purpose and defaults": how AIs act on this pod, as catalogs
 * (`@synap-core/types/i18n`): English is the source and the type. The purpose
 * card has its own words (`_lib/pod-purpose/copy.ts`), the page's name is the
 * shell's (`settings.page.podDefaults`). DRAFT French ("vous"), awaiting the
 * founder's review.
 */
import type { Catalog } from "@synap-core/types/i18n";

export const en = {
  description: "What this pod is for, and how every AI acts on it.",
  "podLanguage.title": "Language of your company’s names",
  "podLanguage.hint":
    "The language the names of your company’s spaces, kinds and fields are written in, read by every AI that works here. Your own screen language is separate.",
  "podLanguage.en": "English",
  "podLanguage.fr": "Français",
  "podLanguage.unread": "Couldn’t read the company’s language",
  "podLanguage.failed": "Couldn’t change the company’s language",
  "podMode.notChanged": "Couldn’t change how your AIs work",
  "podMode.saved": "Your AIs now work: {mode}",
  "podMode.failed": "Couldn’t read how your AIs work.",
  "podMode.adminOnly": "Only an admin can change this.",
  "podMode.advanced": "Advanced: the switches below make up the mode.",
  "podDefaults.title": "How your AIs act",
  "podDefaults.hint":
    "Your company’s default for every AI. An AI’s own page can make it ask more, never less.",
  "podDefaults.failed": "Couldn’t read this setting.",
  "podDefaults.notChanged": "Couldn’t change this setting",
  "podDefaults.notChangedHint": "Nothing changed. Try again.",
  "podDefaults.on": "On",
  "podDefaults.off": "Off",
  "podDefaults.turnedOn": "On: {name}",
  "podDefaults.turnedOff": "Off: {name}",
  "podDefaults.adminOnly": "Only an admin can change these.",
  "podDefaults.floors": "These always ask",
  "podDefaults.rulesDoor": "Your approval rules",
  "podDefaults.switchesFailed": "Couldn’t read the other switches.",
  "podDefaults.floorsFailed": "Couldn’t read what always asks.",
  "podDefaults.change": "Change",
  "podDefaults.changeNamed": "Change: {name}",
  "podDefaults.save": "Save",
  "podDefaults.range": "From {min} to {max}",
  "podDefaults.saved": "Saved: {name}",
} as const;

export const fr: Catalog<typeof en> = {
  description: "À quoi sert ce pod, et comment toutes les IA y agissent.",
  "podLanguage.title": "Langue des noms de votre entreprise",
  "podLanguage.hint":
    "La langue dans laquelle sont écrits les noms des espaces, types et champs de votre entreprise, lue par chaque IA qui y travaille. La langue de votre écran est distincte.",
  "podLanguage.en": "English",
  "podLanguage.fr": "Français",
  "podLanguage.unread": "Impossible de lire la langue de l’entreprise",
  "podLanguage.failed": "Impossible de changer la langue de l’entreprise",
  "podMode.notChanged":
    "Impossible de changer la façon dont les IA travaillent",
  "podMode.saved": "Les IA travaillent désormais\u00a0: {mode}",
  "podMode.failed": "Impossible de lire la façon dont les IA travaillent.",
  "podMode.adminOnly": "Seul un administrateur peut le modifier.",
  "podMode.advanced":
    "Avancé\u00a0: les réglages ci-dessous composent le mode.",
  "podDefaults.title": "Comment vos IA agissent",
  "podDefaults.hint":
    "Le réglage par défaut de l’entreprise pour toutes les IA. La page d’une IA peut la faire demander davantage, jamais moins.",
  "podDefaults.failed": "Impossible de lire ce réglage.",
  "podDefaults.notChanged": "Impossible de modifier ce réglage",
  "podDefaults.notChangedHint": "Rien n’a changé. Réessayez.",
  "podDefaults.on": "Activé",
  "podDefaults.off": "Désactivé",
  "podDefaults.turnedOn": "Activé\u00a0: {name}",
  "podDefaults.turnedOff": "Désactivé\u00a0: {name}",
  "podDefaults.adminOnly": "Seul un administrateur peut les modifier.",
  "podDefaults.floors": "Ceci demande toujours",
  "podDefaults.rulesDoor": "Vos règles d’approbation",
  "podDefaults.switchesFailed": "Impossible de lire les autres réglages.",
  "podDefaults.floorsFailed": "Impossible de lire ce qui demande toujours.",
  "podDefaults.change": "Modifier",
  "podDefaults.changeNamed": "Modifier\u00a0: {name}",
  "podDefaults.save": "Enregistrer",
  "podDefaults.range": "De {min} à {max}",
  "podDefaults.saved": "Enregistré\u00a0: {name}",
};
