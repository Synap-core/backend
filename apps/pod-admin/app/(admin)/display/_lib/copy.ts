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
  "console.views": "Show",
  "console.inspector": "Details",
  "console.more": "More for {name}",
  "console.notFound":
    "This item is not in the list any more, or you cannot see it.",
  "console.tryAgain": "Try again",
  "console.failed": "Couldn’t read this item.",
  "console.clearFilters": "Clear filters",
  "preview.none": "No preview: drawn by the app",
  "preview.failed": "Couldn’t read this cell",
  "preview.notHere": "No small preview",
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
  "console.views": "Afficher",
  "console.inspector": "Détails",
  "console.more": "Plus pour {name}",
  "console.notFound":
    "Cet élément n’est plus dans la liste, ou vous ne pouvez pas le voir.",
  "console.tryAgain": "Réessayer",
  "console.failed": "Impossible de lire cet élément.",
  "console.clearFilters": "Effacer les filtres",
  "preview.none": "Pas d’aperçu : dessiné par l’app",
  "preview.failed": "Impossible de lire cette cellule",
  "preview.notHere": "Pas de petit aperçu",
  "trail.label": "Fil d’Ariane",
  "console.backTo": "Retour : {section}",
  "siblings.label": "Autres éléments : {section}",
  "siblings.loading": "Lecture de la liste…",
  "siblings.partial": "Impossible de lire les cellules personnalisées",
  "siblings.current": "Ouvert",
};

export const CATALOGS = { en, fr };

export type DisplayCopyKey = keyof typeof en;
