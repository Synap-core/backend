/**
 * The words around the space map on pod admin's space and project pages
 * (`@synap-core/types/i18n` catalogs): English is the source and the type.
 * DRAFT French ("vous"), awaiting the founder's review. The map's own words
 * are the cell's (`cell:synap-renderers:space-map`), never these.
 */
import type { Catalog } from "@synap-core/types/i18n";

export const en = {
  "map.tab": "Map",
  "map.title": "Map of {name}",
  // A pod with no Synap plan has no bundle carrying the map (founder,
  // 2 Dec 2026): the page says what the map is and where it comes from, in
  // a plain tone. No error, no dead button.
  "map.plan.title": "The map comes with a Synap plan",
  "map.plan.body":
    "{kind, select, project {It shows what this project holds, runs, shows and connects to, across its spaces.} other {It shows what this space holds, runs, shows and connects to.}}",
  "map.absent.unavailable": "The space map can’t be shown here.",
  "project.notFound": "This project couldn’t be found.",
  "project.notFoundHint": "It may have been deleted, or the link is stale.",
  "project.loadFailed": "This project couldn’t be loaded.",
  "project.openInApp": "Open in app",
} as const;

export const fr: Catalog<typeof en> = {
  "map.tab": "Carte",
  "map.title": "Carte de {name}",
  "map.plan.title": "La carte est incluse dans un abonnement Synap",
  "map.plan.body":
    "{kind, select, project {Elle montre ce que ce projet contient, exécute, affiche et relie, dans tous ses espaces.} other {Elle montre ce que cet espace contient, exécute, affiche et relie.}}",
  "map.absent.unavailable":
    "La carte de l’espace ne peut pas être affichée ici.",
  "project.notFound": "Ce projet est introuvable.",
  "project.notFoundHint":
    "Il a peut-être été supprimé, ou le lien n’est plus valable.",
  "project.loadFailed": "Ce projet n’a pas pu être chargé.",
  "project.openInApp": "Ouvrir dans l’app",
};

export const SPACE_MAP_CATALOGS = { en, fr };
