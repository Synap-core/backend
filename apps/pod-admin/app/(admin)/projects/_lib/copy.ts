/**
 * The Projects grid's words, as catalogs (`@synap-core/types/i18n`): English
 * is the source and the type. DRAFT French ("vous"), awaiting the founder's
 * review. Status words come from the vocabulary, never from here.
 */
import type { Catalog } from "@synap-core/types/i18n";

export const en = {
  "page.description":
    "Every project on this pod: where it stands, its main goal and the spaces it uses.",
  "filter.label": "Status",
  "filter.all": "All",
  "pill.sample": "Sample",
  "goal.main": "Goal: {name}",
  "progress.goals": "{closed} of {total} goals closed",
  "stat.due": "Due {date}",
  "stat.noGoal": "No goal yet",
  "links.none": "Uses no space yet",
  "links.more": "+{n} more",
  "state.failed": "Couldn’t load the projects.",
  "state.none":
    "No projects on this pod yet. A project cuts across spaces: start one in the app.",
  "state.noneHere": "No project has this status.",
} as const;

export const fr: Catalog<typeof en> = {
  "page.description":
    "Tous les projets de ce pod : où chacun en est, son objectif principal et les espaces qu’il utilise.",
  "filter.label": "Statut",
  "filter.all": "Tous",
  "pill.sample": "Exemple",
  "goal.main": "Objectif : {name}",
  "progress.goals": "{closed} sur {total} objectifs clos",
  "stat.due": "Échéance {date}",
  "stat.noGoal": "Pas encore d’objectif",
  "links.none": "N’utilise encore aucun espace",
  "links.more": "+{n} de plus",
  "state.failed": "Impossible de charger les projets.",
  "state.none":
    "Aucun projet sur ce pod pour l’instant. Un projet traverse les espaces : lancez-en un dans l’app.",
  "state.noneHere": "Aucun projet n’a ce statut.",
};

export const PROJECTS_GRID_CATALOGS = { en, fr };
