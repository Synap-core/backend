/**
 * The words around the space map on pod admin's space and project pages,
 * the space page's own chrome (`space.*`), and a member's map on `/open`
 * (`open.map.*`) (`@synap-core/types/i18n` catalogs): English is the source
 * and the type.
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
  "map.old.title": "This pod’s renderers are older than the map",
  "map.old.body":
    "Update them (Building blocks > Renderers) to get the map. Until then, the page keeps its identity and its tabs.",
  "map.absent.unavailable": "The space map can’t be shown here.",
  "project.notFound": "This project couldn’t be found.",
  "project.notFoundHint": "It may have been deleted, or the link is stale.",
  "project.loadFailed": "This project couldn’t be loaded.",
  // The space page (/workspaces/<id>). Its way back is the sidebar's
  // "Your pod" (scope nav), not a button of the page.
  "space.tabs.label": "Space sections",
  "space.tab.history": "History",
  "space.tab.overview": "Overview",
  "space.tab.extensions": "Extensions",
  "space.tab.members": "Members",
  "space.tab.apiKeys": "API keys",
  "space.door.sources": "Sources in this space",
  "space.door.keys": "Keys",
  "space.tab.governance": "Governance",
  // The page's own mark (archived, or updated in the last 7 days, or not):
  // not the pod's space status, so not the status vocabulary's words.
  "space.mark.archived": "Archived",
  "space.mark.active": "Used this week",
  "space.mark.idle": "Idle",
  "space.updated": "updated {when}",
  "space.notFound": "This space couldn’t be found.",
  "space.notFoundHint": "It may have been deleted, or the link is stale.",
  "space.loadFailed": "This space couldn’t be loaded.",
  // A member's map on /open (decision 2fc8b713): the name read failed.
  "open.map.loadFailed":
    "{kind, select, project {This project couldn’t be loaded.} other {This space couldn’t be loaded.}}",
} as const;

export const fr: Catalog<typeof en> = {
  "map.tab": "Carte",
  "map.title": "Carte de {name}",
  "map.plan.title": "La carte est incluse dans un abonnement Synap",
  "map.plan.body":
    "{kind, select, project {Elle montre ce que ce projet contient, exécute, affiche et relie, dans tous ses espaces.} other {Elle montre ce que cet espace contient, exécute, affiche et relie.}}",
  "map.old.title":
    "Les moteurs de rendu de ce pod sont plus anciens que la carte",
  "map.old.body":
    "Mettez-les à jour (Briques > Moteurs de rendu) pour l’obtenir. D’ici là, la page garde son identité et ses onglets.",
  "map.absent.unavailable":
    "La carte de l’espace ne peut pas être affichée ici.",
  "project.notFound": "Ce projet est introuvable.",
  "project.notFoundHint":
    "Il a peut-être été supprimé, ou le lien n’est plus valable.",
  "project.loadFailed": "Ce projet n’a pas pu être chargé.",
  "space.tabs.label": "Sections de l’espace",
  "space.tab.history": "Historique",
  "space.tab.overview": "Vue d’ensemble",
  "space.tab.extensions": "Extensions",
  "space.tab.members": "Membres",
  "space.tab.apiKeys": "Clés d’API",
  "space.door.sources": "Sources de cet espace",
  "space.door.keys": "Clés",
  "space.tab.governance": "Gouvernance",
  "space.mark.archived": "Archivé",
  "space.mark.active": "Utilisé cette semaine",
  "space.mark.idle": "Inactif",
  "space.updated": "mis à jour {when}",
  "space.notFound": "Cet espace est introuvable.",
  "space.notFoundHint":
    "Il a peut-être été supprimé, ou le lien n’est plus valable.",
  "space.loadFailed": "Cet espace n’a pas pu être chargé.",
  "open.map.loadFailed":
    "{kind, select, project {Ce projet n’a pas pu être chargé.} other {Cet espace n’a pas pu être chargé.}}",
};

export const SPACE_MAP_CATALOGS = { en, fr };
