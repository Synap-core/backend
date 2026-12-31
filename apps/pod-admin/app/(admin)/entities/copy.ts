/**
 * The words of the Entities page's views (`@synap-core/types/i18n` catalogs):
 * the Map/List switch and the panel beside the whole graph. English is the
 * source and the type; DRAFT French ("vous"), awaiting the founder's review.
 * The graph's own words (filters, counts, empty states) are the cell's.
 */
import type { Catalog } from "@synap-core/types/i18n";

export const en = {
  title: "Entities",
  "map.description": "Every entity you can read, and how they link.",
  "view.label": "Entities view",
  "view.map": "Map",
  "view.list": "List",
  "graph.label": "Graph of every entity",
  "graph.panel": "Selected entity",
  "graph.reading": "Reading…",
  "graph.untitled": "Untitled",
  /** A record someone else holds and has not shared: its name is theirs. */
  "graph.private": "Private record",
  "graph.gone": "Not found",
  "graph.goneBody": "This entity could not be read: it may have been deleted.",
  "graph.kind": "Kind",
  "graph.space": "Space",
  "graph.podWide": "Pod-wide",
  "graph.open": "Open",
  "graph.close": "Close",
  "graph.toList": "Show the list",
} as const;

export const fr: Catalog<typeof en> = {
  title: "Entités",
  "map.description": "Chaque entité que vous pouvez lire, et leurs liens.",
  "view.label": "Vue des entités",
  "view.map": "Carte",
  "view.list": "Liste",
  "graph.label": "Graphe de toutes les entités",
  "graph.panel": "Entité sélectionnée",
  "graph.reading": "Lecture…",
  "graph.untitled": "Sans titre",
  "graph.private": "Fiche privée",
  "graph.gone": "Introuvable",
  "graph.goneBody":
    "Cette entité n’a pas pu être lue : elle a peut-être été supprimée.",
  "graph.kind": "Type",
  "graph.space": "Espace",
  "graph.podWide": "Tout le pod",
  "graph.open": "Ouvrir",
  "graph.close": "Fermer",
  "graph.toList": "Afficher la liste",
};

export const ENTITIES_CATALOGS = { en, fr };
