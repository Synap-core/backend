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
  "graph.podWide": "Everywhere",
  "graph.open": "Open",
  "graph.close": "Close",
  "graph.toList": "Show the list",
  "member.description": "Every record you can see.",
  "member.search": "Search by name",
  "member.type": "Type",
  "member.type.all": "Every type",
  "member.space": "Space",
  "member.space.all": "Every space",
  "member.podWide": "In no space",
  "member.column.name": "Name",
  "member.column.type": "Type",
  "member.column.space": "Space",
  "member.column.changed": "Changed",
  "member.untitled": "Untitled",
  "member.failed": "Couldn’t load your records.",
  "member.kindsFailed": "Couldn’t load the types.",
  "member.spacesFailed": "Couldn’t load your spaces.",
  "member.empty":
    "Nothing here yet. Records you and your AI save will show here.",
  "member.noMatch": "No record matches these filters.",
  "member.focus.outside":
    "Not in the current view, shown because you opened it.",
  "member.focus.gone": "The record you opened could not be loaded.",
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
  "graph.podWide": "Partout",
  "graph.open": "Ouvrir",
  "graph.close": "Fermer",
  "graph.toList": "Afficher la liste",
  "member.description": "Toutes les fiches que vous pouvez voir.",
  "member.search": "Rechercher par nom",
  "member.type": "Type",
  "member.type.all": "Tous les types",
  "member.space": "Espace",
  "member.space.all": "Tous les espaces",
  "member.podWide": "Hors espace",
  "member.column.name": "Nom",
  "member.column.type": "Type",
  "member.column.space": "Espace",
  "member.column.changed": "Modifié",
  "member.untitled": "Sans titre",
  "member.failed": "Impossible de charger vos fiches.",
  "member.kindsFailed": "Impossible de charger les types.",
  "member.spacesFailed": "Impossible de charger vos espaces.",
  "member.empty":
    "Rien pour l’instant. Les fiches que vous et votre IA enregistrez s’afficheront ici.",
  "member.noMatch": "Aucune fiche ne correspond à ces filtres.",
  "member.focus.outside":
    "Hors de la vue actuelle, affichée parce que vous l’avez ouverte.",
  "member.focus.gone": "La fiche ouverte n’a pas pu être chargée.",
};

export const ENTITIES_CATALOGS = { en, fr };
