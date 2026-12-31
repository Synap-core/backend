/**
 * The Spaces grid's words, as catalogs (`@synap-core/types/i18n`): English is
 * the source and the type. DRAFT French ("vous"), awaiting the founder's
 * review.
 */
import type { Catalog } from "@synap-core/types/i18n";

export const en = {
  "page.readyMade": "Ready-made spaces",
  "page.description":
    "Every space on this pod: what it is for, what it holds and what it is linked to.",
  "summary.line":
    "{total, plural, one {# space} other {# spaces}} · {active} active this week",
  "filter.label": "Show",
  "filter.all": "All",
  "filter.active": "Active this week",
  "filter.inProject": "In a project",
  "filter.empty": "Empty",
  "filter.archived": "Archived",
  "stat.entities": "{n, plural, one {# entity} other {# entities}}",
  "stat.kinds": "{n, plural, one {# kind} other {# kinds}}",
  "stat.members": "{n, plural, one {# member} other {# members}}",
  "link.reads": "reads {name}",
  "link.feeds": "feeds {name}",
  "links.none": "Linked to nothing yet",
  "links.more": "+{n} more",
  "pill.system": "System",
  "action.create": "Create space",
  "state.failed": "Couldn’t load the spaces.",
  "state.none": "No spaces on this pod yet.",
  "state.noneHere": "No space matches this filter.",
} as const;

export const fr: Catalog<typeof en> = {
  "page.readyMade": "Espaces prêts à l’emploi",
  "page.description":
    "Tous les espaces de ce pod : à quoi chacun sert, ce qu’il contient et ce à quoi il est relié.",
  "summary.line":
    "{total, plural, one {# espace} other {# espaces}} · {active} actifs cette semaine",
  "filter.label": "Afficher",
  "filter.all": "Tous",
  "filter.active": "Actifs cette semaine",
  "filter.inProject": "Dans un projet",
  "filter.empty": "Vides",
  "filter.archived": "Archivés",
  "stat.entities": "{n, plural, one {# élément} other {# éléments}}",
  "stat.kinds": "{n, plural, one {# type} other {# types}}",
  "stat.members": "{n, plural, one {# membre} other {# membres}}",
  "link.reads": "lit {name}",
  "link.feeds": "alimente {name}",
  "links.none": "Relié à rien pour l’instant",
  "links.more": "+{n} de plus",
  "pill.system": "Système",
  "action.create": "Créer un espace",
  "state.failed": "Impossible de charger les espaces.",
  "state.none": "Aucun espace sur ce pod pour l’instant.",
  "state.noneHere": "Aucun espace ne correspond à ce filtre.",
};

export const SPACES_GRID_CATALOGS = { en, fr };
