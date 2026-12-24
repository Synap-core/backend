/**
 * The words of a space's default Home, as catalogs (`@synap-core/types/i18n`):
 * English is the source and the type. DRAFT French ("vous"), awaiting the
 * founder's review. A first step's title, sentence and button are the pod's
 * own words, shown as they come.
 */
import type { Catalog } from "@synap-core/types/i18n";

export const en = {
  loading: "Loading this space’s Home",
  failed: "This space’s Home couldn’t be loaded.",
  untitled: "Untitled",

  "mark.justAdded": "Just added",
  "mark.firstDone": "First one added",
  manage: "Manage",
  "manage.label": "Manage {name} in Extensions",
  "next.dated": "{title} is next, on {date}",
  "next.plain": "Pick up where you left off",
  "next.button": "Continue {title}",
  readOnly:
    "You can read this space. Someone who can write in it adds the first one.",
  "type.count": "{count} {name}",
  "ext.title": "Extensions",
  "ext.notStarted": "Not started: {title}",
  "ext.noTypes": "It adds no types of its own.",
  unread: "What {name} holds couldn’t be read.",
  "unread.latest": "The latest records of {name} couldn’t be read.",
  incomplete: "Some types may be missing: an extension couldn’t be read.",
  "ext.noTypes.button": "See it in Extensions",

  "own.empty.title": "{space} is empty",
  "own.empty.body": "Add an extension: it brings types, views and processes.",
  "own.empty.button": "Open the Marketplace",

  in: "In {space}",
  showAll: "Show all {n}",
  off: "{n, plural, one {{names} is off.} other {{names} are off.}} {n, plural, one {Its records are kept.} other {Their records are kept.}}",
  "off.door": "Switch back on in Extensions",

  "map.title": "Map",
  "map.caption": "What this space holds",
  "map.open": "Open the map",
  "map.more": "+{n}",

  "discover.title": "Add to {space}",
  "discover.unavailable": "The extensions you could add couldn’t be listed.",
} as const;

export const fr: Catalog<typeof en> = {
  loading: "Chargement de l’accueil de cet espace",
  failed: "L’accueil de cet espace n’a pas pu être chargé.",
  untitled: "Sans titre",

  "mark.justAdded": "Tout juste ajoutée",
  "mark.firstDone": "Premier ajout fait",
  manage: "Gérer",
  "manage.label": "Gérer {name} dans Extensions",
  "next.dated": "À venir : {title}, le {date}",
  "next.plain": "Reprenez où vous en étiez",
  "next.button": "Continuer {title}",
  readOnly:
    "Vous pouvez lire cet espace. Une personne qui peut y écrire fait le premier ajout.",
  "type.count": "{count} {name}",
  "ext.title": "Extensions",
  "ext.notStarted": "Pas commencé : {title}",
  "ext.noTypes": "Elle n’ajoute aucun type.",
  unread: "Impossible de lire ce que contient {name}.",
  "unread.latest": "Impossible de lire les dernières fiches de {name}.",
  incomplete:
    "Il manque peut-être des types : une extension n’a pas pu être lue.",
  "ext.noTypes.button": "La voir dans Extensions",

  "own.empty.title": "{space} est vide",
  "own.empty.body":
    "Ajoutez une extension : elle apporte des types, des vues et des processus.",
  "own.empty.button": "Ouvrir la Marketplace",

  in: "Dans {space}",
  showAll: "Tout afficher ({n})",
  off: "{n, plural, one {{names} est désactivée.} other {{names} sont désactivées.}} {n, plural, one {Ses fiches sont conservées.} other {Leurs fiches sont conservées.}}",
  "off.door": "Réactiver dans Extensions",

  "map.title": "Carte",
  "map.caption": "Ce que contient cet espace",
  "map.open": "Ouvrir la carte",
  "map.more": "+{n}",

  "discover.title": "Ajouter à {space}",
  "discover.unavailable":
    "Les extensions que vous pourriez ajouter n’ont pas pu être listées.",
};

export const DEFAULT_HOME_CATALOGS = { en, fr };
