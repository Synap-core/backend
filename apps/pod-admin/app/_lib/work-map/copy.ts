/**
 * The words AROUND the work map (the `work-map` cell of the renderer bundle:
 * a project's goals, or one goal's sessions) and of what the goal page says
 * about where a goal sits (`@synap-core/types/i18n` catalogs): English is
 * the source and the type. DRAFT French ("vous"), awaiting the founder's
 * review. The map's own words (cards, notes, empty and failed states) are
 * the cell's, never these; nouns and wait kinds come from the vocabulary.
 */
import {
  ambientCatalogLocale,
  createT,
  type Catalog,
} from "@synap-core/types/i18n";

export const en = {
  "goals.frame": "Map of {name}’s goals",
  "sessions.frame": "Map of the work on {name}",
  // A pod with no Synap plan has no bundle carrying the map (as the space
  // map, founder 2 Dec 2026): what the map is, in a plain tone, no error.
  "plan.title": "The map comes with a Synap plan",
  "goals.plan.body":
    "It draws this project’s goals: the main goal, the goals under it and what blocks what.",
  unavailable: "The map can’t be shown here.",

  "project.notFound": "This project doesn’t exist, or you can’t see it.",
  "project.loadFailed": "This project couldn’t be loaded.",

  "goal.parent": "Part of",
  "goal.pillars": "Pillars",
  "goal.pillars.failed": "Couldn’t be read",
  "goal.kpi.target": "Target {target}",
  "goal.kpi.statedBy": "stated by {who}, not measured",
  "goal.kpi.statedByYou": "stated by you, not measured",
  "goal.kpi.stated": "stated, not measured",
  "goal.kpi.notStated": "no value stated yet",
  "goal.rollup.aria": "Where the work under this goal stands",
  "goal.rollup.stuck":
    "{n, plural, one {# session stuck} other {# sessions stuck}}",
  "goal.rollup.waits": "Waiting on:",
  "goal.rollup.wait": "{kind} ({n})",
  "goal.rollup.failed": "Where this goal sits couldn’t be read.",
  "goal.retry": "Try again",
} as const;

export const fr: Catalog<typeof en> = {
  "goals.frame": "Carte des objectifs de {name}",
  "sessions.frame": "Carte du travail sur {name}",
  "plan.title": "La carte est incluse dans un abonnement Synap",
  "goals.plan.body":
    "Elle montre les objectifs de ce projet : l’objectif principal, ceux qui en dépendent et ce qui bloque quoi.",
  unavailable: "La carte ne peut pas être affichée ici.",

  "project.notFound": "Ce projet n’existe pas, ou vous ne pouvez pas le voir.",
  "project.loadFailed": "Ce projet n’a pas pu être chargé.",

  "goal.parent": "Fait partie de",
  "goal.pillars": "Piliers",
  "goal.pillars.failed": "N’a pas pu être lu",
  "goal.kpi.target": "Cible {target}",
  "goal.kpi.statedBy": "déclaré par {who}, non mesuré",
  "goal.kpi.statedByYou": "déclaré par vous, non mesuré",
  "goal.kpi.stated": "déclaré, non mesuré",
  "goal.kpi.notStated": "aucune valeur déclarée pour l’instant",
  "goal.rollup.aria": "Où en est le travail sous cet objectif",
  "goal.rollup.stuck":
    "{n, plural, one {# session bloquée} other {# sessions bloquées}}",
  "goal.rollup.waits": "En attente de :",
  "goal.rollup.wait": "{kind} ({n})",
  "goal.rollup.failed": "La place de cet objectif n’a pas pu être lue.",
  "goal.retry": "Réessayer",
};

export const WORK_MAP_CATALOGS = { en, fr };

/** The translator outside a hook (pure models), in the ambient catalog locale. */
export function workMapT() {
  return createT(ambientCatalogLocale(), { en, fr });
}
