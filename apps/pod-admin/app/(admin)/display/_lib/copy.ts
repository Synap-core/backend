/**
 * Display page words (`/display`: its header, sidebar, one search box and
 * "Needs attention" row), as catalogs (`@synap-core/types/i18n`): English is the source and
 * the type. DRAFT French ("vous"), awaiting the founder's review. Each tab
 * keeps its own words in its folder (`renderers/_lib/copy.ts`, …); a tab's
 * label is here, as `tab.<key>`, and a part's as `part.<key>`, beside the
 * tab list (`display-tabs.ts`); the gallery / list switch's words are
 * `layout.*`.
 */
import type { Catalog } from "@synap-core/types/i18n";

export const en = {
  "page.description": "How your pod’s content is shown, here and in your apps.",
  "tabs.label": "Display sections",
  "tab.views": "Views and boards",
  "tab.pages": "Pages",
  "tab.looks": "Looks",
  "tab.blocks": "Building blocks",
  "part.kinds": "Each kind",
  "part.surfaces": "Single objects",
  "part.cells": "Cells",
  "part.renderers": "Renderers",
  "part.renderers.pod": "Renderers · whole pod",
  "layout.label": "Show as",
  "layout.gallery": "Gallery",
  "layout.list": "List",
  "layout.notSaved":
    "Couldn’t keep your choice. It applies on this page until you leave.",
  "search.views": "Search views and boards",
  "search.pages": "Search pages",
  "search.kinds": "Search kinds",
  "search.cells": "Search cells",
  "count.failed": "Couldn’t count",
  "attention.title": "Needs attention",
  "attention.more": "{n} more",
  "section.looks": "Looks",
  "section.cells": "Cells",
  "section.pages": "Pages",
  "nav.label": "Display",
  "nav.showAll": "Show all {n}",
  "nav.listFailed": "Couldn’t read this list",
  "filter.space": "Space",
  "filter.space.all": "All spaces",
  "filter.space.pod": "Whole pod",
  "filter.space.project": "All its spaces",
  "scope.failed": "Couldn’t read this project’s spaces.",
  "console.views": "Show",
  "console.inspector": "Details",
  "console.closeSheet": "Close {name}",
  "console.more": "More for {name}",
  "console.notFound":
    "This item is not in the list any more, or you cannot see it.",
  "console.tryAgain": "Try again",
  "console.clearFilters": "Clear filters",
  "preview.failed": "Couldn’t read this cell",
  "preview.notHere": "No small preview",
  "preview.nothing": "Nothing to show",
  "console.openPage": "Open as its own page",
  "state.empty.title": "Nothing to show here",
  "state.empty.body":
    "{what, select, card {This cell draws one record’s card, and there is no record here.} detail {This cell draws one record’s page, and there is no record here.} profile {This cell draws a kind’s home, and there is no kind here.} collection {This cell draws a view of many records, and there is no view here.} document {This cell draws a document, and there is no document here.} other {There is nothing here for it to draw.}}",
  "state.failed.body": "The pod did not answer. Nothing was changed.",
  "state.app.title": "Not drawn here",
  "state.app.body":
    "Pod admin can’t draw this cell here yet, and nothing is wrong.",
  "action.showReal": "Show on real data",
  "action.whereUsed": "See where it is used",
  "trail.label": "Breadcrumb",
  "console.backTo": "Back to {section}",
  "siblings.label": "Other items in {section}",
  "siblings.loading": "Reading the list…",
  "siblings.partial": "Couldn’t read the custom cells",
  "siblings.current": "Open now",
} as const;

export const fr: Catalog<typeof en> = {
  "page.description":
    "Comment le contenu de votre pod s’affiche, ici et dans vos apps.",
  "tabs.label": "Sections de l’apparence",
  "tab.views": "Vues et tableaux",
  "tab.pages": "Pages",
  "tab.looks": "Apparences",
  "tab.blocks": "Briques",
  "part.kinds": "Chaque type",
  "part.surfaces": "Objets seuls",
  "part.cells": "Cellules",
  "part.renderers": "Affichages",
  "part.renderers.pod": "Affichages · tout le pod",
  "layout.label": "Afficher en",
  "layout.gallery": "Galerie",
  "layout.list": "Liste",
  "layout.notSaved":
    "Impossible de garder votre choix. Il vaut sur cette page jusqu’à ce que vous la quittiez.",
  "search.views": "Rechercher des vues et tableaux",
  "search.pages": "Rechercher des pages",
  "search.kinds": "Rechercher un type",
  "search.cells": "Rechercher une cellule",
  "count.failed": "Impossible de compter",
  "attention.title": "À traiter",
  "attention.more": "{n} de plus",
  "section.looks": "Apparences",
  "section.cells": "Cellules",
  "section.pages": "Pages",
  "nav.label": "Apparence",
  "nav.showAll": "Tout afficher ({n})",
  "nav.listFailed": "Impossible de lire cette liste",
  "filter.space": "Espace",
  "filter.space.all": "Tous les espaces",
  "filter.space.pod": "Tout le pod",
  "filter.space.project": "Tous ses espaces",
  "scope.failed": "Impossible de lire les espaces de ce projet.",
  "console.views": "Afficher",
  "console.inspector": "Détails",
  "console.closeSheet": "Fermer {name}",
  "console.more": "Plus pour {name}",
  "console.notFound":
    "Cet élément n’est plus dans la liste, ou vous ne pouvez pas le voir.",
  "console.tryAgain": "Réessayer",
  "console.clearFilters": "Effacer les filtres",
  "preview.failed": "Impossible de lire cette cellule",
  "preview.notHere": "Pas de petit aperçu",
  "preview.nothing": "Rien à afficher",
  "console.openPage": "Ouvrir sur sa propre page",
  "state.empty.title": "Rien à afficher ici",
  "state.empty.body":
    "{what, select, card {Cette cellule dessine la carte d’un enregistrement, et il n’y a pas d’enregistrement ici.} detail {Cette cellule dessine la page d’un enregistrement, et il n’y a pas d’enregistrement ici.} profile {Cette cellule dessine l’accueil d’un type, et il n’y a pas de type ici.} collection {Cette cellule dessine une vue de plusieurs enregistrements, et il n’y a pas de vue ici.} document {Cette cellule dessine un document, et il n’y a pas de document ici.} other {Il n’y a rien ici à dessiner.}}",
  "state.failed.body": "Le pod n’a pas répondu. Rien n’a été modifié.",
  "state.app.title": "Pas dessiné ici",
  "state.app.body":
    "Pod admin ne peut pas encore dessiner cette cellule ici, et rien n’est cassé.",
  "action.showReal": "Afficher sur des données réelles",
  "action.whereUsed": "Voir où elle est utilisée",
  "trail.label": "Fil d’Ariane",
  "console.backTo": "Retour : {section}",
  "siblings.label": "Autres éléments : {section}",
  "siblings.loading": "Lecture de la liste…",
  "siblings.partial": "Impossible de lire les cellules personnalisées",
  "siblings.current": "Ouvert",
};

export const CATALOGS = { en, fr };

export type DisplayCopyKey = keyof typeof en;
