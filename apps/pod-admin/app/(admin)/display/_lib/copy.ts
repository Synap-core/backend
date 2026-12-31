/**
 * Words of the Views and Building blocks pages (their header, part switch,
 * one search box and "Needs attention" row), as catalogs (`@synap-core/types/i18n`): English is the source and
 * the type. DRAFT French ("vous"), awaiting the founder's review. Each tab
 * keeps its own words in its folder (`renderers/_lib/copy.ts`, …); a tab's
 * label is here, as `tab.<key>`, and a part's as `part.<key>`, beside the
 * tab list (`display-tabs.ts`); the gallery / list switch's words are
 * `layout.*`.
 */
import type { Catalog } from "@synap-core/types/i18n";

export const en = {
  "page.description.views":
    "Every view of your pod: tables, boards, calendars, whiteboards.",
  "page.description.views.member":
    "The views you can open: tables, boards, calendars, whiteboards.",
  "page.find.views": "Find a view",
  "page.find.blocks": "Find a building block",
  "page.description.blocks":
    "The cells and renderers that draw your content, and where each is in use.",
  "tabs.label": "Parts of Building blocks",
  "tab.views": "Views",
  "tab.blocks": "Building blocks",
  "part.inUse": "In use",
  "part.cells": "Cells",
  "part.renderers": "Renderers",
  "layout.label": "Show as",
  "layout.gallery": "Gallery",
  "layout.list": "List",
  "layout.notSaved":
    "Couldn’t keep your choice. It applies on this page until you leave.",
  "search.views": "Search views",
  "search.kinds": "Search kinds",
  "search.cells": "Search cells",
  "search.places": "Search places",
  "inUse.title": "Where cells are used",
  "inUse.empty": "Nothing you can see uses a cell of its own yet.",
  "inUse.noMatch": "No place matches your search.",
  "inUse.drawnBy": "{what} · {cell}",
  "attention.title": "Needs attention",
  "attention.more": "{n} more",
  "section.kinds": "Each kind",
  "section.cells": "Cells",
  "nav.showAll": "Show all {n}",
  "filter.space": "Space",
  "filter.space.all": "All spaces",
  "filter.space.pod": "Everywhere",
  "filter.space.project": "All its spaces",
  "scope.failed": "Couldn’t read this project’s spaces.",
  "console.views": "Show",
  "console.inspector": "Details",
  "console.closeSheet": "Close {name}",
  "console.more": "More for {name}",
  "console.notFound":
    "This item is not in the list any more, or you cannot see it.",
  "console.clearFilters": "Clear filters",
  "preview.failed": "Couldn’t read this cell",
  "console.openPage": "Open as its own page",
  "state.empty.title": "Nothing to show here",
  "state.empty.body":
    "{what, select, card {This cell draws one record’s card, and there is no record here.} detail {This cell draws one record’s page, and there is no record here.} profile {This cell draws a kind’s home, and there is no kind here.} collection {This cell draws a view of many records, and there is no view here.} document {This cell draws a document, and there is no document here.} other {There is nothing here for it to draw.}}",
  "state.failed.body": "No answer came back. Nothing was changed.",
  "state.app.title": "Not drawn here",
  "state.app.body": "This cell can’t be drawn here yet, and nothing is wrong.",
  "action.whereUsed": "See where it is used",
  "console.backTo": "Back to {section}",
} as const;

export const fr: Catalog<typeof en> = {
  "page.description.views":
    "Toutes les vues de votre pod : tables, tableaux, calendriers, tableaux blancs.",
  "page.description.views.member":
    "Les vues que vous pouvez ouvrir : tables, tableaux, calendriers, tableaux blancs.",
  "page.find.views": "Trouver une vue",
  "page.find.blocks": "Trouver une brique",
  "page.description.blocks":
    "Les cellules et les moteurs de rendu qui dessinent votre contenu, et où chacun est utilisé.",
  "tabs.label": "Parties des briques",
  "tab.views": "Vues",
  "tab.blocks": "Briques",
  "part.inUse": "En usage",
  "part.cells": "Cellules",
  "part.renderers": "Moteurs de rendu",
  "layout.label": "Afficher en",
  "layout.gallery": "Galerie",
  "layout.list": "Liste",
  "layout.notSaved":
    "Impossible de garder votre choix. Il vaut sur cette page jusqu’à ce que vous la quittiez.",
  "search.views": "Rechercher des vues",
  "search.kinds": "Rechercher un type",
  "search.cells": "Rechercher une cellule",
  "search.places": "Rechercher un endroit",
  "inUse.title": "Où les cellules sont utilisées",
  "inUse.empty":
    "Rien de ce que vous voyez n’utilise encore sa propre cellule.",
  "inUse.noMatch": "Aucun endroit ne correspond à votre recherche.",
  "inUse.drawnBy": "{what} · {cell}",
  "attention.title": "À traiter",
  "attention.more": "{n} de plus",
  "section.kinds": "Chaque type",
  "section.cells": "Cellules",
  "nav.showAll": "Tout afficher ({n})",
  "filter.space": "Espace",
  "filter.space.all": "Tous les espaces",
  "filter.space.pod": "Partout",
  "filter.space.project": "Tous ses espaces",
  "scope.failed": "Impossible de lire les espaces de ce projet.",
  "console.views": "Afficher",
  "console.inspector": "Détails",
  "console.closeSheet": "Fermer {name}",
  "console.more": "Plus pour {name}",
  "console.notFound":
    "Cet élément n’est plus dans la liste, ou vous ne pouvez pas le voir.",
  "console.clearFilters": "Effacer les filtres",
  "preview.failed": "Impossible de lire cette cellule",
  "console.openPage": "Ouvrir sur sa propre page",
  "state.empty.title": "Rien à afficher ici",
  "state.empty.body":
    "{what, select, card {Cette cellule dessine la carte d’un enregistrement, et il n’y a pas d’enregistrement ici.} detail {Cette cellule dessine la page d’un enregistrement, et il n’y a pas d’enregistrement ici.} profile {Cette cellule dessine l’accueil d’un type, et il n’y a pas de type ici.} collection {Cette cellule dessine une vue de plusieurs enregistrements, et il n’y a pas de vue ici.} document {Cette cellule dessine un document, et il n’y a pas de document ici.} other {Il n’y a rien ici à dessiner.}}",
  "state.failed.body": "Aucune réponse. Rien n’a été modifié.",
  "state.app.title": "Pas dessiné ici",
  "state.app.body":
    "Cette cellule ne peut pas encore être dessinée ici, et rien n’est cassé.",
  "action.whereUsed": "Voir où elle est utilisée",
  "console.backTo": "Retour : {section}",
};

export const CATALOGS = { en, fr };

export type DisplayCopyKey = keyof typeof en;
