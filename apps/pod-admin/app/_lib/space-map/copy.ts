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
  "map.absent.unavailable": "The space map can’t be shown here.",
  "project.notFound": "This project couldn’t be found.",
  "project.notFoundHint": "It may have been deleted, or the link is stale.",
  "project.loadFailed": "This project couldn’t be loaded.",
  "project.openInApp": "Open in app",
  // The space page (/workspaces/<id>). `space.back` names the console's
  // Spaces page (`navLabel("spaces")`, English until the nav has a catalog).
  "space.back": "Spaces",
  "space.tabs.label": "Space sections",
  "space.tab.overview": "Overview",
  "space.tab.members": "Members",
  "space.tab.apiKeys": "API keys",
  "space.tab.connections": "Connections",
  "space.tab.governance": "Governance",
  // The page's own mark (archived, or updated in the last 7 days, or not):
  // not the pod's space status, so not the status vocabulary's words.
  "space.mark.archived": "Archived",
  "space.mark.active": "Active",
  "space.mark.idle": "Idle",
  "space.updated": "updated {when}",
  "space.openInApp": "Open in app",
  "space.notFound": "This space couldn’t be found.",
  "space.notFoundHint": "It may have been deleted, or the link is stale.",
  "space.loadFailed": "This space couldn’t be loaded.",
  // A member's map on /open (decision 2fc8b713): the name read failed.
  // The space's home (the page's first tab, design dddd1207).
  "home.tab": "Home",
  "home.project.label": "Project",
  "home.project.all": "Whole space",
  "home.project.unavailable": "The projects couldn’t be listed.",
  "home.unavailable":
    "This space’s start page isn’t available on this pod. Showing its map.",
  "home.unreadable": "This space’s home couldn’t be read. Showing its map.",
  "home.noMain": "This space has no main thing to open on. Showing its map.",
  "home.door": "This space opens on {title}.",
  "home.door.open": "Open",
  "home.main": "Opens on {noun}.",
  "home.loadFailed": "This space’s home couldn’t be loaded.",
  "home.empty.title": "Nothing in {project} yet",
  "home.empty.body": "This project has nothing filed in this space.",
  "home.empty.start": "Start: {name}",
  "home.empty.more": "+{count} more",
  "home.empty.noPlaybook":
    "No playbook of this space starts a project’s work yet.",
  "home.empty.started": "Started: {name}",
  "home.empty.checkFailed":
    "Couldn’t check whether this project has anything here.",
  "open.map.loadFailed":
    "{kind, select, project {This project couldn’t be loaded.} other {This space couldn’t be loaded.}}",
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
  "space.back": "Espaces",
  "space.tabs.label": "Sections de l’espace",
  "space.tab.overview": "Vue d’ensemble",
  "space.tab.members": "Membres",
  "space.tab.apiKeys": "Clés d’API",
  "space.tab.connections": "Connexions",
  "space.tab.governance": "Gouvernance",
  "space.mark.archived": "Archivé",
  "space.mark.active": "Actif",
  "space.mark.idle": "Inactif",
  "space.updated": "mis à jour {when}",
  "space.openInApp": "Ouvrir dans l’app",
  "space.notFound": "Cet espace est introuvable.",
  "space.notFoundHint":
    "Il a peut-être été supprimé, ou le lien n’est plus valable.",
  "space.loadFailed": "Cet espace n’a pas pu être chargé.",
  "home.tab": "Accueil",
  "home.project.label": "Projet",
  "home.project.all": "Tout l’espace",
  "home.project.unavailable": "Les projets n’ont pas pu être listés.",
  "home.unavailable":
    "La page d’accueil de cet espace n’est pas disponible sur ce pod. Voici sa carte.",
  "home.unreadable":
    "L’accueil de cet espace n’a pas pu être lu. Voici sa carte.",
  "home.noMain":
    "Cet espace n’a pas d’objet principal sur lequel s’ouvrir. Voici sa carte.",
  "home.door": "Cet espace s’ouvre sur {title}.",
  "home.door.open": "Ouvrir",
  "home.main": "S’ouvre sur {noun}.",
  "home.loadFailed": "L’accueil de cet espace n’a pas pu être chargé.",
  "home.empty.title": "Rien dans {project} pour l’instant",
  "home.empty.body": "Ce projet n’a rien de classé dans cet espace.",
  "home.empty.start": "Démarrer : {name}",
  "home.empty.more": "+{count} autres",
  "home.empty.noPlaybook":
    "Aucun playbook de cet espace ne démarre encore le travail d’un projet.",
  "home.empty.started": "Démarré : {name}",
  "home.empty.checkFailed":
    "Impossible de vérifier si ce projet a quelque chose ici.",
  "open.map.loadFailed":
    "{kind, select, project {Ce projet n’a pas pu être chargé.} other {Cet espace n’a pas pu être chargé.}}",
};

export const SPACE_MAP_CATALOGS = { en, fr };
