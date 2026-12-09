/**
 * The words of the Entities page's views (`@synap-core/types/i18n` catalogs):
 * the Map/List switch and the panel beside the whole graph. English is the
 * source and the type; DRAFT French ("vous"), awaiting the founder's review.
 * The graph's own words (filters, counts, empty states) are the cell's.
 */
import type { Catalog } from "@synap-core/types/i18n";

export const en = {
  "view.label": "Entities view",
  "view.map": "Map",
  "view.list": "List",
  "graph.label": "Graph of every entity",
  "graph.panel": "Selected entity",
  "graph.reading": "Reading…",
  "graph.untitled": "Untitled",
  "graph.gone": "Not found",
  "graph.goneBody": "This entity could not be read: it may have been deleted.",
  "graph.kind": "Kind",
  "graph.space": "Space",
  "graph.podWide": "Pod-wide",
  "graph.open": "Open",
  "graph.close": "Close",
} as const;

export const fr: Catalog<typeof en> = {
  "view.label": "Vue des entités",
  "view.map": "Carte",
  "view.list": "Liste",
  "graph.label": "Graphe de toutes les entités",
  "graph.panel": "Entité sélectionnée",
  "graph.reading": "Lecture…",
  "graph.untitled": "Sans titre",
  "graph.gone": "Introuvable",
  "graph.goneBody":
    "Cette entité n’a pas pu être lue : elle a peut-être été supprimée.",
  "graph.kind": "Type",
  "graph.space": "Espace",
  "graph.podWide": "Tout le pod",
  "graph.open": "Ouvrir",
  "graph.close": "Fermer",
};

export const ENTITIES_CATALOGS = { en, fr };
