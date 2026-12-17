/**
 * The Happened section's and the history tab's own words, as catalogs
 * (`@synap-core/types/i18n`): the range names, the section heading and its
 * states. A row's words come from the vocabulary door (`timeline-model.ts`).
 * DRAFT French ("vous").
 */
import type { Catalog } from "@synap-core/types/i18n";

export const en = {
  heading: "Happened",
  "range.label": "When",
  "range.today": "Today",
  "range.yesterday": "Yesterday",
  "range.last-7-days": "Last 7 days",
  "range.this-week": "This week",
  "range.this-month": "This month",
  "range.last-30-days": "Last 30 days",
  "range.on-this-day": "On this day",
  "range.all": "All time",
  empty: "Nothing happened in this space ({range}).",
  "empty.onThisDay": "Nothing happened in this space on this day before.",
  "empty.record": "No change recorded on it ({range}).",
  "empty.hint": "Pick a wider range to look further back.",
  failed: "Couldn’t load what happened.",
  partial:
    "Part of what happened couldn’t be loaded: this list may be missing some.",
  olderFailed: "Couldn’t load older changes.",
  refreshFailed:
    "Couldn’t refresh what happened. These are the changes last read.",
  showAll: "Show all",
  showOlder: "Show older changes",
} as const;

export const fr: Catalog<typeof en> = {
  heading: "Ce qui s’est passé",
  "range.label": "Quand",
  "range.today": "Aujourd’hui",
  "range.yesterday": "Hier",
  "range.last-7-days": "7 derniers jours",
  "range.this-week": "Cette semaine",
  "range.this-month": "Ce mois-ci",
  "range.last-30-days": "30 derniers jours",
  "range.on-this-day": "Ce jour-là",
  "range.all": "Depuis le début",
  empty: "Rien ne s’est passé dans cet espace ({range}).",
  "empty.onThisDay":
    "Rien ne s’est passé dans cet espace ce jour-là les années précédentes.",
  "empty.record": "Aucun changement enregistré ({range}).",
  "empty.hint": "Choisissez une période plus large pour remonter plus loin.",
  failed: "Impossible de charger ce qui s’est passé.",
  partial:
    "Une partie de ce qui s’est passé n’a pas pu être chargée : cette liste peut être incomplète.",
  olderFailed: "Impossible de charger les changements plus anciens.",
  refreshFailed: "Impossible d’actualiser. Voici les derniers changements lus.",
  showAll: "Tout afficher",
  showOlder: "Afficher les changements plus anciens",
};

export const HAPPENED_CATALOGS = { en, fr };
