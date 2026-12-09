/**
 * The words AROUND the pod's map cells (`data-map`, `engine-map`,
 * `kinds-map`, `entity-graph` of the renderer bundle) on /data, /engine,
 * /kinds and /entities
 * (`@synap-core/types/i18n` catalogs): English is the source and the type.
 * DRAFT French ("vous"), awaiting the founder's review. The maps' own words
 * (legends, counts, empty states) are the cells', never these.
 */
import type { Catalog } from "@synap-core/types/i18n";

export const en = {
  "data-map.frame": "Map of the pod’s data",
  "data-map.plan.body":
    "It draws the things this pod holds and how they link, coloured by kind.",
  "engine-map.frame": "Map of the pod’s engine",
  "engine-map.plan.body":
    "It draws the processes, automations and tools, and how they work together.",
  "kinds-map.frame": "Map of the pod’s kinds",
  "kinds-map.plan.body":
    "It draws the kinds this pod holds and the relations between them.",
  "entity-graph.frame": "Graph of every entity",
  "entity-graph.plan.body":
    "It draws every entity you can read and how they link, coloured by kind.",
  // A pod with no Synap plan has no bundle carrying the maps (as the space
  // map, founder 2 Dec 2026): what the map is, in a plain tone, no error.
  "plan.title": "The map comes with a Synap plan",
  unavailable: "The map can’t be shown here.",
} as const;

export const fr: Catalog<typeof en> = {
  "data-map.frame": "Carte des données du pod",
  "data-map.plan.body":
    "Elle montre ce que ce pod contient et comment tout est relié, en couleur par type.",
  "engine-map.frame": "Carte du moteur du pod",
  "engine-map.plan.body":
    "Elle montre les processus, les automatisations et les outils, et comment ils travaillent ensemble.",
  "kinds-map.frame": "Carte des types du pod",
  "kinds-map.plan.body":
    "Elle montre les types que ce pod contient et les relations entre eux.",
  "entity-graph.frame": "Graphe de toutes les entités",
  "entity-graph.plan.body":
    "Il montre chaque entité que vous pouvez lire et leurs liens, en couleur par type.",
  "plan.title": "La carte est incluse dans un abonnement Synap",
  unavailable: "La carte ne peut pas être affichée ici.",
};

export const GRAPH_CELL_CATALOGS = { en, fr };
