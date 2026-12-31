/**
 * Interfaces and its Apps page, as catalogs (`@synap-core/types/i18n`):
 * English is the source and the type. DRAFT French ("vous"), awaiting the
 * founder's review. The Pages section's words are the Pages list's own
 * (`documents/_lib/copy.ts`); a renderer pack's name is Renderers'.
 */
import type { Catalog } from "@synap-core/types/i18n";

export const en = {
  "interfaces.title": "Interfaces",
  "interfaces.description": "The apps you open and the pages you share.",
  readyMade: "Ready-made apps",
  "apps.title": "Apps",
  "apps.description": "Everything you can open, made here or connected.",
  "apps.showAll": "Show all apps",
  "apps.row": "Apps",
  "apps.open": "Open {name}",
  "apps.newTab": "(opens in a new tab)",
  "apps.from.made": "Made here",
  "apps.from.connected": "Connected",
  "apps.search": "Search apps",
  "apps.noMatch": "No app matches your search.",
  "apps.clear": "Clear search",
  "apps.empty":
    "No app yet. Apps made here, and the ones you connect, show here.",
  "apps.failed": "Couldn’t read your apps.",
  "apps.partial.made": "Couldn’t read the apps made here.",
  "apps.partial.connected": "Couldn’t read the apps you connected.",
  "renderer.drawnBy": "Your boards, pages and cards are drawn by {name}",
  "renderer.plain":
    "Your boards and pages show as plain cards. A renderer draws them",
  "renderer.choose": "Choose what draws them",
  "renderer.whatIsIt": "What is that?",
  "renderer.seeHow": "See how",
} as const;

export const fr: Catalog<typeof en> = {
  "interfaces.title": "Interfaces",
  "interfaces.description":
    "Les applications que vous ouvrez et les pages que vous partagez.",
  readyMade: "Applications prêtes à l’emploi",
  "apps.title": "Applications",
  "apps.description": "Tout ce que vous pouvez ouvrir, créé ici ou connecté.",
  "apps.showAll": "Afficher toutes les applications",
  "apps.row": "Applications",
  "apps.open": "Ouvrir {name}",
  "apps.newTab": "(s’ouvre dans un nouvel onglet)",
  "apps.from.made": "Créée ici",
  "apps.from.connected": "Connectée",
  "apps.search": "Rechercher une application",
  "apps.noMatch": "Aucune application ne correspond à votre recherche.",
  "apps.clear": "Effacer la recherche",
  "apps.empty":
    "Aucune application pour l’instant. Les applications créées ici, et celles que vous connectez, s’affichent ici.",
  "apps.failed": "Impossible de lire vos applications.",
  "apps.partial.made": "Impossible de lire les applications créées ici.",
  "apps.partial.connected":
    "Impossible de lire les applications que vous avez connectées.",
  "renderer.drawnBy":
    "Vos tableaux, pages et cartes sont dessinés par : {name}",
  "renderer.plain":
    "Vos tableaux et pages s’affichent en cartes simples. Un moteur de rendu les dessine",
  "renderer.choose": "Choisir qui les dessine",
  "renderer.whatIsIt": "Qu’est-ce que c’est ?",
  "renderer.seeHow": "Voir comment",
};

export const CATALOGS = { en, fr };
